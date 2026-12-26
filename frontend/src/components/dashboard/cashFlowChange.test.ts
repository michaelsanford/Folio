import { afterEach, describe, expect, it } from "vitest";
import { FORMAT_PRESETS, setFormatPrefs } from "../../utils/format";
import { changeBetween, periodLabel } from "./cashFlowChange";

describe("changeBetween", () => {
  it.each([
    [1_100, 1_000, { direction: "up", amount: 100, percentage: 10 }],
    [900, 1_000, { direction: "down", amount: 100, percentage: 10 }],
    [1_000.4, 1_000, { direction: "none", amount: 0, percentage: null }],
    [500, 0, { direction: "up", amount: 500, percentage: null }],
    [500, -200, { direction: "up", amount: 700, percentage: null }],
    [-900, -200, { direction: "down", amount: 700, percentage: null }],
    // Too small a share to be worth showing as "0%".
    [1_000_001, 1_000_000, { direction: "up", amount: 1, percentage: null }],
  ])("%d after %d", (current, previous, expected) => {
    expect(changeBetween(current, previous)).toEqual(expected);
  });
});

describe("periodLabel", () => {
  afterEach(() => setFormatPrefs(FORMAT_PRESETS["en-CA"].prefs));

  it("names the days, or the month when it is whole", () => {
    expect(periodLabel({ start: "2026-11-01", end: "2026-11-25" })).toBe("Nov 1–25");
    expect(periodLabel({ start: "2026-11-01", end: "2026-11-01" })).toBe("Nov 1");
    expect(periodLabel({ start: "2026-11-01", end: "2026-11-30" })).toBe("November");
    expect(periodLabel({ start: "2028-02-01", end: "2028-02-28" })).toBe("Feb 1–28");
  });

  it("follows the person's language", () => {
    setFormatPrefs(FORMAT_PRESETS["fr-CA"].prefs);
    expect(periodLabel({ start: "2026-11-01", end: "2026-11-25" })).toBe("1–25 nov.");
    expect(periodLabel({ start: "2026-11-01", end: "2026-11-30" })).toBe("novembre");
  });
});
