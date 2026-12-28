/** The sums of reconciling, in whole cents so that "zero" is exact. */
import type { ReconcileRow, ReconcileSheet } from "../../types";
import { getDateLocale, localIsoDate, parseIsoDate } from "../../utils/format";

export const toCents = (amount: number): number => Math.round(amount * 100);

/** The last day of the month before today, in local time. */
export const lastMonthEnd = (today: Date = new Date()): string =>
  localIsoDate(new Date(today.getFullYear(), today.getMonth(), 0));

export function yearEarlier(iso: string): string {
  const day = parseIsoDate(iso);
  day.setFullYear(day.getFullYear() - 1);
  return localIsoDate(day);
}

/** "November 12", with the year only when it isn't the statement's. */
export function spokenDate(iso: string, statementDate: string): string {
  const options: Intl.DateTimeFormatOptions = { month: "long", day: "numeric" };
  if (iso.slice(0, 4) !== statementDate.slice(0, 4)) options.year = "numeric";
  return new Intl.DateTimeFormat(getDateLocale(), options).format(parseIsoDate(iso));
}

/** What the ticked rows come to, as the account shows its balance. */
export function tickedCents(sheet: ReconcileSheet, isTicked: (row: ReconcileRow) => boolean): number {
  const unticked = sheet.rows.reduce((sum, row) => (isTicked(row) ? sum : sum + toCents(row.amount)), 0);
  return toCents(sheet.ledger_balance) - sheet.direction * unticked;
}

/**
 * The one row that would explain the difference on its own: ticking or
 * unticking it closes the gap, or it is ticked with its sign the wrong way
 * round (half the gap). Nothing when there is none, or more than one.
 */
export function likelyRow(
  sheet: ReconcileSheet,
  isTicked: (row: ReconcileRow) => boolean,
  difference: number,
): { row: ReconcileRow; wrongSign: boolean } | null {
  if (difference === 0) return null;
  const matches = sheet.rows.flatMap((row) => {
    const effect = sheet.direction * toCents(row.amount);
    const ticked = isTicked(row);
    if (effect === (ticked ? -difference : difference)) return [{ row, wrongSign: false }];
    if (ticked && -2 * effect === difference) return [{ row, wrongSign: true }];
    return [];
  });
  return matches.length === 1 ? matches[0] : null;
}
