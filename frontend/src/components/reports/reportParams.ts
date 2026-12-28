/** What the Reports screen shows, read from and written to the address. */
import type { Account, Category, HouseholdMember, ReportCompare, ReportKind, ReportParams, Tag } from "../../types";
import { localIsoDate } from "../../utils/format";
import type { RouteParams } from "../../utils/route";

export const GROUPS = [
  { id: "category", label: "Category", api: "category" },
  { id: "payee", label: "Payee", api: "payee" },
  { id: "person", label: "Person", api: "member" },
  { id: "account", label: "Account", api: "account" },
  { id: "tag", label: "Tag", api: "tag" },
] as const;

export const RANGES = [
  { id: "this-month", label: "This month" },
  { id: "last-month", label: "Last month" },
  { id: "last-3-months", label: "Last 3 months" },
  { id: "this-year", label: "This year" },
  { id: "last-year", label: "Last year" },
  { id: "last-12-months", label: "Last 12 months" },
  { id: "custom", label: "Custom dates" },
] as const;

export const COMPARISONS = [
  { id: "previous_year", label: "Same dates last year" },
  { id: "previous_period", label: "The period before" },
  { id: "none", label: "Nothing" },
] as const;

export type GroupChoice = (typeof GROUPS)[number]["id"];
export type RangeId = (typeof RANGES)[number]["id"];
export type CompareChoice = ReportCompare | "none";

export interface ReportView {
  kind: ReportKind;
  group: GroupChoice;
  range: RangeId;
  compare: CompareChoice;
  /** The dates the range stands for, YYYY-MM-DD, both included. */
  from: string;
  to: string;
  account: string;
  category: string;
  person: string;
  tag: string;
}

export interface Known {
  accounts: Account[];
  categories: Category[];
  householdMembers: HouseholdMember[];
  /** Null until they have loaded, or when they could not be. */
  tags: Tag[] | null;
}

/** A real day from 1900 to 2100 as YYYY-MM-DD, else "": the address may hold anything. */
export function validDay(value: string | undefined): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1900 || year > 2100) return "";
  return localIsoDate(new Date(year, month - 1, day)) === value ? value : "";
}

/**
 * The dates of a range. "This month" and "this year" end today, so a comparison
 * covers as many days. "Last 3 months" and "last 12 months" are full calendar
 * months ending with last month.
 */
export function rangeDates(range: Exclude<RangeId, "custom">, today: Date = new Date()): { from: string; to: string } {
  const year = today.getFullYear();
  const month = today.getMonth();
  // Day 0 of a month is the last day of the one before.
  const day = (y: number, m: number, d: number) => localIsoDate(new Date(y, m, d));
  const lastMonthEnd = day(year, month, 0);
  switch (range) {
    case "this-month":
      return { from: day(year, month, 1), to: localIsoDate(today) };
    case "last-month":
      return { from: day(year, month - 1, 1), to: lastMonthEnd };
    case "last-3-months":
      return { from: day(year, month - 3, 1), to: lastMonthEnd };
    case "this-year":
      return { from: day(year, 0, 1), to: localIsoDate(today) };
    case "last-year":
      return { from: day(year - 1, 0, 1), to: day(year - 1, 11, 31) };
    case "last-12-months":
      return { from: day(year, month - 12, 1), to: lastMonthEnd };
  }
}

const oneOf = <T extends string>(choices: readonly { id: T }[], value: string | undefined, fallback: T): T =>
  choices.find((c) => c.id === value)?.id ?? fallback;

/** The view an address asks for; anything unknown becomes the default. */
export function readReport(params: RouteParams, known: Known, today: Date = new Date()): ReportView {
  const range = oneOf<RangeId>(RANGES, params.range, "this-year");
  const thisYear = rangeDates("this-year", today);
  const dates =
    range === "custom"
      ? { from: validDay(params.from) || thisYear.from, to: validDay(params.to) || thisYear.to }
      : rangeDates(range, today);
  const listed = (items: { id: string }[], id: string | undefined) => (items.some((i) => i.id === id) ? id! : "");
  return {
    kind: params.kind === "income" ? "income" : "expense",
    group: oneOf<GroupChoice>(GROUPS, params.group, "category"),
    range,
    compare: oneOf<CompareChoice>(COMPARISONS, params.compare, "previous_year"),
    ...dates,
    account: listed(
      known.accounts.filter((a) => !a.redacted),
      params.account,
    ),
    category:
      params.category === "uncategorized"
        ? "uncategorized"
        : listed(
            known.categories.filter((c) => c.type !== "TRANSFER"),
            params.category,
          ),
    person: params.person === "unassigned" ? "unassigned" : listed(known.householdMembers, params.person),
    // Without the list there is nothing to check against: the server will.
    tag: known.tags === null ? (params.tag ?? "") : listed(known.tags, params.tag),
  };
}

/** What to ask the server for, or null when the dates can't match anything. */
export function toQuery(view: ReportView): ReportParams | null {
  if (view.from > view.to) return null;
  return {
    start: view.from,
    end: view.to,
    group_by: GROUPS.find((g) => g.id === view.group)!.api,
    kind: view.kind,
    compare: view.compare === "none" ? undefined : view.compare,
    account_id: view.account || undefined,
    category_id: view.category || undefined,
    member_id: view.person || undefined,
    tag_id: view.tag || undefined,
  };
}

export const NO_REPORT_FILTERS: RouteParams = { account: "", category: "", person: "", tag: "" };
