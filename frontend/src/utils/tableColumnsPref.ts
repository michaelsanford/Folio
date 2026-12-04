/**
 * The optional table columns and cell details each person has switched on,
 * per table (the DataTable "Show" chips). A table with no entry uses its own
 * defaults.
 *
 * localStorage paints the first load; usePreferencesSync then applies and
 * saves the copy in the user's profile, so the choice follows them across
 * devices.
 */
import { useSyncExternalStore } from "react";

export type TableId = "ledger";
export type TableColumns = Partial<Record<TableId, string[]>>;

const STORAGE_KEY = "folio.table.columns";
const TABLES: readonly TableId[] = ["ledger"];
const MAX_IDS = 12;
const ID = /^[a-z][a-z0-9_-]{0,31}$/;

const EMPTY: TableColumns = Object.freeze({});

const sanitize = (value: unknown): TableColumns => {
  if (!value || typeof value !== "object") return EMPTY;
  const out: TableColumns = {};
  for (const table of TABLES) {
    const ids = (value as Record<string, unknown>)[table];
    if (!Array.isArray(ids)) continue;
    out[table] = [...new Set(ids.filter((v): v is string => typeof v === "string" && ID.test(v)))].slice(0, MAX_IDS);
  }
  return Object.keys(out).length ? out : EMPTY;
};

const load = (): TableColumns => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return raw ? sanitize(JSON.parse(raw)) : EMPTY;
  } catch {
    return EMPTY;
  }
};

let current: TableColumns = load();
const listeners = new Set<() => void>();

export const getTableColumns = (): TableColumns => current;

/** Replaces every table's choice (applying the profile copy). */
export const setTableColumns = (value: unknown): void => {
  const next = sanitize(value);
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    /* storage unavailable: the choice lasts for this session only */
  }
  listeners.forEach((l) => l());
};

/** Sets one table's shown ids. */
export const setShownColumns = (table: TableId, ids: string[]): void => setTableColumns({ ...current, [table]: ids });

export const subscribeTableColumns = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useTableColumns = (): TableColumns =>
  useSyncExternalStore(subscribeTableColumns, getTableColumns, getTableColumns);

/** One table's stored choice, or null for its defaults. */
export const useShownColumns = (table: TableId): string[] | null => useTableColumns()[table] ?? null;
