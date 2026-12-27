import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { clean, extract, ExtractError } from './extract.ts';
import { TENANTS } from './seed.ts';
import saved from '../samples/saved.json';
import type { DraftOrder, Extracted } from './types.ts';
export { CustomerDb, Limits } from './customer-db.ts';

const SAVED = saved as Record<string, { text: string; extracted: Extracted }>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const app = new Hono<{ Bindings: Env; Variables: { tenant: string; db: DurableObjectStub<import('./customer-db.ts').CustomerDb> } }>();

app.use('/api/*', bodyLimit({ maxSize: 200_000, onError: (c) => c.json({ error: 'That file is too large for the demo.' }, 413) }));
app.use('/api/:tenant/*', async (c, next) => {
  const tenant = c.req.param('tenant');
  const workspace = c.req.header('x-workspace') ?? '';
  if (!Object.hasOwn(TENANTS, tenant) || !UUID.test(workspace)) return c.json({ error: 'Unknown workspace.' }, 400);
  c.set('tenant', tenant);
  c.set('db', c.env.CUSTOMER_DB.getByName(`${workspace}:${tenant}`));
  await next();
});

app.get('/api/:tenant/state', async (c) => c.json(await c.var.db.state(c.var.tenant)));

app.post('/api/:tenant/read', async (c) => {
  const b = await c.req.json<{ file?: unknown; text?: unknown; live?: unknown }>().catch(() => null);
  const text = typeof b?.text === 'string' ? b.text.trim() : '';
  const file = typeof b?.file === 'string' ? b.file.slice(0, 120) : 'upload.pdf';
  if (text.length < 40) return c.json({ error: 'No text found in this PDF. Scanned pages need OCR, which this demo leaves out.' }, 422);
  if (text.length > 12_000) return c.json({ error: 'This demo reads orders of up to about four pages.' }, 413);

  const known = SAVED[file];
  if (known && known.text === text && b?.live !== true) return c.json(await c.var.db.create(c.var.tenant, file, text, 'saved', known.extracted));

  const limit = await c.env.LIMITS.getByName('all').take(c.req.header('cf-connecting-ip') ?? 'local');
  if (limit !== 'ok') return c.json({ error: `The free demo has used its live AI reads for ${limit === 'day' ? 'today' : 'your connection today'}. The sample orders still work.` }, 429);
  try {
    return c.json(await c.var.db.create(c.var.tenant, file, text, 'live', await extract(c.env.AI, c.env.MODEL, text)));
  } catch (e) {
    console.error(JSON.stringify({ at: 'extract', error: String(e) }));
    return c.json({ error: e instanceof ExtractError ? `${e.message} Nothing was entered. Try again.` : 'The AI service did not answer. Nothing was entered. Try again.' }, 502);
  }
});

app.put('/api/:tenant/drafts/:id', async (c) => {
  const b = await c.req.json<{ draft?: unknown; accepted?: unknown }>().catch(() => null);
  let draft: DraftOrder;
  try {
    const base = clean(b?.draft);
    const raw = (b!.draft as { lines: { picked_sku?: unknown }[] }).lines;
    draft = { ...base, lines: base.lines.map((l, i) => ({ ...l, picked_sku: String(raw[i]?.picked_sku ?? '').slice(0, 60) })) };
  } catch { return c.json({ error: 'That edit could not be read.' }, 400); }
  const accepted = Array.isArray(b?.accepted) ? b.accepted.filter((x): x is string => typeof x === 'string').slice(0, 200) : [];
  const r = await c.var.db.edit(c.var.tenant, c.req.param('id'), draft, accepted);
  return r.ok ? c.json(r.value) : c.json({ error: r.error }, r.status);
});

app.post('/api/:tenant/drafts/:id/approve', async (c) => {
  const r = await c.var.db.approve(c.var.tenant, c.req.param('id'));
  return r.ok ? c.json(r.value) : c.json({ error: r.error }, r.status);
});

app.onError((e, c) => { console.error(JSON.stringify({ at: 'request', error: String(e) })); return c.json({ error: 'Something went wrong. Nothing was entered.' }, 500); });
export default app;
