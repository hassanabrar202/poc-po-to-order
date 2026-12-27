import * as pdfjs from './vendor/pdf.min.mjs';
import { pdfToText } from './pdftext.js';
pdfjs.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.mjs';

const $ = (id) => document.getElementById(id);
/** Builds elements with textContent only, so text from a PDF can never run as HTML. */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false));
  return el;
}
const workspace = (() => {
  try { return localStorage.po_workspace ??= crypto.randomUUID(); } catch { return crypto.randomUUID(); }
})();
const TENANTS = { fasteners: 'Fastener distributor', electrical: 'Electrical wholesaler' };
const money = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
let tenant = 'fasteners', samples = [], state = null, view = null, current = null, turn = 0;

async function api(path, method = 'GET', body) {
  const r = await fetch(`/api/${tenant}/${path}`, { method, headers: { 'x-workspace': workspace, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await r.json().catch(() => ({ error: 'The server did not answer. Try again.' }));
  if (!r.ok) throw new Error(data.error);
  return data;
}

function drawLists() {
  $('tenants').replaceChildren(...Object.entries(TENANTS).map(([id, label]) => h('button', { role: 'tab', 'aria-selected': id === tenant, onclick: () => switchTo(id) }, label)));
  $('samples').replaceChildren(...samples.filter((s) => s.tenant === tenant).map((s) =>
    h('li', {}, h('button', { 'aria-current': current?.name === s.file, onclick: () => open(s.file, () => fetch(`samples/${s.file}`).then((r) => r.arrayBuffer())) }, h('b', {}, s.title), h('small', {}, s.hint)))));
}

async function refresh() {
  state = await api('state');
  const list = (rows, empty) => (rows.length ? h('ul', {}, rows.map((r) => h('li', {}, r))) : h('p', {}, h('small', {}, empty)));
  $('orders').replaceChildren(list(state.orders.map((o) => `${o.order_no}: ${o.buyer}, PO ${o.po}, ${money(o.total)}`), 'No orders yet.'));
  $('learned').replaceChildren(list(state.learned.map((l) => `${l.buyer}: ${l.their_code} is ${l.sku}`), 'None yet. Match a part number and approve the order. It is used from then on, for that customer only.'));
  $('audit').replaceChildren(list(state.audit.map((a) => `${new Date(a.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ${a.who}: ${a.what}`), 'Empty.'));
}

async function switchTo(id) {
  tenant = id; view = null; current = null; turn++;
  $('pages').replaceChildren(h('p', { className: 'empty' }, 'Pick an order from the inbox.'));
  drawLists(); drawOrder(); await refresh().catch(fail);
}

const fail = (e) => $('order').replaceChildren(h('div', { className: 'verdict stop' }, e.message));

async function open(name, load) {
  const mine = ++turn;
  current = { name }; view = null; drawLists();
  $('order').replaceChildren(h('p', { className: 'empty' }, 'Reading the PDF...'));
  try {
    const pdf = await pdfjs.getDocument({ data: await load() }).promise;
    if (pdf.numPages > 4) throw new Error('This demo reads PDFs of up to four pages.');
    const text = await pdfToText(pdf);
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p), viewport = page.getViewport({ scale: 1.6 });
      const canvas = h('canvas', { width: viewport.width, height: viewport.height, role: 'img', 'aria-label': `Page ${p} of ${name}` });
      await page.render({ canvas, viewport }).promise;
      pages.push(canvas);
    }
    if (mine !== turn) return;
    $('pages').replaceChildren(...pages);
    current = { name, text };
    await read(false);
  } catch (e) { if (mine === turn) fail(e); }
}

async function read(live) {
  const mine = turn, sample = samples.some((s) => s.file === current.name);
  if (live || !sample) $('order').replaceChildren(h('p', { className: 'empty' }, 'The AI is reading the order. This takes about 5 seconds.'));
  try {
    const v = await api('read', 'POST', { file: current.name, text: current.text, live });
    if (mine !== turn) return;
    view = v; drawOrder(); await refresh();
  } catch (e) { if (mine === turn) fail(e); }
}

async function save(change) {
  change?.(view.draft);
  try { view = await api(`drafts/${view.id}`, 'PUT', { draft: view.draft, accepted: view.accepted }); drawOrder(); await refresh(); } catch (e) { fail(e); }
}
async function approve() {
  try { view = await api(`drafts/${view.id}/approve`, 'POST'); drawOrder(); await refresh(); } catch (e) { fail(e); }
}

function issueBox(i) {
  const acts = [];
  if (view.status === 'draft' && !i.accepted) {
    for (const sku of i.suggestions ?? []) acts.push(h('button', { onclick: () => save((d) => { d.lines[i.line].picked_sku = sku; }) }, `It is ${sku}`));
    if (i.contract_price !== undefined) acts.push(h('button', { onclick: () => save((d) => {
      const l = d.lines[i.line]; l.unit_price = i.contract_price; l.line_total = null;
    }) }, `Use agreed price ${money(i.contract_price)}`));
    if (i.acceptable) acts.push(h('button', { onclick: () => { view.accepted.push(i.key); save(); } }, i.code === 'price_mismatch' ? 'Accept their price' : 'Accept as is'));
  }
  return h('div', { className: `issue${i.accepted ? ' done' : ''}` }, i.accepted ? `Accepted: ${i.message}` : i.message, acts.length ? h('div', { className: 'acts' }, acts) : null);
}

function drawOrder() {
  if (!view) return $('order').replaceChildren(h('p', { className: 'empty' }, 'The order draft appears here.'));
  const { draft: d, result: r } = view, locked = view.status === 'approved';
  const open = r.issues.filter((i) => !i.accepted).length;
  const field = (label, value, set, type = 'text') => h('label', {}, label, h('input', { type, value: value ?? '', disabled: locked, step: 'any', onchange: (e) => save((x) => set(x, type === 'number' ? (e.target.value === '' ? null : Number(e.target.value)) : e.target.value)) }));
  const pick = (label, value, options, set) => h('label', {}, label, h('select', { disabled: locked, onchange: (e) => save((x) => set(x, e.target.value)) }, options.map(([v, t]) => h('option', { value: v, selected: v === value }, t))));

  $('order').replaceChildren(
    h('div', { className: `verdict ${locked || !open ? 'ok' : 'stop'}` },
      locked ? `Approved as ${view.order_no}` : open ? `${open} ${open === 1 ? 'thing needs' : 'things need'} a person` : 'Every check passed',
      h('small', {}, locked ? 'Entered once. Approving again returns the same order.' : open ? 'The order cannot be entered until these are settled.' : 'Ready for your approval.')),
    h('div', { className: 'meta' },
      h('small', {}, view.source === 'live' ? 'Read live by the AI just now' : "AI reading saved from the last test run"),
      locked ? null : h('button', { className: 'plain', onclick: () => read(true) }, 'Read again live')),
    h('div', { className: 'fields' },
      field('PO number', d.po_number, (x, v) => { x.po_number = v; }),
      pick('Account', r.buyer?.name ?? '', [...(r.buyer ? [] : [['', 'Pick the account']]), ...state?.buyers?.map((b) => [b.name, b.name]) ?? []], (x, v) => { x.buyer_name = v; }),
      field('Deliver by', d.requested_date, (x, v) => { x.requested_date = v; }, 'date'),
      field('Total printed on the PO', d.stated_total, (x, v) => { x.stated_total = v; }, 'number')),
    ...r.issues.filter((i) => i.line === null).map(issueBox),
    ...d.lines.map((l, n) => {
      const o = r.lines[n], flat = (x) => x.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const sku = o?.sku || l.picked_sku || state?.items.find((i) => flat(i.sku) === flat(l.sku))?.sku || '';
      return h('div', { className: 'row' },
        h('div', { className: 'top' }, h('div', {}, h('strong', {}, o ? `${o.sku} ` : `${l.sku || 'No part number'} `), o?.description ?? l.description, o ? h('div', {}, h('small', {}, `${o.qty.toLocaleString('en-US')} ${o.uom} at ${money(o.unit_price)}${o.note ? `. ${o.note}` : ''}`)) : null), h('b', {}, o ? money(o.total) : '')),
        h('div', { className: 'edit' },
          pick('Item', sku, [...(sku ? [] : [['', 'Pick the item']]), ...state?.items?.map((i) => [i.sku, `${i.sku}: ${i.description}`]) ?? []], (x, v) => { x.lines[n].picked_sku = v; }),
          field('Quantity', l.qty, (x, v) => { x.lines[n].qty = v; x.lines[n].line_total = null; }, 'number'), field('Unit', l.uom, (x, v) => { x.lines[n].uom = v; }), field('Price', l.unit_price, (x, v) => { x.lines[n].unit_price = v; x.lines[n].line_total = null; }, 'number')),
        ...r.issues.filter((i) => i.line === n).map(issueBox));
    }),
    h('div', { className: 'sum' }, h('div', {}, h('small', {}, 'Order total'), h('div', {}, h('b', {}, money(r.total)))), h('button', { className: 'go', disabled: locked || !r.ready, onclick: approve }, locked ? 'Entered' : 'Approve and enter')),
  );
}

function drawEvals(e) {
  const names = Object.fromEntries(samples.map((s) => [s.file, s.title]));
  const codes = { sku_unknown: 'unknown part number', price_mismatch: 'price', line_math: 'line sum', total_mismatch: 'order total', duplicate_po: 'duplicate order', not_in_document: 'number not in the PDF', buyer_unknown: 'unknown account' };
  $('evals').replaceChildren(
    h('p', {}, `On ${e.heldout.orders} orders in a layout it was not tuned on, the AI read ${e.heldout.right} of ${e.heldout.fields} fields correctly. On the ${e.tuned.orders} sample orders above it read ${e.tuned.right} of ${e.tuned.fields}. The answers were written by hand, and this is a small test on invented orders. Run ${e.run_at.slice(0, 10)}, model ${e.model.split('/').pop()}.`),
    h('details', {}, h('summary', {}, 'See every order and every mistake'), h('div', { className: 'scroll' }, h('table', {},
      h('tr', {}, ['Order', 'Fields right', 'AI mistakes', 'Stopped by the checks for'].map((t) => h('th', {}, t))),
      e.files.map((f) => h('tr', {}, h('td', {}, names[f.file] ?? `Held out: ${f.file.slice(3, -4).replaceAll('-', ' ')}`), h('td', {}, `${f.right} of ${f.fields}`), h('td', {}, f.misses.join('; ') || 'None'), h('td', {}, f.stopped_by.map((c) => codes[c] ?? c).join(', ') || 'Nothing, it passed')))))));
}

$('file').addEventListener('change', (e) => { const f = e.target.files[0]; if (f) open(f.name, () => f.arrayBuffer()); e.target.value = ''; });
samples = await (await fetch('samples/index.json')).json();
drawLists(); drawOrder();
refresh().then(() => { if (!current) document.querySelector('#samples button')?.click(); }).catch(fail);
fetch('evals.json').then((r) => r.json()).then(drawEvals);
