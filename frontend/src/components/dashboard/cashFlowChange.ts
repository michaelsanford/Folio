import type { PreviousCashFlow } from "../../types";
import { getDateLocale, parseIsoDate } from "../../utils/format";

export interface Change {
  direction: "up" | "down" | "none";
  /** Size of the change in whole dollars, as shown. */
  amount: number;
  /** Of the earlier figure; null when that is zero or less, or too small to show. */
  percentage: number | null;
}

/** How a figure moved, rounded the way it is shown so "$0" never carries an arrow. */
export function changeBetween(current: number, previous: number): Change {
  const amount = Math.round(Math.abs(current - previous));
  if (amount === 0) return { direction: "none", amount: 0, percentage: null };
  const percentage = previous > 0 ? Math.round((Math.abs(current - previous) / previous) * 1000) / 10 : null;
  return { direction: current > previous ? "up" : "down", amount, percentage: percentage || null };
}

/** "Nov 1–25", or "November" when the period is the whole month, in the person's language. */
export function periodLabel({ start, end }: Pick<PreviousCashFlow, "start" | "end">): string {
  const from = parseIsoDate(start);
  const to = parseIsoDate(end);
  const locale = getDateLocale();
  const lastDay = new Date(from.getFullYear(), from.getMonth() + 1, 0).getDate();
  const wholeMonth = from.getDate() === 1 && to.getMonth() === from.getMonth() && to.getDate() === lastDay;
  if (wholeMonth) return new Intl.DateTimeFormat(locale, { month: "long" }).format(from);
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" })
    .formatRange(from, to)
    .replace(/\s*–\s*/, "–");
}
