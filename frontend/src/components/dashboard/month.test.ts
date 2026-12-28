import { describe, expect, it } from "vitest";
import { currentMonth, pastMonth, shiftMonth } from "./month";

const now = new Date(2026, 11, 31, 23, 30);

describe("dashboard months", () => {
  it("reads the month from local time", () => {
    expect(currentMonth(now)).toBe("2026-12");
  });

  it("accepts only a past month from 2000 on", () => {
    expect(pastMonth("2026-11", now)).toBe("2026-11");
    expect(pastMonth("2000-01", now)).toBe("2000-01");
    for (const value of [undefined, "", "2026-12", "2027-01", "1999-12", "2026-13", "2026-00", "2026-1", "soon"]) {
      expect(pastMonth(value, now)).toBeUndefined();
    }
  });

  it("steps over a year end", () => {
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2025-12", 1)).toBe("2026-01");
  });
});
