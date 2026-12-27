// Reads every sample with the live AI and compares each field with the hand-written answer.
// Usage: npx wrangler dev --var LIVE_READS_PER_DAY:999 --var LIVE_READS_PER_IP:999, then: npm run evals
import { readFileSync, writeFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pdfToText } from '../public/pdftext.js';

const base = process.env.BASE ?? 'http://localhost:8787';
const expected = JSON.parse(readFileSync(new URL('../samples/expected.json', import.meta.url)));
const flat = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const eq = (a, b) => (typeof b === 'number' ? typeof a === 'number' && Math.abs(a - b) < 0.005 : flat(a) === flat(b));
const saved = {}, files = [];
for (const [file, want] of Object.entries(expected)) {
  if (process.env.ONLY && !process.env.ONLY.split(',').includes(file.slice(0, 2))) continue;
  const pdf = await getDocument({ data: new Uint8Array(readFileSync(new URL(`../${want.heldout ? 'samples/heldout' : 'public/samples'}/${file}`, import.meta.url))), verbosity: 0 }).promise;
  const text = await pdfToText(pdf);
  const t0 = performance.now();
  const r = await fetch(`${base}/api/${want.tenant}/read`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-workspace': crypto.randomUUID() }, body: JSON.stringify({ file, text, live: true }) });
  const body = await r.json();
  const seconds = +((performance.now() - t0) / 1000).toFixed(1);
  if (!r.ok) { files.push({ file, heldout: !!want.heldout, fields: 0, right: 0, seconds, misses: [body.error] }); console.log(file, 'FAILED', body.error); continue; }
  const got = body.draft, misses = [];
  let fields = 0;
  const cmp = (name, a, b) => { fields++; if (!eq(a, b)) misses.push(`${name}: got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); };
  for (const k of ['po_number', 'requested_date', 'buyer_name', 'stated_total']) cmp(k, got[k], want[k]);
  cmp('number of lines', got.lines.length, want.lines.length);
  want.lines.forEach((l, i) => { for (const k of ['sku', 'qty', 'unit_price', 'line_total']) cmp(`line ${i + 1} ${k}`, got.lines[i]?.[k], l[k]); });
  if (!want.heldout) saved[file] = { text, extracted: { ...got, lines: got.lines.map(({ picked_sku, ...l }) => l) } };
  files.push({ file, heldout: !!want.heldout, fields, right: fields - misses.length, seconds, misses, stopped_by: [...new Set(body.result.issues.map((i) => i.code))] });
  console.log(file, `${fields - misses.length}/${fields}`, `${seconds}s`, misses.join(' | '), '->', files.at(-1).stopped_by.join(',') || 'passes');
}
const score = (held) => { const x = files.filter((f) => f.heldout === held); return { orders: x.length, fields: x.reduce((a, f) => a + f.fields, 0), right: x.reduce((a, f) => a + f.right, 0) }; };
const report = { run_at: new Date().toISOString(), model: process.env.MODEL ?? 'set MODEL', tuned: score(false), heldout: score(true), files };
console.log('TOTAL', report.tuned, report.heldout);
if (process.env.ONLY) process.exit(); // a partial run never replaces the published score
writeFileSync(new URL('../public/evals.json', import.meta.url), JSON.stringify(report, null, 1));
writeFileSync(new URL('../samples/saved.json', import.meta.url), JSON.stringify(saved, null, 1));
