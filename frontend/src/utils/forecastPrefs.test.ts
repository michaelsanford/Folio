import { afterEach, describe, expect, it, vi } from "vitest";
import { getForecastPrefs, setForecastPrefs, updateForecastPrefs } from "./forecastPrefs";
import { clearPersonalPrefs } from "./personalPrefs";

afterEach(() => setForecastPrefs({}));

describe("forecastPrefs", () => {
  it("keeps only what was chosen, and forgets a cleared field", () => {
    updateForecastPrefs({ days: 90 });
    updateForecastPrefs({ pay_amount: 2400 });
    expect(JSON.parse(localStorage.getItem("folio.forecast")!)).toEqual({ days: 90, pay_amount: 2400 });
    updateForecastPrefs({ pay_amount: undefined });
    expect(getForecastPrefs()).toEqual({ days: 90 });
  });

  it("drops invalid values", () => {
    setForecastPrefs({ days: 45, pay_cycle: "WEEKLY", pay_amount: -5, next_pay_date: "2026-02-30", extra: 1 });
    expect(getForecastPrefs()).toEqual({});
    setForecastPrefs({ pay_amount: "2000", next_pay_date: "0002-05-01", pay_cycle: "NONE" });
    expect(getForecastPrefs()).toEqual({ pay_cycle: "NONE" });
    setForecastPrefs("nonsense");
    expect(getForecastPrefs()).toEqual({});
  });

  it("ignores a broken stored copy", async () => {
    localStorage.setItem("folio.forecast", "{not json");
    vi.resetModules();
    const fresh = await import("./forecastPrefs");
    expect(fresh.getForecastPrefs()).toEqual({});
    localStorage.removeItem("folio.forecast");
  });

  it("is forgotten at sign-out", () => {
    setForecastPrefs({ pay_amount: 2400, next_pay_date: "2026-12-04" });
    clearPersonalPrefs();
    expect(getForecastPrefs()).toEqual({});
    expect(localStorage.getItem("folio.forecast")).toBeNull();
  });
});
