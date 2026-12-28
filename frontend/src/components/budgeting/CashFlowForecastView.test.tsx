import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor, fireEvent } from "@testing-library/react";
import React from "react";
import { CashFlowForecastView, PAY_AMOUNT_DELAY_MS } from "./CashFlowForecastView";
import { ThemeProvider } from "../../context/ThemeContext";
import { api } from "../../services/api";
import { getForecastPrefs, setForecastPrefs } from "../../utils/forecastPrefs";
import { localIsoDate } from "../../utils/format";
import { clearPersonalPrefs } from "../../utils/personalPrefs";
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

const payField = () => screen.getByLabelText("Expected net paycheque") as HTMLInputElement;
const dateField = () => screen.getByLabelText("Next paycheque date") as HTMLInputElement;
const enterPay = (value: string) => fireEvent.change(payField(), { target: { value } });
const calls = () => vi.mocked(api.getCashFlowForecast).mock.calls.map(([params]) => params!);
const lastCall = () => calls().at(-1)!;

const inDays = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return localIsoDate(d);
};

const estimate: CashFlowForecastResponse = {
  ...forecast,
  averaged_months: 3,
  pay_amount: 2310,
  pay_is_estimate: true,
  next_pay_date: "2027-01-08",
};

describe("CashFlowForecastView", () => {
  beforeEach(() => {
    vi.mocked(api.getCashFlowForecast).mockReset();
    vi.mocked(api.getCashFlowForecast).mockResolvedValue(forecast);
    setForecastPrefs({});
    window.history.replaceState(null, "", "/?view=budgeting");
  });
  afterEach(() => vi.useRealTimers());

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
    setForecastPrefs({ pay_amount: 3000 });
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

  it("asks straight away with no amount and shows the estimate as an estimate", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue(estimate);
    renderView();
    expect(calls()).toEqual([{ days: 60, pay_cycle: "BI_WEEKLY", pay_amount: undefined, next_pay_date: undefined }]);
    const hint = await screen.findByText(
      "Estimated from your last 3 months: $2,310.00. Enter your own to replace it."
    );
    expect(payField().value).toBe("");
    expect(payField().getAttribute("aria-describedby")).toBe(hint.id);
    expect(dateField().value).toBe("2027-01-08");
    expect(screen.queryByRole("button", { name: "Use the estimate" })).toBeNull();
    expect(getForecastPrefs()).toEqual({});
  });

  it("says one month in the singular", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({ ...estimate, averaged_months: 1 });
    renderView();
    expect(await screen.findByText(/Estimated from your last month: \$2,310\.00\./)).toBeDefined();
  });

  it("asks once after typing pauses, and goes back to the estimate", async () => {
    vi.useFakeTimers();
    vi.mocked(api.getCashFlowForecast).mockResolvedValue(estimate);
    renderView();
    await act(async () => {});
    for (const typed of ["2", "24", "240", "2400"]) {
      enterPay(typed);
      await act(async () => vi.advanceTimersByTime(PAY_AMOUNT_DELAY_MS - 1));
    }
    expect(calls()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTime(1));
    expect(calls()).toHaveLength(2);
    expect(lastCall().pay_amount).toBe(2400);
    expect(getForecastPrefs()).toEqual({ pay_amount: 2400 });
    expect(screen.queryByText(/Estimated from your last/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Use the estimate" }));
    await act(async () => {});
    expect(calls()).toHaveLength(3);
    expect(lastCall().pay_amount).toBeUndefined();
    expect(getForecastPrefs()).toEqual({});
    expect(payField().value).toBe("");
    expect(document.activeElement).toBe(payField());
  });

  it("does not remember a zero amount", () => {
    renderView();
    enterPay("0");
    expect(payField().value).toBe("0");
    expect(getForecastPrefs()).toEqual({});
  });

  it("sends no pay when there is no paycheque", async () => {
    setForecastPrefs({ pay_amount: 2400, next_pay_date: inDays(3) });
    renderView();
    fireEvent.change(screen.getByLabelText("Pay schedule"), { target: { value: "NONE" } });
    await waitFor(() => expect(lastCall().pay_cycle).toBe("NONE"));
    expect(lastCall().pay_amount).toBeUndefined();
    expect(lastCall().next_pay_date).toBeUndefined();
    expect(payField().disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Use the estimate" })).toBeNull();
    expect(screen.getByRole("option", { name: "Monthly" })).toBeDefined();
  });

  it("starts from what was chosen before and remembers new choices", async () => {
    const payday = inDays(5);
    setForecastPrefs({ days: 90, pay_cycle: "SEMI_MONTHLY", pay_amount: 2000, next_pay_date: payday });
    renderView();
    expect(lastCall()).toEqual({ days: 90, pay_cycle: "SEMI_MONTHLY", pay_amount: 2000, next_pay_date: payday });
    expect(payField().value).toBe("2000");
    expect(dateField().value).toBe(payday);
    fireEvent.click(screen.getByRole("button", { name: "30 days" }));
    fireEvent.change(dateField(), { target: { value: inDays(9) } });
    fireEvent.blur(dateField());
    expect(getForecastPrefs()).toEqual({ days: 30, pay_cycle: "SEMI_MONTHLY", pay_amount: 2000, next_pay_date: inDays(9) });
    await waitFor(() => expect(lastCall().next_pay_date).toBe(inDays(9)));
  });

  it("shows the coming payday for a saved one that has passed, without replacing it", async () => {
    setForecastPrefs({ next_pay_date: "2020-01-03" });
    vi.mocked(api.getCashFlowForecast).mockResolvedValue(estimate);
    renderView();
    await waitFor(() => expect(dateField().value).toBe("2027-01-08"));
    expect(lastCall().next_pay_date).toBe("2020-01-03");
    expect(getForecastPrefs().next_pay_date).toBe("2020-01-03");
  });

  it("forgets the choices at sign-out", () => {
    setForecastPrefs({ pay_amount: 2400 });
    clearPersonalPrefs();
    renderView();
    expect(payField().value).toBe("");
    expect(lastCall().pay_amount).toBeUndefined();
  });

  it("still forecasts when there is no complete month to estimate pay from", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({ ...estimate, averaged_months: 0, pay_amount: 0 });
    renderView();
    expect(await screen.findByText(/Pay can't be estimated until there is a complete month/)).toBeDefined();
    expect(screen.getByTestId("mock-chart")).toBeDefined();
  });

  it("labels bill and card events and says how cards and spending are counted", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({
      ...forecast,
      daily_spending: 62.1,
      cards_without_due_day: ["Visa Infinite"],
      events: [
        { date: "2026-12-01", description: "Hydro", amount: 80, event_type: "BILL" },
        { date: "2026-12-02", description: "Visa Infinite balance", amount: 900, event_type: "CARD" },
      ],
    });
    renderView();
    expect((await screen.findAllByText("Bill")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Card payment").length).toBeGreaterThan(0);
    expect(screen.getByText("Paydays, bills, loan and card payments")).toBeDefined();
    expect(screen.getByText(/whole balance is assumed to be paid on its due date/)).toBeDefined();
    expect(
      screen.getByText(
        "Everyday spending is estimated at $62.10 a day. Bills and loans listed below are not part of it."
      )
    ).toBeDefined();
    expect(screen.getByText(/Paid at month end here: Visa Infinite\./).textContent).toContain("place it correctly");
    fireEvent.click(screen.getByRole("button", { name: "Open Accounts" }));
    expect(window.location.search).toBe("?view=accounts");
  });

  it("says which currencies were left out", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({ ...forecast, unconverted_currencies: ["USD", "EUR"] } as never);
    renderView();
    expect(await screen.findByText("Not included: balances in USD and EUR (no exchange rate yet).")).toBeDefined();
  });

  it("names loans it could not include and says when everyday spending is missing", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({
      ...forecast,
      loans_not_included: ["Boat loan"],
      averaged_months: 0,
    });
    renderView();
    expect(await screen.findByText(/Not included: payments on Boat loan/)).toBeDefined();
    expect(screen.getByText(/Everyday spending is not included yet/)).toBeDefined();
  });

  it("describes the chart with its real figures", async () => {
    renderView();
    const chart = await screen.findByTestId("mock-chart");
    expect(chart.getAttribute("aria-label")).toBe(
      "Projected balance from Nov 30 to Dec 2, lowest −$50 on Dec 2"
    );
  });

  it("shows a loading state, then an error with a Retry that fetches again", async () => {
    vi.mocked(api.getCashFlowForecast).mockRejectedValueOnce(new Error("down"));
    renderView();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't build the forecast.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.getByTestId("mock-chart")).toBeDefined());
    expect(api.getCashFlowForecast).toHaveBeenCalledTimes(2);
  });

  it("says so while the forecast is loading", () => {
    vi.mocked(api.getCashFlowForecast).mockReturnValue(new Promise(() => {}));
    renderView();
    expect(screen.getByText("Loading forecast…")).toBeDefined();
  });

  it("explains an empty forecast when there is no cash yet", async () => {
    vi.mocked(api.getCashFlowForecast).mockResolvedValue({ ...forecast, points: [], events: [] });
    renderView();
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
