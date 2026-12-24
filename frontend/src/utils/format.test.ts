import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FORMAT_PREFS,
  FORMAT_PRESETS,
  escapeHtml,
  formatMoney,
  priceDecimals,
  moneyParts,
  formatMoneyCompact,
  formatNumber,
  formatPercent,
  formatDate,
  localIsoDate,
  parseIsoDate,
  todayIsoDate,
  getDateLocale,
  getFormatPrefs,
  normalizePrefs,
  setFormatPrefs,
  subscribeFormatPrefs,
  type NumberFormatPrefs,
} from "./format";

const NBSP = " ";
const MINUS = "−";
const enCA = FORMAT_PRESETS["en-CA"].prefs;
const frCA = FORMAT_PRESETS["fr-CA"].prefs;
const accounting = FORMAT_PRESETS.accounting.prefs;
const custom = (p: Partial<NumberFormatPrefs>) => normalizePrefs({ ...enCA, preset: "custom", ...p });

afterEach(() => setFormatPrefs(DEFAULT_FORMAT_PREFS));

describe("formatMoney", () => {
  it("defaults to en-CA with a true minus sign", () => {
    expect(formatMoney(48210.4)).toBe("$48,210.40");
    expect(formatMoney(-1234.56)).toBe(`${MINUS}$1,234.56`);
    expect(formatMoney(12.5, { signed: true })).toBe("+$12.50");
    expect(formatMoney(1234.56, { cents: false })).toBe("$1,235");
  });

  it("formats French Canadian style", () => {
    expect(formatMoney(1234.56, {}, frCA)).toBe(`1${NBSP}234,56${NBSP}$`);
    expect(formatMoney(-1234.56, {}, frCA)).toBe(`${MINUS}1${NBSP}234,56${NBSP}$`);
  });

  it("brackets negatives in accounting style and never marks positives", () => {
    expect(formatMoney(-1234.56, {}, accounting)).toBe("($1,234.56)");
    expect(formatMoney(5, { signed: true }, accounting)).toBe("$5.00");
  });

  it("honours custom separators and symbol spacing", () => {
    expect(formatMoney(1234567.8, {}, custom({ groupSeparator: "'" }))).toBe("$1'234'567.80");
    expect(formatMoney(1234.5, {}, custom({ groupSeparator: "" }))).toBe("$1234.50");
    expect(formatMoney(1234.5, {}, custom({ symbolSpace: true }))).toBe(`$${NBSP}1,234.50`);
    expect(formatMoney(1234.5, {}, custom({ groupSeparator: ".", decimalSeparator: "," }))).toBe("$1.234,50");
  });

  it("treats non-finite and rounds-to-zero values as unsigned zero", () => {
    expect(formatMoney(Number.NaN)).toBe("$0.00");
    expect(formatMoney(-0.001)).toBe("$0.00");
    expect(formatMoney(-0.001, {}, accounting)).toBe("$0.00");
  });

  it("uses the currency's own symbol", () => {
    expect(formatMoney(10, { currency: "USD" })).toBe("US$10.00");
  });
});

describe("normalizePrefs", () => {
  it("keeps group and decimal separators distinct", () => {
    expect(normalizePrefs({ groupSeparator: ".", decimalSeparator: "." }).decimalSeparator).toBe(",");
    expect(normalizePrefs({ groupSeparator: ",", decimalSeparator: "," }).decimalSeparator).toBe(".");
  });

  it("falls back to defaults for junk input", () => {
    const p = normalizePrefs({ groupSeparator: "x" as never, negativeStyle: "weird" as never });
    expect(p.groupSeparator).toBe(",");
    expect(p.negativeStyle).toBe("minus");
  });
});

describe("other formatters", () => {
  it("compacts axis labels with the user's conventions", () => {
    expect(formatMoneyCompact(48210)).toBe("$48k");
    expect(formatMoneyCompact(-2_500_000)).toBe(`${MINUS}$2.5M`);
    expect(formatMoneyCompact(-2_500_000, "CAD", frCA)).toBe(`${MINUS}2,5M${NBSP}$`);
    expect(formatMoneyCompact(-480, "CAD", accounting)).toBe("($480)");
  });

  it("formats percentages", () => {
    expect(formatPercent(4.5)).toBe("4.5%");
    expect(formatPercent(-3, true)).toBe(`${MINUS}3%`);
    expect(formatPercent(4.5, false, frCA)).toBe(`4,5${NBSP}%`);
    expect(formatPercent(null)).toBe("—");
  });

  it("formats plain numbers", () => {
    expect(formatNumber(12345)).toBe("12,345");
    expect(formatNumber(1.23456789, 8, frCA)).toBe("1,23456789");
  });
});

describe("preference store", () => {
  it("notifies subscribers, persists and drives the date locale", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeFormatPrefs(listener);
    setFormatPrefs(frCA);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getFormatPrefs().preset).toBe("fr-CA");
    expect(getDateLocale()).toBe("fr-CA");
    expect(JSON.parse(localStorage.getItem("folio-number-format")!).decimalSeparator).toBe(",");
    expect(formatMoney(1)).toBe(`1,00${NBSP}$`);
    unsubscribe();
  });
});

describe("moneyParts", () => {
  it("splits en-CA into lead, whole, fraction and trail", () => {
    expect(moneyParts(-48210.4, {}, enCA)).toMatchObject({
      lead: `${MINUS}$`,
      whole: "48,210",
      fraction: ".40",
      trail: "",
      negative: true,
      positive: false,
      bracketed: false,
    });
  });

  it("puts the fr-CA symbol in the trail, after the cents", () => {
    expect(moneyParts(1234.56, {}, frCA)).toMatchObject({
      lead: "",
      whole: `1${NBSP}234`,
      fraction: ",56",
      trail: `${NBSP}$`,
    });
  });

  it("brackets accounting negatives and flags the style for alignment", () => {
    expect(moneyParts(-5, {}, accounting)).toMatchObject({ lead: "($", trail: ")", bracketed: true, negative: true });
    expect(moneyParts(5, {}, accounting)).toMatchObject({ lead: "$", trail: "", bracketed: true, negative: false });
  });

  it("hides cents entirely, rounding the whole dollars", () => {
    expect(moneyParts(1234.56, { cents: false }, enCA)).toMatchObject({ whole: "1,235", fraction: "" });
    expect(moneyParts(1234.56, { cents: false }, frCA)).toMatchObject({ whole: `1${NBSP}235`, fraction: "" });
  });

  it("marks only signed positives with a plus", () => {
    expect(moneyParts(12.5, { signed: true }, enCA).lead).toBe("+$");
    expect(moneyParts(12.5, {}, enCA).lead).toBe("$");
    expect(moneyParts(0, { signed: true }, enCA).lead).toBe("$");
  });

  it("never signs an amount that rounds to zero", () => {
    expect(moneyParts(-0.004, {}, enCA)).toMatchObject({ lead: "$", negative: false, positive: false });
    expect(moneyParts(-0.4, { cents: false }, enCA)).toMatchObject({ lead: "$", whole: "0", negative: false });
  });

  it("joins back into exactly what formatMoney prints", () => {
    for (const prefs of [enCA, frCA, accounting]) {
      for (const v of [0, 0.5, -0.5, 1234.567, -98765.4321, 1e7]) {
        for (const cents of [true, false]) {
          const p = moneyParts(v, { cents, signed: true }, prefs);
          expect(`${p.lead}${p.whole}${p.fraction}${p.trail}`).toBe(formatMoney(v, { cents, signed: true }, prefs));
        }
      }
    }
  });
});

describe("escapeHtml", () => {
  it("escapes markup characters so text cannot inject HTML", () => {
    expect(escapeHtml(`<img src=x onerror="a('b')">&`)).toBe(
      "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;",
    );
  });

  it("leaves plain text alone and tolerates missing values", () => {
    expect(escapeHtml("Rent – March")).toBe("Rent – March");
    expect(escapeHtml(undefined)).toBe("");
    expect(escapeHtml(42)).toBe("42");
  });
});

describe("local calendar dates", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("formats a Date by its local fields, not UTC", () => {
    // 23:30 local on 31 Jan; UTC would already be February west of Greenwich.
    expect(localIsoDate(new Date(2026, 0, 31, 23, 30))).toBe("2026-01-31");
    expect(localIsoDate(new Date(2026, 8, 5, 0, 5))).toBe("2026-09-05");
  });

  it("todayIsoDate follows the (mocked) local clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 31, 23, 30));
    expect(todayIsoDate()).toBe("2026-07-31");
  });

  it("parses YYYY-MM-DD as local midnight", () => {
    const d = parseIsoDate("2026-03-01");
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2026, 2, 1, 0]);
    expect(localIsoDate(parseIsoDate("2026-12-31"))).toBe("2026-12-31");
  });

  it("ignores a time part when parsing", () => {
    expect(localIsoDate(parseIsoDate("2026-03-01T22:00:00"))).toBe("2026-03-01");
  });
});

describe("formatPercent options", () => {
  it("takes fixed digits and a sign", () => {
    expect(formatPercent(4.789, { digits: 2 }, enCA)).toBe("4.79%");
    expect(formatPercent(5, { digits: 2, signed: true }, enCA)).toBe("+5.00%");
    expect(formatPercent(4.5, { digits: 2 }, frCA)).toBe(`4,50${NBSP}%`);
    expect(formatPercent(3, true, enCA)).toBe("+3%");
  });
});

describe("formatDate", () => {
  it("formats a calendar day in the person's language without shifting it", () => {
    setFormatPrefs(enCA);
    expect(formatDate("2026-01-01")).toBe("Jan 1, 2026");
    expect(formatDate("2026-01-01T00:00:00", "monthYear")).toBe("Jan 2026");
    setFormatPrefs(frCA);
    expect(formatDate("2026-01-01", "long")).toBe("1 janvier 2026");
  });

  it("is empty for a missing or invalid date", () => {
    expect(formatDate(null)).toBe("");
    expect(formatDate("not a date")).toBe("");
  });
});

describe("priceDecimals", () => {
  it.each([
    [142.5, "$142.50"],
    [14.0237, "$14.02"],
    [0.045, "$0.045"],
    [0.5, "$0.50"],
    [0.00001234, "$0.0000123"],
    [0, "$0.00"],
  ])("shows %s as %s", (price, shown) => {
    expect(formatMoney(price, { decimals: priceDecimals(price) })).toBe(shown);
  });
});
