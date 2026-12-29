import type { Receipt } from "../../types";
import { formatDate, formatMoney, joinNaturally } from "../../utils/format";

/** What a read receipt says, on one line. */
export function readSummary(receipt: Receipt, currency: string): string {
  const money = (cents: number) => formatMoney(cents / 100, { currency });
  const taxes: Array<[string, number | null | undefined]> = [
    ["GST", receipt.read_gst_cents],
    ["HST", receipt.read_hst_cents],
    [receipt.read_provincial_kind ?? "Provincial tax", receipt.read_provincial_cents],
    ["Tax", receipt.read_tax_cents],
  ];
  return [
    receipt.read_total_cents == null ? "Searchable. No total found." : `Total ${money(receipt.read_total_cents)}`,
    formatDate(receipt.read_date),
    ...taxes.map(([name, cents]) => (cents == null ? "" : `${name} ${money(cents)}`)),
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * A sentence when the receipts and the transaction disagree, else null. Several
 * receipts may be photos of one long slip (so any one of them may carry the
 * total) or separate slips (so they may add up). With any total unknown,
 * nothing can be said.
 */
export function mismatchText(receipts: Receipt[], amount: number, currency: string): string | null {
  const totals: number[] = [];
  for (const r of receipts) {
    if (r.read_status !== "read" || r.read_total_cents == null) return null;
    totals.push(r.read_total_cents);
  }
  const cents = Math.round(Math.abs(amount) * 100);
  if (!totals.length || totals.includes(cents) || totals.reduce((a, b) => a + b, 0) === cents) return null;
  const money = (value: number) => formatMoney(value / 100, { currency });
  const distinct = [...new Set(totals)].map(money);
  const said = distinct.length === 1 ? "Receipt says" : "Receipts say";
  return `${said} ${joinNaturally(distinct)}, transaction is ${money(cents)}`;
}
