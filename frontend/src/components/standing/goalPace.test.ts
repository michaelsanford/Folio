import { describe, expect, it } from "vitest";
import type { Goal } from "../../types";
import { goalPace, monthsUntil } from "./goalPace";

const goal = (over: Partial<Goal>): Goal => ({
  id: "g",
  name: "Trip",
  type: "SAVINGS",
  target_amount: 6000,
  current_amount: 0,
  effective_current_amount: 0,
  progress_percentage: 0,
  created_at: "",
  updated_at: "",
  ...over,
});

describe("goalPace", () => {
  it("counts a started month as one", () => {
    expect(monthsUntil("2030-06-15", "2030-06-15")).toBe(1);
    expect(monthsUntil("2030-06-20", "2030-06-15")).toBe(1);
    expect(monthsUntil("2031-06-15", "2030-06-15")).toBe(12);
    expect(monthsUntil("2031-06-16", "2030-06-15")).toBe(13);
    expect(monthsUntil("2030-06-14", "2030-06-15")).toBe(0);
  });

  it("splits what is left over the months left", () => {
    expect(goalPace(goal({ target_date: "2031-06-15", effective_current_amount: 1200 }), "2030-06-15")).toEqual({
      state: "on-the-way",
      perMonth: 400,
    });
  });

  it("has no amount without a date, past it, once reached or with a balance it can't convert", () => {
    expect(goalPace(goal({}), "2030-06-15").state).toBe("no-date");
    expect(goalPace(goal({ target_date: "2029-01-01" }), "2030-06-15").state).toBe("date-passed");
    expect(goalPace(goal({ effective_current_amount: 6000 }), "2030-06-15").state).toBe("reached");
    expect(goalPace(goal({ unconverted_currency: "USD" }), "2030-06-15").state).toBe("unknown");
  });
});
