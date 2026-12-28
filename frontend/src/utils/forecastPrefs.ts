/**
 * What the person chose on the cash flow forecast: window, pay schedule, own
 * paycheque amount and payday. Only chosen values are kept, so an absent amount
 * means "use the estimate".
 *
 * localStorage paints the first load; usePreferencesSync applies and saves the
 * copy in their profile, and it is forgotten here at sign-out.
 */
import { useSyncExternalStore } from "react";
import type { ForecastPreferences } from "../types";
import { localIsoDate, parseIsoDate } from "./format";

const STORAGE_KEY = "folio.forecast";
/** The server's limit. */
export const MAX_PAY_AMOUNT = 10_000_000;

const DAYS = [30, 60, 90] as const;
const PAY_CYCLES = ["BI_WEEKLY", "SEMI_MONTHLY", "MONTHLY", "NONE"] as const;

const EMPTY: ForecastPreferences = Object.freeze({});

export const isPayAmount = (value: unknown): value is number =>
  typeof value === "number" && value > 0 && value <= MAX_PAY_AMOUNT;

/** A real calendar day. Years before 2000 are a date still being typed. */
export const isPayDate = (value: unknown): value is string =>
  typeof value === "string" && /^2\d{3}-\d{2}-\d{2}$/.test(value) && localIsoDate(parseIsoDate(value)) === value;

/** Keeps the valid fields, always in the same order; anything else is dropped. */
export const sanitizeForecastPrefs = (value: unknown): ForecastPreferences => {
  if (!value || typeof value !== "object") return EMPTY;
  const v = value as Record<string, unknown>;
  const out: ForecastPreferences = {};
  if (DAYS.includes(v.days as 30)) out.days = v.days as ForecastPreferences["days"];
  if (PAY_CYCLES.includes(v.pay_cycle as "NONE")) out.pay_cycle = v.pay_cycle as ForecastPreferences["pay_cycle"];
  if (isPayAmount(v.pay_amount)) out.pay_amount = v.pay_amount;
  if (isPayDate(v.next_pay_date)) out.next_pay_date = v.next_pay_date;
  return Object.keys(out).length ? out : EMPTY;
};

const load = (): ForecastPreferences => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return raw ? sanitizeForecastPrefs(JSON.parse(raw)) : EMPTY;
  } catch {
    return EMPTY;
  }
};

let current: ForecastPreferences = load();
const listeners = new Set<() => void>();

export const getForecastPrefs = (): ForecastPreferences => current;

/** Replaces everything (applying the profile copy); a field left out is forgotten. */
export const setForecastPrefs = (value: unknown): void => {
  const next = sanitizeForecastPrefs(value);
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  try {
    if (next === EMPTY) globalThis.localStorage?.removeItem(STORAGE_KEY);
    else globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: the choice lasts for this session only */
  }
  listeners.forEach((l) => l());
};

/** Changes some fields and keeps the rest; undefined clears one. */
export const updateForecastPrefs = (patch: ForecastPreferences): void => setForecastPrefs({ ...current, ...patch });

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useForecastPrefs = (): ForecastPreferences =>
  useSyncExternalStore(subscribe, getForecastPrefs, getForecastPrefs);
