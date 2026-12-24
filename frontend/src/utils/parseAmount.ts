import { getFormatPrefs, type NumberFormatPrefs } from "./format";

export interface ParseAmountOptions {
  /** Refuse "145,200", which one person means as 145.2 and another as 145200. */
  strict?: boolean;
  prefs?: NumberFormatPrefs;
}

/**
 * A number typed or pasted by a person, as plain decimal text ("1234.50"), or
 * null when it isn't one or can't be read with certainty. Kept as text so every
 * digit reaches the server.
 *
 * Of two different separators the last is the decimal. A lone separator is the
 * decimal unless exactly three digits follow it: then a comma groups thousands
 * and a point is the decimal, or the reverse where the person's number format
 * says so. Spaces and apostrophes only ever group.
 */
export function normalizeAmount(
  raw: string,
  { strict = false, prefs = getFormatPrefs() }: ParseAmountOptions = {}
): string | null {
  const match = /^([-\u2212]?)\s*\$?\s*([-\u2212]?)([\d.,'\u2019\s]+?)\s*\$?$/.exec(raw.trim());
  if (!match || (match[1] && match[2])) return null;
  const sign = match[1] || match[2] ? "-" : "";
  const body = match[3].replace(/[\s\u2019]/g, "'");

  const last = Math.max(body.lastIndexOf("."), body.lastIndexOf(","));
  let whole = body;
  let fraction = "";
  if (last >= 0) {
    const separator = body[last];
    const after = body.slice(last + 1);
    const before = body.slice(0, last);
    const mixed = /[.,']/.test(before.replaceAll(separator, ""));
    const repeated = before.includes(separator);
    // "1,234": three digits after one separator, and a group in front of it.
    const couldGroup = !mixed && !repeated && /^\d{3}$/.test(after) && /^[1-9]\d{0,2}$/.test(before);
    if (couldGroup && strict && separator === ",") return null;
    const groups =
      repeated ||
      (couldGroup && (separator === "," ? prefs.decimalSeparator !== "," : prefs.groupSeparator === "."));
    if (!groups) {
      whole = before;
      fraction = after;
    }
  }
  if (!/^\d*$/.test(fraction)) return null;
  const separators = new Set(whole.replace(/\d/g, ""));
  if (separators.size > 1) return null;
  if (separators.size === 1 && !/^\d{1,3}([.,']\d{3})+$/.test(whole)) return null;
  const digits = whole.replace(/\D/g, "");
  if (!digits && !fraction) return null;
  return `${sign}${digits || "0"}${fraction ? `.${fraction}` : ""}`;
}

/** `normalizeAmount` as a number, for showing or comparing. */
export function parseAmount(raw: string, options?: ParseAmountOptions): number | null {
  const text = normalizeAmount(raw, options);
  return text === null ? null : Number(text);
}
