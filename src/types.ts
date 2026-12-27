export interface ExtractedLine {
  sku: string; // exactly as printed on the purchase order
  description: string;
  qty: number | null;
  uom: string;
  unit_price: number | null;
  line_total: number | null;
}
export interface Extracted {
  po_number: string;
  po_date: string; // YYYY-MM-DD or ""
  requested_date: string; // YYYY-MM-DD or ""
  buyer_name: string;
  ship_to: string;
  notes: string;
  stated_total: number | null;
  lines: ExtractedLine[];
}
export interface DraftLine extends ExtractedLine {
  /** Catalogue item picked by a person. Empty until they pick one. */
  picked_sku: string;
}
export interface DraftOrder extends Omit<Extracted, 'lines'> {
  lines: DraftLine[];
}
export interface Item { sku: string; description: string; uom: string; pack: number | null; price: number }
export interface Buyer { id: string; name: string }
export interface Master {
  items: Item[];
  buyers: Buyer[];
  /** `${buyer id}|${sku}` to contract price */
  contract: Record<string, number>;
  /** `${buyer id}|${their part number}` to our sku */
  crossRefs: Record<string, string>;
  /** `${buyer id}|${po number}` to our order number */
  existingOrders: Record<string, string>;
  today: string;
}
export type IssueCode =
  | 'po_number_missing' | 'buyer_unknown' | 'duplicate_po' | 'no_lines' | 'sku_unknown' | 'qty_invalid'
  | 'uom_unknown' | 'price_mismatch' | 'line_math' | 'total_mismatch' | 'not_in_document' | 'date_past';
export interface Issue {
  /** Changes when the value changes, so an old "accept" never covers a new number. */
  key: string;
  code: IssueCode;
  line: number | null;
  message: string;
  /** A person may accept this one with a click. The others need a corrected value. */
  acceptable: boolean;
  accepted: boolean;
  suggestions?: string[];
  contract_price?: number;
}
export interface OrderLine { sku: string; description: string; qty: number; uom: string; unit_price: number; total: number; note: string }
export interface CheckResult {
  buyer: Buyer | null;
  issues: Issue[];
  lines: (OrderLine | null)[];
  total: number;
  ready: boolean;
}
