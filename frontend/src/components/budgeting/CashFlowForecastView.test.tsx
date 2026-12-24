import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import React from "react";
import { CashFlowForecastView } from "./CashFlowForecastView";
import { ThemeProvider } from "../../context/ThemeContext";
import { api } from "../../services/api";
import type { CashFlowForecastResponse } from "../../types";

vi.mock("../common/LazyChart", () => ({
  LazyChart: ({ ariaLabel }: { ariaLabel: string }) => <div data-testid="mock-chart" aria-label={ariaLabel} />,
}));

vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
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

const enterPaycheck = (value: string) =>
  fireEvent.change(screen.getByLabelText("Expected net paycheck"), { target: { value } });

describe("CashFlowForecastView", () => {
  beforeEach(() => {
    vi.mocked(api.getCashFlowForecast).mockReset();
    vi.mocked(api.getCashFlowForecast).mockResolvedValue(forecast);
  });

  it("draws the forecast the API returns", async () => {
    renderView();
    enterPaycheck("3000");
    await waitFor(() => expect(screen.getByTestId("mock-chart")).toBeDefined());
    expect(screen.getByText("Starting cash")).toBeDefined();
    expect(screen.getByText(/Ending cash after 60 days/)).toBeDefined();
    expect(screen.getByText("Cash shortfall ahead")).toBeDefined();
    expect(screen.getAllByText("Mortgage Payment").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Paycheque").length).toBeGreaterThan(0);
  });

  it("asks with the API's own parameter names", async () => {
    renderView();
    enterPaycheck("3000");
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
    enterPaycheck("3000");
    await waitFor(() => expect(screen.getByTestId("mock-chart")).toBeDefined());
    expect(screen.queryByText("Cash shortfall ahead")).toBeNull();
  });

  it("starts with an empty paycheck and waits for it before forecasting", async () => {
    renderView();
    expect((screen.getByLabelText("Expected net paycheck") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("Enter your expected paycheck to see the forecast.")).toBeDefined();
    expect(api.getCashFlowForecast).not.toHaveBeenCalled();
    enterPaycheck("2500");
    await waitFor(() => expect(api.getCashFlowForecast).toHaveBeenCalled());
  });

  it("forecasts straight away when there is no paycheck", async () => {
    renderView();
    fireEvent.change(screen.getByLabelText("Pay schedule"), { target: { value: "NONE" } });
    await waitFor(() => expect(screen.getByTestId("mock-chart")).toBeDefined());
    expect(vi.mocked(api.getCashFlowForecast).mock.calls[0][0]!.pay_amount).toBe(0);
  });

  it("says which currencies were left out", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({ ...forecast, unconverted_currencies: ["USD", "EUR"] } as never);
    renderView();
    enterPaycheck("3000");
    expect(await screen.findByText("Not included: balances in USD and EUR (no exchange rate yet).")).toBeDefined();
  });

  it("names loans it could not include and says when everyday spending is missing", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({
      ...forecast,
      loans_not_included: ["Boat loan"],
      averaged_months: 0,
    });
    renderView();
    enterPaycheck("3000");
    expect(await screen.findByText(/Not included: payments on Boat loan/)).toBeDefined();
    expect(screen.getByText(/Everyday spending is not included yet/)).toBeDefined();
  });

  it("describes the chart with its real figures", async () => {
    renderView();
    enterPaycheck("3000");
    const chart = await screen.findByTestId("mock-chart");
    expect(chart.getAttribute("aria-label")).toBe(
      "Projected balance from Nov 30 to Dec 2, lowest −$50 on Dec 2"
    );
  });

  it("shows a loading state, then an error with a Retry that fetches again", async () => {
    vi.mocked(api.getCashFlowForecast).mockRejectedValueOnce(new Error("down"));
    renderView();
    enterPaycheck("3000");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't build the forecast.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByTestId("mock-chart")).toBeDefined());
    expect(api.getCashFlowForecast).toHaveBeenCalledTimes(2);
  });

  it("says so while the forecast is loading", () => {
    vi.mocked(api.getCashFlowForecast).mockReturnValue(new Promise(() => {}));
    renderView();
    fireEvent.change(screen.getByLabelText("Pay schedule"), { target: { value: "NONE" } });
    expect(screen.getByText("Loading forecast…")).toBeDefined();
  });

  it("explains an empty forecast when there is no cash yet", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({ ...forecast, points: [], events: [] });
    renderView();
    fireEvent.change(screen.getByLabelText("Pay schedule"), { target: { value: "NONE" } });
    expect(await screen.findByText("No cash to forecast yet")).toBeDefined();
  });

  it("titles the page and restores the old title on leaving", () => {
    document.title = "Before";
    const { unmount } = renderView();
    expect(document.title).toBe("Cash flow · Folio");
    expect(screen.getByRole("heading", { level: 1, name: "Cash flow" })).toBeDefined();
    unmount();
    expect(document.title).toBe("Before");
  });
});
