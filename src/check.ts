// Every business rule lives here. No AI in this file: same input, same answer.
import type { Buyer, CheckResult, DraftOrder, Extracted, Issue, IssueCode, Item, Master, OrderLine } from './types.ts';

const cents = (n: number) => Math.round(n * 100) / 100;
const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
const money = (n: number) => n.toFixed(Number.isInteger(Math.round(n * 1e4) / 100) ? 2 : 4);
export const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

const UOM: Record<string, string> = {
  EA: 'EA', EACH: 'EA', PC: 'EA', PCS: 'EA', PIECE: 'EA', UNIT: 'EA', UNITS: 'EA', STK: 'EA',
  BX: 'BX', BOX: 'BX', BOXES: 'BX', CS: 'BX', CASE: 'BX', CTN: 'BX', PK: 'BX', PACK: 'BX',
  M: 'M', MTR: 'M', METRE: 'M', METER: 'M', RL: 'RL', ROLL: 'RL', ROLLS: 'RL', REEL: 'RL',
};

/** All numbers printed in the document, in US (1,250.50) and European (1.250,50) style. */
export function numbersIn(text: string): Set<number> {
  const out = new Set<number>();
  for (const t of text.match(/\d[\d.,]*/g) ?? []) {
    const s = t.replace(/[.,]+$/, '');
    const grouped = (sep: string) => Number(s.split(sep).join('').replace(',', '.'));
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    if (lastDot >= 0 && lastComma >= 0) out.add(grouped(lastDot > lastComma ? ',' : '.'));
    else if (lastDot < 0 && lastComma < 0) out.add(Number(s));
    else {
      const sep = lastDot >= 0 ? '.' : ',';
      const groups = s.split(sep);
      const canGroup = groups.slice(1).every((g) => g.length === 3);
      if (canGroup) out.add(grouped(sep)); // 1.250 may be 1250
      if (groups.length === 2) out.add(Number(s.replace(',', '.'))); // or 1.25
    }
  }
  out.delete(NaN);
  return out;
}

export function findBuyer(name: string, buyers: Buyer[]): Buyer | null {
  const n = norm(name);
  if (!n) return null;
  return buyers.find((b) => norm(b.name) === n) ?? buyers.find((b) => n.includes(norm(b.name))) ?? null;
}

const boxSize = (uom: string, item: Item) => (UOM[norm(uom)] === 'BX' && item.uom !== 'BX' && item.pack ? item.pack : 1);

function suggest(line: { sku: string; description: string }, items: Item[]): string[] {
  const words = (s: string) => new Set(s.toUpperCase().match(/[A-Z0-9]+/g) ?? []);
  const want = words(line.description);
  return items
    .map((i) => ({ sku: i.sku, score: [...words(i.description)].filter((w) => want.has(w)).length }))
    .filter((x) => x.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.sku);
}

/** `read` is what the AI returned. Only its values must be printed in the PDF: a person may correct them to something else. */
export function check(d: DraftOrder, m: Master, documentText: string, accepted: string[], read: Extracted = d): CheckResult {
  const issues: Issue[] = [];
  const add = (code: IssueCode, line: number | null, value: string, message: string, acceptable: boolean, extra: Partial<Issue> = {}) => {
    const key = `${code}:${line ?? '-'}:${value}`;
    issues.push({ key, code, line, message, acceptable, accepted: acceptable && accepted.includes(key), ...extra });
  };

  const printed = numbersIn(documentText);
  const printedText = norm(documentText);

  const buyer = findBuyer(d.buyer_name, m.buyers);
  if (!buyer) add('buyer_unknown', null, d.buyer_name, `"${d.buyer_name || 'No name'}" is not a customer account. Pick the account.`, false);
  if (!d.po_number.trim()) add('po_number_missing', null, '', 'No purchase order number was found.', false);
  else if (buyer) {
    const existing = m.existingOrders[`${buyer.id}|${norm(d.po_number)}`];
    if (existing) add('duplicate_po', null, d.po_number, `PO ${d.po_number} was already entered as ${existing}. Entering it twice would ship twice.`, false);
  }
  if (d.po_number.trim() && d.po_number === read.po_number && !printedText.includes(norm(d.po_number))) {
    add('not_in_document', null, d.po_number, `The AI read PO number "${d.po_number}", but that text is not in the PDF. Correct it.`, false);
  }
  const totalMisread = d.stated_total !== null && d.stated_total === read.stated_total && !printed.has(d.stated_total);
  if (totalMisread) {
    add('not_in_document', null, `total=${d.stated_total}`, `The AI read an order total of ${money(d.stated_total!)}, but that number is not in the PDF. Correct it.`, false);
  }
  if (!d.lines.length) add('no_lines', null, '', 'No order lines were found.', false);
  if (d.requested_date && d.requested_date < m.today) add('date_past', null, d.requested_date, `The requested date ${d.requested_date} has passed.`, true);

  const agreedPrice = (item: Item) => (buyer && m.contract[`${buyer.id}|${item.sku}`]) ?? item.price;
  const lines = d.lines.map((l, i): OrderLine | null => {
    const crossRef = buyer ? m.crossRefs[`${buyer.id}|${norm(l.sku)}`] : undefined;
    const sku = l.picked_sku || crossRef || l.sku;
    const item = m.items.find((x) => norm(x.sku) === norm(sku));

    const qtyOk = l.qty !== null && Number.isFinite(l.qty) && l.qty > 0;
    if (!qtyOk) add('qty_invalid', i, String(l.qty), 'The quantity is missing or is not above zero.', false);

    // Did the AI read something that is not printed? One issue per line, and the other checks would only repeat it.
    const was = read.lines[i];
    const invented = (now: number | null, then: number | null | undefined) => now !== null && now === then && !printed.has(now);
    const misread: string[] = [];
    if (l.sku && !l.picked_sku && l.sku === was?.sku && !printedText.includes(norm(l.sku))) misread.push(`part number "${l.sku}"`);
    if (qtyOk && invented(l.qty, was?.qty)) misread.push(`quantity ${l.qty}`);
    const priceMisread = invented(l.unit_price, was?.unit_price);
    if (priceMisread) misread.push(`price ${l.unit_price}`);
    if (misread.length) {
      add('not_in_document', i, misread.join(), `The AI read ${misread.join(' and ')}, but that is not in the PDF. Correct it.`, false,
        item && priceMisread ? { contract_price: cents(agreedPrice(item) * boxSize(l.uom, item)) } : {});
      if (item) return null;
    }
    const totalInvented = !misread.length && invented(l.line_total, was?.line_total);
    if (totalInvented) add('not_in_document', i, `line=${l.line_total}`, `The AI read a line total of ${l.line_total}, but that number is not in the PDF. Quantity and price are printed there.`, true);

    if (!item) {
      add('sku_unknown', i, l.sku, `"${l.sku || 'No part number'}" is not in the catalogue. Pick the right item once and it is remembered for this customer.`, false, {
        suggestions: suggest(l, m.items),
      });
      return null;
    }

    if (qtyOk && !totalInvented && l.unit_price !== null && l.line_total !== null && !same(cents(l.qty! * l.unit_price), l.line_total)) {
      add('line_math', i, `${l.qty}x${l.unit_price}=${l.line_total}`,
        `${l.qty} × ${money(l.unit_price)} is ${money(cents(l.qty! * l.unit_price))}, but the PO says ${money(l.line_total)}.`, true);
    }

    // Boxes to single units, when the catalogue knows the box size.
    const uom = UOM[norm(l.uom)] ?? (l.uom.trim() ? null : item.uom);
    let factor = 1;
    let note = crossRef && !l.picked_sku ? `Their part ${l.sku}` : '';
    if (uom !== item.uom) {
      if (uom === 'BX' && item.pack) {
        factor = item.pack;
        note = [note, `${l.qty} boxes of ${item.pack}`].filter(Boolean).join('. ');
      } else {
        add('uom_unknown', i, l.uom, `Ordered in "${l.uom}", but this item is sold per ${item.uom}. Correct the unit.`, false);
      }
    }

    const agreed = agreedPrice(item);
    const asked = l.unit_price === null ? null : l.unit_price / factor;
    if (asked === null || !same(asked, agreed)) {
      add('price_mismatch', i, String(l.unit_price),
        asked === null ? `No price on the PO. The agreed price is ${money(agreed)}.` : `The PO says ${money(asked)} per ${item.uom}. The agreed price is ${money(agreed)}.`,
        asked !== null, { contract_price: cents(agreed * factor) });
    }
    if (!qtyOk) return null;
    const unit = asked ?? agreed;
    return { sku: item.sku, description: item.description, qty: l.qty! * factor, uom: item.uom, unit_price: unit, total: cents(l.qty! * factor * unit), note };
  });

  const printedLines = d.lines.map((l) => l.line_total ?? (l.qty !== null && l.unit_price !== null ? cents(l.qty * l.unit_price) : null));
  if (d.stated_total !== null && !totalMisread && !issues.some((x) => x.code === 'not_in_document') && printedLines.length && printedLines.every((n) => n !== null)) {
    const sum = cents(printedLines.reduce<number>((a, n) => a + n!, 0));
    if (!same(sum, d.stated_total)) {
      add('total_mismatch', null, `${sum}/${d.stated_total}`, `The lines add up to ${money(sum)}, but the PO total says ${money(d.stated_total)}.`, true);
    }
  }

  return {
    buyer,
    issues,
    lines,
    total: cents(lines.reduce((a, l) => a + (l?.total ?? 0), 0)),
    ready: issues.every((x) => x.accepted) && lines.every(Boolean),
  };
}
