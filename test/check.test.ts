import test from 'node:test';
import assert from 'node:assert/strict';
import { check, numbersIn } from '../src/check.ts';
import type { DraftOrder, Master } from '../src/types.ts';

const master: Master = {
  items: [
    { sku: 'HB-M8-40', description: 'Hex bolt M8 x 40 zinc', uom: 'EA', pack: 100, price: 0.2 },
    { sku: 'WR-6', description: 'Wall plug red 6mm', uom: 'EA', pack: null, price: 0.05 },
  ],
  buyers: [{ id: 'oak', name: 'Oakline Joinery' }, { id: 'marsh', name: 'Marsh Lane Builders' }],
  contract: { 'oak|HB-M8-40': 0.18 },
  crossRefs: { 'marsh|ML4471': 'HB-M8-40' },
  existingOrders: { 'oak|PO900': 'SO-1000' },
  today: '2027-01-02',
};
const draft = (o: Partial<DraftOrder> = {}, l: Partial<DraftOrder['lines'][0]> = {}): DraftOrder => ({
  po_number: 'PO-901', po_date: '2027-01-02', requested_date: '2027-01-10', buyer_name: 'Oakline Joinery Ltd', ship_to: '', notes: '', stated_total: 90,
  lines: [{ sku: 'HB-M8-40', description: 'Hex bolt', qty: 500, uom: 'EA', unit_price: 0.18, line_total: 90, picked_sku: '', ...l }], ...o,
});
const doc = 'PO-901 PO 900 90.00 95.00 99.00 125.00 100.00 HB-M8-40 ML-4471 500 0.18 90.00 5 18.00 0.25 2 36.00';
const codes = (d: DraftOrder, text = doc, acc: string[] = []) => check(d, master, text, acc).issues.map((i) => i.code);

test('a clean order is ready with the contract price', () => {
  const r = check(draft(), master, doc, []);
  assert.deepEqual(r.issues, []);
  assert.equal(r.ready, true);
  assert.equal(r.total, 90);
});
test('the same PO number twice is blocked and cannot be accepted', () => {
  const r = check(draft({ po_number: 'po 900' }), master, doc, ['duplicate_po:-:po 900']);
  assert.equal(r.issues[0]?.code, 'duplicate_po');
  assert.equal(r.ready, false);
});
test('a price that differs from the contract blocks until a person accepts it', () => {
  const d = draft({ stated_total: 125 }, { unit_price: 0.25, line_total: 125 });
  const r = check(d, master, doc, []);
  assert.equal(r.issues[0]?.code, 'price_mismatch');
  assert.equal(r.ready, false);
  assert.equal(check(d, master, doc, [r.issues[0]!.key]).ready, true);
});
test('accepting one price does not cover a different price', () => {
  const r = check(draft({ stated_total: 125 }, { unit_price: 0.25, line_total: 125 }), master, doc, ['price_mismatch:0:0.01']);
  assert.equal(r.ready, false);
});
test('boxes become single units and the price is compared per unit', () => {
  const r = check(draft({}, { qty: 5, uom: 'box', unit_price: 18 }), master, doc, []);
  assert.deepEqual(r.issues, []);
  assert.equal(r.lines[0]?.qty, 500);
  assert.equal(r.lines[0]?.unit_price, 0.18);
});
test('a unit the item is not sold in is blocked', () => assert.ok(codes(draft({}, { uom: 'BX', sku: 'WR-6' }), doc + ' WR-6').includes('uom_unknown')));
test('a remembered customer part number is matched', () => {
  const r = check(draft({ buyer_name: 'Marsh Lane Builders', stated_total: 100 }, { sku: 'ML-4471', unit_price: 0.2, line_total: 100 }), master, doc + ' 0.20', []);
  assert.deepEqual(r.issues, []);
  assert.equal(r.lines[0]?.sku, 'HB-M8-40');
});
test("one customer's part number is not used for another", () => assert.ok(codes(draft({}, { sku: 'ML-4471' })).includes('sku_unknown')));
test('wrong line maths and wrong total are both caught', () => {
  assert.ok(codes(draft({}, { line_total: 95 })).includes('line_math'));
  assert.ok(codes(draft({ stated_total: 99 })).includes('total_mismatch'));
});
test('a number the AI made up is caught', () => assert.ok(codes(draft({}, { qty: 700, line_total: 126 })).includes('not_in_document')));
test('zero, negative and missing quantities are blocked', () => {
  for (const qty of [0, -5, null]) assert.ok(codes(draft({}, { qty })).includes('qty_invalid'));
});
test('missing PO number, unknown buyer, no lines and past date', () => {
  assert.deepEqual(codes(draft({ po_number: '', buyer_name: 'Nobody', lines: [], requested_date: '2026-12-01' })), ['buyer_unknown', 'po_number_missing', 'no_lines', 'date_past']);
});
test('European and US number formats are both read', () => {
  const s = numbersIn('1.250,50 and 1,250.50 and 40.');
  assert.ok(s.has(1250.5) && s.has(40));
});
test('a PO number with invented words around it is caught, so a duplicate cannot slip past', () => {
  const r = check(draft({ po_number: 'Our reference PO-900' }), master, doc + ' PO-900', []);
  assert.equal(r.issues[0]?.code, 'not_in_document');
  assert.equal(r.issues[0]?.acceptable, false);
  assert.equal(r.ready, false);
});
test('a total the AI corrected on its own is caught', () => {
  const r = check(draft({ stated_total: 90 }), master, 'PO-901 HB-M8-40 500 0.18 95.00', []);
  assert.ok(r.issues.some((i) => i.code === 'not_in_document' && i.message.includes('total')));
});
test('a price read 100 times too high is not excused as a European number', () => {
  assert.deepEqual([...numbersIn('at 2.85 each')], [2.85]);
  assert.deepEqual([...numbersIn('at 41,50 each')], [41.5]);
  assert.deepEqual([...numbersIn('1.250 pcs')].sort((a, b) => a - b), [1.25, 1250]); // truly ambiguous: keep both
  assert.deepEqual([...numbersIn('12.419,00 and 1,234,567.5')], [12419, 1234567.5]);
});
test("a person's correction does not have to be printed in the PDF", () => {
  const read = draft({ stated_total: 125 }, { unit_price: 0.25, line_total: 125 });
  const fixed = draft({ stated_total: null }, { unit_price: 0.18, line_total: null });
  const text = 'PO-901 HB-M8-40 500 0.25 125.00';
  assert.equal(check(fixed, master, text, [], read).ready, true);
  assert.equal(check(fixed, master, text, [], fixed).ready, false); // but the same number read by the AI is stopped
});
test('misread numbers on a line are one issue that cannot be waved through, with the agreed price offered', () => {
  const r = check(draft({ stated_total: null }, { unit_price: 18, line_total: 9000 }), master, 'PO-901 HB-M8-40 500 0.18 90.00', []);
  assert.deepEqual(r.issues.map((i) => [i.code, i.acceptable, i.contract_price]), [['not_in_document', false, 0.18]]);
});
test('a misread line total alone can be accepted, because quantity and price are still checked', () => {
  const r = check(draft({ stated_total: null }, { line_total: 77 }), master, doc, []);
  assert.deepEqual(r.issues.map((i) => [i.code, i.acceptable]), [['not_in_document', true]]);
  assert.equal(check(draft({ stated_total: null }, { line_total: 77 }), master, doc, [r.issues[0]!.key]).ready, true);
});
