import { DurableObject } from 'cloudflare:workers';
import { check, findBuyer, norm } from './check.ts';
import { TENANTS } from './seed.ts';
import type { CheckResult, DraftOrder, Extracted, Item, Master } from './types.ts';

export interface DraftView { id: string; file: string; source: 'live' | 'saved'; status: 'draft' | 'approved'; order_no: string | null; draft: DraftOrder; accepted: string[]; result: CheckResult }
export type Outcome<T> = { ok: true; value: T } | { ok: false; status: 404 | 409; error: string };
type Row = { id: string; file: string; text: string; source: string; status: string; order_no: string | null; extracted: string; draft: string; accepted: string };

const DAY = 86_400_000;

/** One instance is one customer with its own SQLite database. There is no tenant column to forget in a WHERE clause. */
export class CustomerDb extends DurableObject<Env> {
  private ready(tenant: string) {
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS items(sku TEXT PRIMARY KEY, description TEXT, uom TEXT, pack INTEGER, price REAL);
      CREATE TABLE IF NOT EXISTS buyers(id TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE IF NOT EXISTS contract(buyer TEXT, sku TEXT, price REAL, PRIMARY KEY(buyer, sku));
      CREATE TABLE IF NOT EXISTS cross_refs(buyer TEXT, their_code TEXT, sku TEXT, PRIMARY KEY(buyer, their_code));
      CREATE TABLE IF NOT EXISTS orders(order_no TEXT PRIMARY KEY, buyer TEXT, po TEXT, total REAL, lines TEXT, at TEXT, UNIQUE(buyer, po));
      CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, file TEXT, text TEXT, source TEXT, status TEXT, order_no TEXT, extracted TEXT, draft TEXT, accepted TEXT);
      CREATE TABLE IF NOT EXISTS audit(n INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, who TEXT, what TEXT);
    `);
    if (sql.exec('SELECT 1 FROM items LIMIT 1').toArray().length) return;
    const seed = TENANTS[tenant]!;
    this.ctx.storage.transactionSync(() => {
      for (const i of seed.items) sql.exec('INSERT INTO items VALUES(?,?,?,?,?)', i.sku, i.description, i.uom, i.pack, i.price);
      for (const b of seed.buyers) sql.exec('INSERT INTO buyers VALUES(?,?)', b.id, b.name);
      for (const [b, s, p] of seed.contract) sql.exec('INSERT INTO contract VALUES(?,?,?)', b, s, p);
      seed.orders.forEach((o, i) => sql.exec('INSERT INTO orders VALUES(?,?,?,?,?,?)', `SO-${1000 + i}`, o.buyer, norm(o.po), o.total, '[]', new Date().toISOString()));
    });
  }

  private master(): Master {
    const sql = this.ctx.storage.sql;
    const map = <T>(q: string) => Object.fromEntries(sql.exec<{ k: string; v: never }>(q).toArray().map((r) => [r.k, r.v])) as Record<string, T>;
    return {
      items: sql.exec('SELECT * FROM items').toArray() as unknown as Item[],
      buyers: sql.exec<{ id: string; name: string }>('SELECT * FROM buyers').toArray(),
      contract: map<number>("SELECT buyer||'|'||sku k, price v FROM contract"),
      crossRefs: map<string>("SELECT buyer||'|'||their_code k, sku v FROM cross_refs"),
      existingOrders: map<string>("SELECT buyer||'|'||po k, order_no v FROM orders"),
      today: new Date().toISOString().slice(0, 10),
    };
  }

  private log(who: 'AI' | 'Checks' | 'Person', what: string) {
    this.ctx.storage.sql.exec('INSERT INTO audit(at, who, what) VALUES(?,?,?)', new Date().toISOString(), who, what);
  }

  private row(id: string): Row | undefined {
    return this.ctx.storage.sql.exec<Row>('SELECT * FROM drafts WHERE id=?', id).toArray()[0];
  }

  private view(r: Row): DraftView {
    const draft = JSON.parse(r.draft) as DraftOrder;
    const accepted = JSON.parse(r.accepted) as string[];
    return { id: r.id, file: r.file, source: r.source as DraftView['source'], status: r.status as DraftView['status'], order_no: r.order_no, draft, accepted, result: check(draft, this.master(), r.text, accepted, JSON.parse(r.extracted) as Extracted) };
  }

  async state(tenant: string) {
    this.ready(tenant);
    const sql = this.ctx.storage.sql;
    const m = this.master();
    return {
      items: m.items, buyers: m.buyers,
      learned: sql.exec<{ buyer: string; their_code: string; sku: string }>('SELECT b.name buyer, their_code, sku FROM cross_refs c JOIN buyers b ON b.id=c.buyer').toArray(),
      orders: sql.exec<{ order_no: string; buyer: string; po: string; total: number }>('SELECT order_no, b.name buyer, po, total FROM orders o JOIN buyers b ON b.id=o.buyer ORDER BY order_no DESC').toArray(),
      audit: sql.exec<{ at: string; who: string; what: string }>('SELECT at, who, what FROM audit ORDER BY n DESC LIMIT 40').toArray(),
    };
  }

  async create(tenant: string, file: string, text: string, source: 'live' | 'saved', extracted: Extracted): Promise<DraftView> {
    this.ready(tenant);
    const id = crypto.randomUUID();
    const draft: DraftOrder = { ...extracted, lines: extracted.lines.map((l) => ({ ...l, picked_sku: '' })) };
    this.ctx.storage.sql.exec('INSERT INTO drafts VALUES(?,?,?,?,?,?,?,?,?)', id, file, text, source, 'draft', null, JSON.stringify(extracted), JSON.stringify(draft), '[]');
    const v = this.view(this.row(id)!);
    this.log('AI', `Read ${file}: ${extracted.lines.length} lines`);
    this.log('Checks', v.result.issues.length ? `Stopped ${file}: ${v.result.issues.length} to review` : `${file} passed every check`);
    // Visitors' uploads are deleted after a day.
    await this.ctx.storage.setAlarm(Date.now() + DAY);
    return v;
  }

  async edit(tenant: string, id: string, draft: DraftOrder, accepted: string[]): Promise<Outcome<DraftView>> {
    this.ready(tenant);
    const r = this.row(id);
    if (!r) return { ok: false, status: 404, error: 'This draft no longer exists.' };
    if (r.status === 'approved') return { ok: false, status: 409, error: 'This order is already approved.' };
    const before = JSON.parse(r.accepted) as string[];
    this.ctx.storage.sql.exec('UPDATE drafts SET draft=?, accepted=? WHERE id=?', JSON.stringify(draft), JSON.stringify(accepted), id);
    const v = this.view(this.row(id)!);
    for (const i of v.result.issues) if (i.accepted && !before.includes(i.key)) this.log('Person', `Accepted: ${i.message}`);
    return { ok: true, value: v };
  }

  async approve(tenant: string, id: string): Promise<Outcome<DraftView>> {
    this.ready(tenant);
    return this.ctx.storage.transactionSync((): Outcome<DraftView> => {
      const r = this.row(id);
      if (!r) return { ok: false, status: 404, error: 'This draft no longer exists.' };
      if (r.status === 'approved') return { ok: true, value: this.view(r) }; // a double click returns the same order
      const v = this.view(r); // checked again here: the browser is never trusted
      if (!v.result.ready) return { ok: false, status: 409, error: 'Some checks are still open.' };
      const sql = this.ctx.storage.sql;
      const buyer = findBuyer(v.draft.buyer_name, this.master().buyers)!;
      const orderNo = `SO-${1000 + sql.exec<{ c: number }>('SELECT COUNT(*) c FROM orders').one().c}`;
      sql.exec('INSERT INTO orders VALUES(?,?,?,?,?,?)', orderNo, buyer.id, norm(v.draft.po_number), v.result.total, JSON.stringify(v.result.lines), new Date().toISOString());
      const read = JSON.parse(r.extracted) as Extracted;
      v.draft.lines.forEach((l, i) => {
        const theirs = read.lines[i]?.sku ?? '';
        const ours = v.result.lines[i]!.sku;
        if (l.picked_sku && theirs && norm(theirs) !== norm(ours)) {
          sql.exec('INSERT OR REPLACE INTO cross_refs VALUES(?,?,?)', buyer.id, norm(theirs), ours);
          this.log('Checks', `Remembered: ${buyer.name} calls ${ours} "${theirs}"`);
        }
      });
      sql.exec("UPDATE drafts SET status='approved', order_no=? WHERE id=?", orderNo, id);
      this.log('Person', `Approved ${r.file} as ${orderNo}`);
      return { ok: true, value: { ...v, status: 'approved', order_no: orderNo } };
    });
  }

  override async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

/** Counts live AI reads per day, for everyone and per visitor. */
export class Limits extends DurableObject<Env> {
  async take(ip: string): Promise<'ok' | 'visitor' | 'day'> {
    const sql = this.ctx.storage.sql;
    const day = new Date().toISOString().slice(0, 10);
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${day}|${ip}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    sql.exec('CREATE TABLE IF NOT EXISTS used(day TEXT, who TEXT, n INTEGER, PRIMARY KEY(day, who))');
    sql.exec('DELETE FROM used WHERE day<>?', day);
    const count = (who: string) => sql.exec<{ n: number }>('SELECT n FROM used WHERE who=?', who).toArray()[0]?.n ?? 0;
    if (count('all') >= Number(this.env.LIVE_READS_PER_DAY)) return 'day';
    if (count(hash) >= Number(this.env.LIVE_READS_PER_IP)) return 'visitor';
    for (const who of ['all', hash]) sql.exec('INSERT INTO used VALUES(?,?,1) ON CONFLICT(day, who) DO UPDATE SET n=n+1', day, who);
    return 'ok';
  }
}
