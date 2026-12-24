import { describe, expect, it } from "vitest";
import { normalizeAmount, parseAmount } from "./parseAmount";
import { FORMAT_PRESETS } from "./format";

const french = { prefs: FORMAT_PRESETS["fr-CA"].prefs };

describe("parseAmount", () => {
  it.each([
    ["33.85", 33.85],
    ["33,85", 33.85],
    ["33,8", 33.8],
    ["$1,234.50", 1234.5],
    ["1 234,50 $", 1234.5],
    ["1\u00a0234,50\u00a0$", 1234.5],
    ["1.234,50", 1234.5],
    ["1'234.50", 1234.5],
    ["1,234,567", 1234567],
    ["1,234,567.89", 1234567.89],
    ["1,234", 1234],
    ["0,125", 0.125],
    ["10.125", 10.125],
    ["12.3456", 12.3456],
    ["12,3456", 12.3456],
    ["-5.00", -5],
    ["\u22125,00 $", -5],
    ["-$5", -5],
    [".5", 0.5],
    ["100", 100],
    ["12345.67", 12345.67],
  ])("reads %s", (raw, value) => {
    expect(parseAmount(raw)).toBe(value);
  });

  it.each(["", " ", "abc", "12 34", "1,23,456", "1,2,3", "1.2.3", "1,234.56.78", "--5", "1e5", "$", ".", "145.20,2026"])(
    "refuses %j",
    (raw) => {
      expect(parseAmount(raw)).toBeNull();
    }
  );

  it("reads three digits after a comma the way the person's number format does", () => {
    expect(parseAmount("10,125", french)).toBe(10.125);
    expect(parseAmount("10,125")).toBe(10125);
  });

  it("refuses three digits after a comma when asked to be strict", () => {
    expect(parseAmount("145,200", { strict: true })).toBeNull();
    expect(parseAmount("145,20", { strict: true })).toBe(145.2);
    expect(parseAmount("1,145.20", { strict: true })).toBe(1145.2);
    expect(parseAmount("0,125", { strict: true })).toBe(0.125);
  });

  it("keeps every digit", () => {
    expect(normalizeAmount("0,123456789012345678")).toBe("0.123456789012345678");
  });
});
