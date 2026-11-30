import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { CashFlowForecastView } from "./CashFlowForecastView";
import { ThemeProvider } from "../../context/ThemeContext";
import { api } from "../../services/api";
import type { CashFlowForecastResponse } from "../../types";

vi.mock("../common/LazyChart", () => ({
  LazyChart: () => <div data-testid="mock-chart" />,
}));

vi.mock("../../services/api", () => ({
  api: { getCashFlowForecast: vi.fn() },
}));

const forecast: CashFlowForecastResponse = {
  start_date: "2026-11-30",
  end_date: "2026-12-02",
  days: 2,
  starting_balance: 1000,
  lowest_projected_balance: -50,
  lowest_balance_date: "2026-12-02",
  is_overdraft_risk: true,
  points: [
    { date: "2026-11-30", projected_balance: 1000, daily_net: 0, notes: [] },
    { date: "2026-12-01", projected_balance: 400, daily_net: -600, notes: ["Mortgage Payment: -$600.00"] },
    { date: "2026-12-02", projected_balance: -50, daily_net: -450, notes: [] },
  ],
  events: [
    { date: "2026-12-01", description: "Mortgage Payment", amount: 600, event_type: "MORTGAGE", account_name: "Mortgage" },
    { date: "2026-12-02", description: "Paycheque", amount: 2500, event_type: "INCOME", account_name: null },
  ],
};

const renderView = () =>
  render(
    <ThemeProvider>
      <CashFlowForecastView />
    </ThemeProvider>
  );

describe("CashFlowForecastView", () => {
  beforeEach(() => {
    vi.mocked(api.getCashFlowForecast).mockReset();
    vi.mocked(api.getCashFlowForecast).mockResolvedValue(forecast);
  });

  it("draws the forecast the API returns", async () => {
    renderView();
    await waitFor(() => expect(screen.getByTestId("mock-chart")).toBeDefined());
    expect(screen.getByText("Starting cash")).toBeDefined();
    expect(screen.getByText(/Ending cash after 60 days/)).toBeDefined();
    expect(screen.getByText("Cash shortfall ahead")).toBeDefined();
    expect(screen.getAllByText("Mortgage Payment").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Paycheque").length).toBeGreaterThan(0);
  });

  it("asks with the API's own parameter names", async () => {
    renderView();
    await waitFor(() => expect(api.getCashFlowForecast).toHaveBeenCalled());
    const params = vi.mocked(api.getCashFlowForecast).mock.calls[0][0]!;
    expect(params.pay_cycle).toBe("BI_WEEKLY");
    expect(params.pay_amount).toBe(3000);
    expect(params.days).toBe(60);
  });

  it("shows no shortfall warning when the balance stays positive", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({
      ...forecast,
      lowest_projected_balance: 400,
      is_overdraft_risk: false,
    });
    renderView();
    await waitFor(() => expect(screen.getByTestId("mock-chart")).toBeDefined());
    expect(screen.queryByText("Cash shortfall ahead")).toBeNull();
  });
});
