import { describe, it, expect } from "vitest";
import { budgetLineState, monthProgress } from "./budgetLine";

/** Halfway through the month unless the test says otherwise. */
const state = (planned: number, actual: number, elapsed = 0.5) => budgetLineState({ planned, actual }, elapsed);

describe("budgetLineState", () => {
  it("says there is no target, rather than over, for spending against $0", () => {
    expect(state(0, 64)).toEqual({ status: "NO_TARGET", isOver: false, percentUsed: 100, usedLabel: "No target" });
  });

  it("is unspent when nothing was spent, with or without a target", () => {
    expect(state(0, 0).status).toBe("UNSPENT");
    expect(state(200, 0).status).toBe("UNSPENT");
  });

  it("is near the limit from 80% only while spending runs ahead of the month", () => {
    expect(state(100, 80).status).toBe("WARNING");
    expect(state(100, 79).status).toBe("ON_TRACK");
    expect(state(100, 85, 0.9).status).toBe("ON_TRACK");
    expect(state(100, 90, 0.9).status).toBe("ON_TRACK");
    expect(state(100, 99.99, 1).status).toBe("ON_TRACK");
    expect(state(100, 80, 0).status).toBe("WARNING");
  });

  it("is on target when spending matches to the cent, whenever it is", () => {
    expect(state(100, 100, 0)).toMatchObject({ status: "ON_TARGET", isOver: false, usedLabel: "100%" });
    expect(state(0.3, 0.1 + 0.2, 1).status).toBe("ON_TARGET");
  });

  it("is over once spending passes the target, even by a cent", () => {
    expect(state(120, 125.5, 1)).toMatchObject({ status: "OVER", isOver: true, usedLabel: "105%" });
    expect(state(100, 100.01).status).toBe("OVER");
  });

  it("is on track below 80%", () => {
    expect(state(600, 450)).toMatchObject({ status: "ON_TRACK", usedLabel: "75%" });
  });
});

describe("budgetLineState with rollover", () => {
  const rolled = (planned: number, available: number, actual: number) =>
    budgetLineState({ planned, available, actual }, 0.5);

  it("is not over while money rolled over covers the spending", () => {
    expect(rolled(100, 300, 150)).toMatchObject({ status: "ON_TRACK", isOver: false, usedLabel: "50%" });
    expect(rolled(100, 300, 300.01).status).toBe("OVER");
  });

  it("counts a rolled-over balance as a limit even without a target", () => {
    expect(rolled(0, 90, 45)).toMatchObject({ status: "ON_TRACK", usedLabel: "50%" });
  });

  it("is over sooner when earlier overspending reduced what is available", () => {
    expect(rolled(100, 40, 60).status).toBe("OVER");
    expect(rolled(100, -50, 10)).toMatchObject({ status: "OVER", percentUsed: 100, usedLabel: "None left" });
  });
});

describe("monthProgress", () => {
  const today = new Date(2026, 11, 15);

  it("counts a past month as complete and a future one as not started", () => {
    expect(monthProgress(2026, 11, today)).toEqual({ phase: "past", day: 30, daysInMonth: 30, share: 1 });
    expect(monthProgress(2027, 1, today)).toEqual({ phase: "future", day: 0, daysInMonth: 31, share: 0 });
    expect(monthProgress(2025, 12, today).phase).toBe("past");
  });

  it("measures the current month up to today", () => {
    expect(monthProgress(2026, 12, today)).toEqual({ phase: "current", day: 15, daysInMonth: 31, share: 15 / 31 });
  });
});
