import type { RouteParams } from "../../utils/route";
import { localIsoDate } from "../../utils/format";
import { currentMonth } from "./month";

/**
 * The dates of the month the figures are of (the current one without it), first
 * to last day, and the one account they are of when the filter leaves only one.
 */
export function monthParams(month: string = currentMonth(), account?: string): RouteParams {
  const [year, number] = month.split("-").map(Number);
  // Day 0 of the next month is the last day of this one.
  const params: RouteParams = { from: `${month}-01`, to: localIsoDate(new Date(year, number, 0)) };
  if (account) params.account = account;
  return params;
}

/** A report of one month's income or spending. */
export const reportParams = (kind: "income" | "expense", month?: string, account?: string): RouteParams => ({
  range: "custom",
  kind,
  ...monthParams(month, account),
});

/** The ledger showing what a category counted in a month. */
export const categoryParams = (categoryId: string, month?: string, account?: string): RouteParams => ({
  ...(categoryId === "uncategorized" ? { uncategorized: "1" } : { category: categoryId }),
  ...monthParams(month, account),
});

/** An account row that leads to its transactions. */
export const rowLink = "rounded-lg bg-surface-hover transition-colors cursor-pointer";
