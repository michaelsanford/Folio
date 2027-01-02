/**
 * Number and money formatting for the whole UI.
 *
 * Conventions (negative style, separators, symbol placement) are saved to your
 * profile and held in a small module-level store, so plain functions like
 * `formatMoney` work outside React. Components that must re-render on change
 * subscribe through `useFormatPrefs`.
 */

export type NegativeStyle = "minus" | "parentheses";
export type GroupSeparator = "," | "." | " " | "'" | "";
export type DecimalSeparator = "." | ",";
export type SymbolPosition = "before" | "after";
export type FormatPreset = "en-CA" | "fr-CA" | "accounting" | "custom";

export interface NumberFormatPrefs {
  preset: FormatPreset;
  negativeStyle: NegativeStyle;
  groupSeparator: GroupSeparator;
  decimalSeparator: DecimalSeparator;
  symbolPosition: SymbolPosition;
  symbolSpace: boolean;
}

export const FORMAT_PRESETS: Record<Exclude<FormatPreset, "custom">, { label: string; prefs: NumberFormatPrefs }> = {
  "en-CA": {
    label: "English (Canada)",
    prefs: { preset: "en-CA", negativeStyle: "minus", groupSeparator: ",", decimalSeparator: ".", symbolPosition: "before", symbolSpace: false },
  },
  "fr-CA": {
    label: "Français (Canada)",
    prefs: { preset: "fr-CA", negativeStyle: "minus", groupSeparator: " ", decimalSeparator: ",", symbolPosition: "after", symbolSpace: true },
  },
  accounting: {
    label: "Accounting (brackets)",
    prefs: { preset: "accounting", negativeStyle: "parentheses", groupSeparator: ",", decimalSeparator: ".", symbolPosition: "before", symbolSpace: false },
  },
};

export const DEFAULT_FORMAT_PREFS: NumberFormatPrefs = FORMAT_PRESETS["en-CA"].prefs;

const STORAGE_KEY = "folio-number-format";
const MINUS = "−";

const GROUPS: readonly GroupSeparator[] = [",", ".", " ", "'", ""];

/** Coerces any partial/unknown input into a valid, self-consistent prefs object. */
export const normalizePrefs = (input: Partial<NumberFormatPrefs> | null | undefined): NumberFormatPrefs => {
  const p = { ...DEFAULT_FORMAT_PREFS, ...(input ?? {}) };
  const prefs: NumberFormatPrefs = {
    preset: ["en-CA", "fr-CA", "accounting", "custom"].includes(p.preset) ? p.preset : "custom",
    negativeStyle: p.negativeStyle === "parentheses" ? "parentheses" : "minus",
    groupSeparator: GROUPS.includes(p.groupSeparator) ? p.groupSeparator : ",",
    decimalSeparator: p.decimalSeparator === "," ? "," : ".",
    symbolPosition: p.symbolPosition === "after" ? "after" : "before",
    symbolSpace: Boolean(p.symbolSpace),
  };
  // Group and decimal separators must differ or numbers become ambiguous.
  if (prefs.groupSeparator === prefs.decimalSeparator) {
    prefs.decimalSeparator = prefs.groupSeparator === "." ? "," : ".";
  }
  return prefs;
};

const load = (): NumberFormatPrefs => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return raw ? normalizePrefs(JSON.parse(raw)) : DEFAULT_FORMAT_PREFS;
  } catch {
    return DEFAULT_FORMAT_PREFS;
  }
};

let current: NumberFormatPrefs = load();
const listeners = new Set<() => void>();

export const getFormatPrefs = (): NumberFormatPrefs => current;

export const setFormatPrefs = (next: Partial<NumberFormatPrefs>): void => {
  current = normalizePrefs({ ...current, ...next });
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    /* storage unavailable: preference lasts for this session only */
  }
  listeners.forEach((l) => l());
};

export const subscribeFormatPrefs = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Locale used for dates and month names, following the number preset. */
export const getDateLocale = (): string => (current.preset === "fr-CA" ? "fr-CA" : "en-CA");

// ---------------------------------------------------------------------------
// Core assembly
// ---------------------------------------------------------------------------

const symbols = new Map<string, string>();
const currencySymbol = (currency: string): string => {
  let s = symbols.get(currency);
  if (s === undefined) {
    try {
      const part = new Intl.NumberFormat("en-CA", { style: "currency", currency })
        .formatToParts(0)
        .find((x) => x.type === "currency");
      s = part?.value ?? currency;
    } catch {
      s = currency;
    }
    symbols.set(currency, s);
  }
  return s;
};

/** Groups and joins an absolute value: 48210.4 → "48,210.40" under en-CA. */
const formatDigits = (abs: number, minFrac: number, maxFrac: number, prefs: NumberFormatPrefs): string => {
  const fixed = abs.toLocaleString("en-US", {
    minimumFractionDigits: minFrac,
    maximumFractionDigits: maxFrac,
    useGrouping: false,
  });
  const [int, frac] = fixed.split(".");
  const grouped = prefs.groupSeparator ? int.replace(/\B(?=(\d{3})+(?!\d))/g, prefs.groupSeparator) : int;
  return frac ? `${grouped}${prefs.decimalSeparator}${frac}` : grouped;
};

const withSymbol = (body: string, symbol: string, prefs: NumberFormatPrefs): string => {
  const gap = prefs.symbolSpace ? " " : "";
  return prefs.symbolPosition === "before" ? `${symbol}${gap}${body}` : `${body}${gap}${symbol}`;
};

const withSign = (body: string, negative: boolean, signed: boolean, isPositive: boolean, prefs: NumberFormatPrefs): string => {
  if (negative) return prefs.negativeStyle === "parentheses" ? `(${body})` : `${MINUS}${body}`;
  if (signed && isPositive && prefs.negativeStyle === "minus") return `+${body}`;
  return body;
};

/** "USD", "USD and EUR", "USD, EUR and GBP". */
export const joinNaturally = (items: string[]): string =>
  items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

const safe = (v: number): number => (Number.isFinite(v) ? v : 0);

// ---------------------------------------------------------------------------
// Public formatters
// ---------------------------------------------------------------------------

export interface MoneyFormatOptions {
  /** Show cents. Defaults to true. */
  cents?: boolean;
  /** Prefix positive values with "+" (minus style only; accounting style never marks positives). */
  signed?: boolean;
  currency?: string;
  /** Most decimals to show, for a price per unit (see `priceDecimals`). Defaults to 2. */
  decimals?: number;
}

/**
 * A money amount split into the pieces a figure is drawn from, so the cents
 * can be styled and decimals lined up: `lead` + `whole` + `fraction` + `trail`
 * is the formatted string.
 *
 *   en-CA       −$48,210.40  → lead "−$", whole "48,210", fraction ".40", trail ""
 *   fr-CA       48 210,40 $  → lead "",   whole "48 210", fraction ",40", trail " $"
 *   accounting  ($48,210.40) → lead "($", whole "48,210", fraction ".40", trail ")"
 */
export interface MoneyParts {
  lead: string;
  whole: string;
  /** Decimal separator and cents, or "" when cents are hidden. */
  fraction: string;
  trail: string;
  /** Shown as a negative (after rounding: −0.004 is not negative). */
  negative: boolean;
  /** Shown as a positive (after rounding). */
  positive: boolean;
  /** Negatives are wrapped in brackets, so other figures in a stack need a hidden ")" to line up. */
  bracketed: boolean;
}

export const moneyParts = (value: number, opts: MoneyFormatOptions = {}, prefs: NumberFormatPrefs = current): MoneyParts => {
  const { cents = true, signed = false, currency = "CAD", decimals = 2 } = opts;
  const v = safe(value);
  const digits = cents ? decimals : 0;
  // Rounding to zero should never show a sign.
  const rounded = Number(Math.abs(v).toFixed(digits));
  const negative = v < 0 && rounded !== 0;
  const positive = v > 0 && rounded !== 0;
  const bracketed = prefs.negativeStyle === "parentheses";

  const digitsText = formatDigits(Math.abs(v), cents ? 2 : 0, digits, prefs);
  const sep = cents ? digitsText.lastIndexOf(prefs.decimalSeparator) : -1;
  const whole = sep === -1 ? digitsText : digitsText.slice(0, sep);
  const fraction = sep === -1 ? "" : digitsText.slice(sep);

  const symbol = currencySymbol(currency);
  const gap = prefs.symbolSpace ? " " : "";
  let lead = prefs.symbolPosition === "before" ? `${symbol}${gap}` : "";
  let trail = prefs.symbolPosition === "after" ? `${gap}${symbol}` : "";

  if (negative) {
    if (bracketed) {
      lead = `(${lead}`;
      trail = `${trail})`;
    } else {
      lead = `${MINUS}${lead}`;
    }
  } else if (signed && positive && !bracketed) {
    lead = `+${lead}`;
  }
  return { lead, whole, fraction, trail, negative, positive, bracketed };
};

/**
 * Decimals a price per unit needs: cents from a dollar up, four below it, and
 * enough for three figures of a price under a cent (0.0000123).
 */
export const priceDecimals = (price: number | null | undefined): number => {
  const abs = Math.abs(safe(price ?? 0));
  if (abs === 0 || abs >= 1) return 2;
  return abs >= 0.01 ? 4 : Math.min(8, 2 - Math.floor(Math.log10(abs)));
};

/** Formats a major-unit amount, e.g. 48210.4 → "$48,210.40", "48 210,40 $" or "($48,210.40)". */
export const formatMoney = (value: number, opts: MoneyFormatOptions = {}, prefs: NumberFormatPrefs = current): string => {
  const p = moneyParts(value, opts, prefs);
  return `${p.lead}${p.whole}${p.fraction}${p.trail}`;
};

/** Compact axis label, e.g. 48210 → "$48k". */
export const formatMoneyCompact = (value: number, currency = "CAD", prefs: NumberFormatPrefs = current): string => {
  const v = safe(value);
  const abs = Math.abs(v);
  let core: string;
  if (abs >= 1_000_000) core = `${formatDigits(abs / 1_000_000, 1, 1, prefs)}M`;
  else if (abs >= 1_000) core = `${formatDigits(Math.round(abs / 1_000), 0, 0, prefs)}k`;
  else core = formatDigits(Math.round(abs), 0, 0, prefs);
  return withSign(withSymbol(core, currencySymbol(currency), prefs), v < 0, false, false, prefs);
};

export interface PercentOptions {
  /** Show + on gains. */
  signed?: boolean;
  /** Fixed decimals (e.g. 2 for a rate like 4.79 %). Default: none for a
   * whole number, else one. */
  digits?: number;
}

/** A percentage in the person's number format: ``value`` is already in
 * percent. The second argument is ``signed`` or an options object. */
export const formatPercent = (
  value: number | null | undefined,
  signedOrOptions: boolean | PercentOptions = false,
  prefs: NumberFormatPrefs = current,
): string => {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const { signed = false, digits } =
    typeof signedOrOptions === "boolean" ? { signed: signedOrOptions } : signedOrOptions;
  const frac = digits ?? (value % 1 === 0 ? 0 : 1);
  const gap = prefs.preset === "fr-CA" ? " " : "";
  const body = `${formatDigits(Math.abs(value), frac, frac, prefs)}${gap}%`;
  return withSign(body, value < 0, signed, value > 0, prefs);
};

export type DateStyle = "short" | "medium" | "long" | "month" | "monthYear";

const DATE_FORMATS: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  short: { year: "numeric", month: "2-digit", day: "2-digit" },
  medium: { year: "numeric", month: "short", day: "numeric" }, // Dec 15, 2026
  long: { year: "numeric", month: "long", day: "numeric" }, // December 15, 2026
  month: { month: "short", day: "numeric" }, // Dec 15
  monthYear: { year: "numeric", month: "short" }, // Dec 2026
};

/**
 * A calendar date for display, in the person's language (``getDateLocale``).
 * A plain ``YYYY-MM-DD`` (or the date part of a timestamp) is read as that
 * calendar day, never shifted by the time zone. "" for a missing or invalid
 * date.
 */
export function formatDate(iso: string | null | undefined, style: DateStyle = "medium"): string {
  if (!iso) return "";
  const day = /^\d{4}-\d{2}-\d{2}/.test(iso) ? parseIsoDate(iso) : new Date(iso);
  if (Number.isNaN(day.getTime())) return "";
  return new Intl.DateTimeFormat(getDateLocale(), DATE_FORMATS[style]).format(day);
}

/** Plain number with the user's separators, e.g. counts and share quantities. */
export const formatNumber = (value: number, maxFractionDigits = 0, prefs: NumberFormatPrefs = current): string => {
  const v = safe(value);
  const body = formatDigits(Math.abs(v), 0, maxFractionDigits, prefs);
  return v < 0 ? `${MINUS}${body}` : body;
};

/** Escape text for interpolation into an HTML string (e.g. a chart tooltip). */
export const escapeHtml = (text: unknown): string =>
  String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** A date as ``YYYY-MM-DD`` in the device's local time zone (not UTC, which
 * ``toISOString()`` uses: in the evening in Canada that is already tomorrow). */
export function localIsoDate(when: Date = new Date()): string {
  const y = when.getFullYear();
  const m = String(when.getMonth() + 1).padStart(2, "0");
  const d = String(when.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Today as ``YYYY-MM-DD`` in local time. */
export const todayIsoDate = (): string => localIsoDate();

/** A ``YYYY-MM-DD`` string as local midnight (``new Date("YYYY-MM-DD")`` is
 * UTC midnight, the previous day west of Greenwich). */
export function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}
