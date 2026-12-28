import type { api } from "../../services/api";
import type { Transaction } from "../../types";
import { formatDate, formatMoney, localIsoDate } from "../../utils/format";
import type { RouteParams } from "../../utils/route";

export const JOINT = "Joint or unassigned";

/** The list filters a row is shown under. */
export interface LedgerFilters {
  accountId?: string;
  categoryId: string;
  memberId: string;
  tagId?: string;
  search: string;
  from?: string;
  to?: string;
  uncategorized?: boolean;
  /** Amount sizes as typed; the sign doesn't matter. */
  min?: string;
  max?: string;
}

export type SortKey = "date" | "payee" | "amount";
export interface LedgerSort {
  key: SortKey;
  order: "asc" | "desc";
}

const SORT_FIELDS: Record<SortKey, string> = { date: "transaction_date", payee: "normalized_payee", amount: "amount" };
/** The direction a column starts in when first chosen. */
const FIRST_ORDER: Record<SortKey, LedgerSort["order"]> = { date: "desc", payee: "asc", amount: "desc" };

export const SORT_CHOICES: Array<{ sort: LedgerSort; label: string }> = [
  { sort: { key: "date", order: "desc" }, label: "Newest first" },
  { sort: { key: "date", order: "asc" }, label: "Oldest first" },
  { sort: { key: "payee", order: "asc" }, label: "Payee, A to Z" },
  { sort: { key: "payee", order: "desc" }, label: "Payee, Z to A" },
  { sort: { key: "amount", order: "desc" }, label: "Amount, high to low" },
  { sort: { key: "amount", order: "asc" }, label: "Amount, low to high" },
];

/** A real calendar day as YYYY-MM-DD, else "": the address may hold anything. */
const day = (value?: string): string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return "";
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value) ? value : "";
};

/** A typed amount's size, or undefined when it isn't a number. */
const size = (value?: string): number | undefined => {
  const n = value ? Math.abs(Number(value)) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

export const readFilters = (params: RouteParams): Required<LedgerFilters> => ({
  accountId: params.account ?? "",
  categoryId: params.category ?? "",
  memberId: params.person ?? "",
  tagId: params.tag ?? "",
  search: params.q ?? "",
  from: day(params.from),
  to: day(params.to),
  uncategorized: params.uncategorized === "1",
  min: size(params.min) === undefined ? "" : params.min!,
  max: size(params.max) === undefined ? "" : params.max!,
});

export function readSort(params: RouteParams): LedgerSort {
  const key: SortKey = params.sort === "payee" || params.sort === "amount" ? params.sort : "date";
  const order = params.order === "asc" || params.order === "desc" ? params.order : FIRST_ORDER[key];
  return { key, order };
}

/** Newest first is the usual order, so it stays out of the address. */
export const sortParams = ({ key, order }: LedgerSort): RouteParams =>
  key === "date" && order === "desc" ? { sort: "", order: "" } : { sort: key, order };

/** Pressing a column header: flip its direction, or start on it. */
export const nextSort = (current: LedgerSort, key: SortKey): LedgerSort => ({
  key,
  order: current.key !== key ? FIRST_ORDER[key] : current.order === "asc" ? "desc" : "asc",
});

/** Why a range can't match anything, or null when it can. */
export function rangeProblem(filters: LedgerFilters): string | null {
  if (filters.from && filters.to && filters.from > filters.to) {
    return "The From date is after the To date, so nothing can match.";
  }
  const min = size(filters.min);
  const max = size(filters.max);
  if (min !== undefined && max !== undefined && min > max) {
    return "The smallest amount is more than the largest, so nothing can match.";
  }
  return null;
}

/** What to ask the server for, apart from the page. */
export function toQuery(filters: LedgerFilters, sort: LedgerSort): NonNullable<Parameters<typeof api.getTransactions>[0]> {
  return {
    account_id: filters.accountId || undefined,
    category_id: filters.categoryId || undefined,
    assigned_member_id: filters.memberId || undefined,
    tag_id: filters.tagId || undefined,
    search: filters.search || undefined,
    start_date: filters.from || undefined,
    end_date: filters.to || undefined,
    is_uncategorized: filters.uncategorized ? true : undefined,
    min_size: size(filters.min),
    max_size: size(filters.max),
    sort_by: SORT_FIELDS[sort.key],
    sort_order: sort.order,
  };
}

export const DATE_PRESETS = [
  { id: "this-month", label: "This month" },
  { id: "last-month", label: "Last month" },
  { id: "this-year", label: "This year" },
  { id: "last-year", label: "Last year" },
] as const;

export function presetRange(id: string, today: Date = new Date()): { from: string; to: string } {
  const year = today.getFullYear();
  const month = today.getMonth();
  if (id === "this-year" || id === "last-year") {
    const y = id === "this-year" ? year : year - 1;
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
  const first = new Date(year, id === "this-month" ? month : month - 1, 1);
  return { from: localIsoDate(first), to: localIsoDate(new Date(first.getFullYear(), first.getMonth() + 1, 0)) };
}

export const NO_FILTERS: RouteParams = {
  account: "",
  category: "",
  person: "",
  tag: "",
  q: "",
  from: "",
  to: "",
  uncategorized: "",
  min: "",
  max: "",
};

export interface FilterChip {
  id: string;
  label: string;
  /** The parameters to clear to remove it. */
  clear: RouteParams;
}

const money = (value: string) => formatMoney(size(value) ?? 0);

/** The filters set in the panel, one chip each. */
export function panelChips(f: Required<LedgerFilters>): FilterChip[] {
  const chips: FilterChip[] = [];
  if (f.from || f.to) {
    const label =
      f.from && f.to
        ? `Dates: ${formatDate(f.from)} to ${formatDate(f.to)}`
        : f.from
          ? `From ${formatDate(f.from)}`
          : `Up to ${formatDate(f.to)}`;
    chips.push({ id: "dates", label, clear: { from: "", to: "" } });
  }
  if (f.uncategorized) chips.push({ id: "uncategorized", label: "Uncategorized only", clear: { uncategorized: "" } });
  if (f.min || f.max) {
    const label =
      f.min && f.max
        ? `Amount: ${money(f.min)} to ${money(f.max)}`
        : f.min
          ? `Amount at least ${money(f.min)}`
          : `Amount at most ${money(f.max)}`;
    chips.push({ id: "amount", label, clear: { min: "", max: "" } });
  }
  return chips;
}

/**
 * Whether an edited row can be put back where it was from the server's copy,
 * instead of reloading the page. Only when it surely still matches the filters
 * and keeps its place: same account, same date and time, and unchanged in
 * whatever the server searched or sorted by.
 */
export const editStaysInPlace = (
  before: Transaction,
  after: Transaction | null | undefined,
  filters: LedgerFilters,
  sort: LedgerSort = { key: "date", order: "desc" },
): after is Transaction => {
  if (!after || after.id !== before.id) return false;
  if (after.account_id !== before.account_id) return false;
  if (after.transaction_date !== before.transaction_date) return false;
  if (filters.categoryId && !after.splits?.some((s) => s.category_id === filters.categoryId)) return false;
  if (filters.uncategorized && after.splits?.some((s) => s.category_id)) return false;
  if (filters.memberId) {
    const member = after.assigned_member_id ?? null;
    if (filters.memberId === "unassigned" ? member !== null : member !== filters.memberId) return false;
  }
  if (filters.tagId && !after.tags?.some((t) => t.id === filters.tagId)) return false;
  const amountSize = Math.abs(after.amount);
  if (amountSize < (size(filters.min) ?? 0) || amountSize > (size(filters.max) ?? Infinity)) return false;
  const payeeChanged =
    after.raw_payee !== before.raw_payee || (after.normalized_payee ?? null) !== (before.normalized_payee ?? null);
  if (sort.key === "payee" && payeeChanged) return false;
  if (sort.key === "amount" && after.amount !== before.amount) return false;
  if (filters.search) {
    if (payeeChanged || (after.notes ?? null) !== (before.notes ?? null)) return false;
    // The search may have matched the amount or one part of a split.
    if (after.amount !== before.amount) return false;
    const stillThere = (amount: number) => amount === after.amount || after.splits?.some((s) => s.amount === amount);
    if (!(before.splits ?? []).every((s) => stillThere(s.amount))) return false;
  }
  return true;
};
