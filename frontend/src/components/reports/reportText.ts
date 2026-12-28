/** Figures and dates on the Reports screen, in words. */
import type { ReportKind } from "../../types";
import { formatDate, formatMoney, formatPercent } from "../../utils/format";

export const kindNoun = (kind: ReportKind): string => (kind === "expense" ? "spending" : "income");

/** "January 1, 2026 to March 31, 2026". */
export const dateRange = (start: string, end: string): string =>
  start === end ? formatDate(start, "long") : `${formatDate(start, "long")} to ${formatDate(end, "long")}`;

/** "2026-03" as "Mar 2026". */
export const monthName = (month: string): string => formatDate(`${month}-01`, "monthYear");

export interface ReportChange {
  direction: "up" | "down" | "none";
  /** "Up $420.00 (+8.2%)". */
  text: string;
  /** Null when nothing moved. More spending is not good news; more income is. */
  good: boolean | null;
}

export function reportChange(current: number, previous: number, kind: ReportKind, currency: string): ReportChange {
  const cents = Math.round(current * 100) - Math.round(previous * 100);
  if (cents === 0) return { direction: "none", text: "No change", good: null };
  const direction = cents > 0 ? "up" : "down";
  // A share of zero or of a net refund means nothing.
  const percent = previous > 0 ? Math.round((cents / 100 / previous) * 1000) / 10 : 0;
  const amount = formatMoney(Math.abs(cents) / 100, { currency });
  return {
    direction,
    text: `${direction === "up" ? "Up" : "Down"} ${amount}${percent ? ` (${formatPercent(percent, true)})` : ""}`,
    good: direction === (kind === "expense" ? "down" : "up"),
  };
}
