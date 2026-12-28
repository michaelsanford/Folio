import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { InvestmentsView } from "./InvestmentsView";
import { undoSummary } from "./ActivityList";
import { ThemeProvider } from "../../context/ThemeContext";
import { ApiError, api } from "../../services/api";
import type { Account, HoldingValuation, InvestmentActivity, PerformanceResponse } from "../../types";
import { todayIsoDate } from "../../utils/format";

vi.mock("../common/LazyChart", () => ({
  LazyChart: () => <div data-testid="mock-chart" />,
}));

const account: Account = {
  id: "acc-tfsa",
  name: "TFSA",
  type: "TFSA",
  currency: "CAD",
  current_balance: 0,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const holding = (symbol: string, quantity: string, value: number, asset_class = "ETF"): HoldingValuation => ({
  holding_id: symbol,
  security_id: symbol,
  symbol,
  asset_class,
  quantity,
  cost_basis: value,
  market_value: value,
  unrealized_gain: 0,
  unrealized_gain_pct: 0,
  is_priced: true,
});

const report = (holdings: HoldingValuation[]): PerformanceResponse => ({
  account_id: "acc-tfsa",
  as_of: "2026-11-26",
  market_value: 0,
  cost_basis: 0,
  unrealized_gain: 0,
  contributions: 0,
  withdrawals: 0,
  net_invested: 0,
  market_growth: 0,
  holdings,
  returns: {},
  unpriced_holdings: [],
  has_cash_position: holdings.some((h) => h.asset_class === "CASH"),
});

const withCash = report([holding("XEQT", "80", 2400), holding("$CAD", "500", 500, "CASH")]);

const activity = (overrides: Partial<InvestmentActivity> = {}): InvestmentActivity => ({
  id: "a1",
  account_id: "acc-tfsa",
  type: "SELL",
  trade_date: "2026-03-02",
  symbol: "XEQT",
  quantity: "50.00000000",
  amount: 610,
  fee: 10,
  notes: null,
  affects_cash: true,
  reduces_holding: true,
  adds_holding: false,
  ...overrides,
});

const renderView = (shown = account) =>
  render(
    <ThemeProvider defaultTheme="folio-emerald" defaultMode="dark">
      <InvestmentsView accounts={[shown]} onDataModified={vi.fn()} />
    </ThemeProvider>
  );

const openRecord = async () => {
  await screen.findByRole("heading", { name: "Activity" });
  fireEvent.click(screen.getByRole("button", { name: "Record activity" }));
  return screen.getByRole("dialog");
};

const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.submit(screen.getByLabelText("Note (optional)").closest("form")!);
const cashBox = () => screen.getByRole("checkbox") as HTMLInputElement;

beforeEach(() => {
  vi.restoreAllMocks();
  sessionStorage.setItem("folio.quotes.autoRefreshed", "1");
  vi.spyOn(api, "getPerformance").mockResolvedValue(withCash);
  vi.spyOn(api, "getInvestmentActivities").mockResolvedValue([]);
  vi.spyOn(api, "getFxRate").mockResolvedValue({ pair: "USDCAD", rate: null });
  vi.spyOn(api, "lookupSymbol").mockResolvedValue({ query: "X", found: false });
  vi.spyOn(api, "createInvestmentActivity").mockResolvedValue(activity());
  vi.spyOn(api, "updateInvestmentActivity").mockResolvedValue(activity());
  vi.spyOn(api, "deleteInvestmentActivity").mockResolvedValue(undefined);
  vi.spyOn(api, "createHolding").mockResolvedValue({} as HoldingValuation);
});

describe("Record activity", () => {
  it("records a sale from a holding, with the proceeds going to cash", async () => {
    renderView();
    fireEvent.click((await screen.findAllByRole("button", { name: "Record sale of XEQT" }))[0]);
    expect((screen.getByLabelText("Position") as HTMLSelectElement).value).toBe("XEQT");
    expect(screen.getByText("of 80 held")).toBeDefined();
    expect(cashBox().checked).toBe(true);

    type("Units sold", "12,5");
    type(/Total received/, "400,50");
    type("Commission", "9,99");
    save();

    await waitFor(() => expect(api.createInvestmentActivity).toHaveBeenCalled());
    expect(api.createInvestmentActivity).toHaveBeenCalledWith({
      account_id: "acc-tfsa",
      type: "SELL",
      trade_date: todayIsoDate(),
      symbol: "XEQT",
      quantity: "12.5",
      amount: "400.50",
      fee: "9.99",
      affects_cash: true,
    });
    expect(await screen.findByText("Recorded the sale.")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("warns that a sale kept out of cash lowers the value", async () => {
    renderView();
    await openRecord();
    type("Type", "SELL");
    expect(screen.queryByText(/value will drop/)).toBeNull();
    fireEvent.click(cashBox());
    expect(screen.getByText("The account’s value will drop by the proceeds.")).toBeDefined();
  });

  it("sends money out as a negative amount and says what cash there is", async () => {
    renderView();
    await openRecord();
    type("Type", "WITHDRAWAL");
    expect(screen.getByText("Take it from cash in this account ($500.00 available)")).toBeDefined();
    expect(cashBox().checked).toBe(true);
    type("Amount (CAD)", "-5");
    save();
    expect((await screen.findByRole("alert")).textContent).toContain("positive number");
    type("Amount (CAD)", "125");
    save();
    await waitFor(() =>
      expect(api.createInvestmentActivity).toHaveBeenCalledWith(
        expect.objectContaining({ type: "WITHDRAWAL", amount: "-125", affects_cash: true })
      )
    );
  });

  it("doesn't offer cash when the balance has no holdings behind it", async () => {
    vi.mocked(api.getPerformance).mockResolvedValue(report([]));
    renderView({ ...account, current_balance: 5000 });
    await openRecord();
    expect(screen.queryByRole("checkbox")).toBeNull();
    type("Amount (CAD)", "50");
    save();
    await waitFor(() =>
      expect(api.createInvestmentActivity).toHaveBeenCalledWith(expect.objectContaining({ amount: "50", affects_cash: false }))
    );
  });

  it("leaves cash alone by default when the account keeps none, and shows why a save was refused", async () => {
    vi.mocked(api.getPerformance).mockResolvedValue(report([]));
    vi.mocked(api.createInvestmentActivity).mockRejectedValue(new ApiError("Choose today or an earlier date.", 422));
    renderView();
    await openRecord();
    expect(cashBox().checked).toBe(false);
    type("Amount (CAD)", "50");
    save();
    expect((await screen.findByRole("alert")).textContent).toContain("Choose today or an earlier date.");
    expect(screen.getByRole("dialog")).toBeDefined();
  });
});

describe("Activity list", () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    activity({ id: `a${i}`, type: "DIVIDEND", quantity: null, amount: i + 1, fee: 0, reduces_holding: false })
  );
  const table = () => screen.getByRole("table", { name: "Investment activity, newest first" });

  it("shows ten, then all of them", async () => {
    vi.mocked(api.getInvestmentActivities).mockResolvedValue(many);
    renderView();
    await screen.findByRole("heading", { name: "Activity" });
    await waitFor(() => expect(within(table()).getAllByRole("row")).toHaveLength(11));
    fireEvent.click(screen.getByRole("button", { name: "Show all 12" }));
    expect(within(table()).getAllByRole("row")).toHaveLength(13);
  });

  it("says so when nothing is recorded", async () => {
    renderView();
    expect(await screen.findByText("Nothing recorded yet.")).toBeDefined();
  });

  it("edits a sale, keeping untouched figures as stored", async () => {
    vi.mocked(api.getInvestmentActivities).mockResolvedValue([activity()]);
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit the sale/ }));
    expect(screen.getByText("of 130 held")).toBeDefined();
    type("Note (optional)", "trimmed");
    save();
    await waitFor(() =>
      expect(api.updateInvestmentActivity).toHaveBeenCalledWith("a1", {
        trade_date: "2026-03-02",
        quantity: "50",
        amount: "610",
        fee: "10",
        notes: "trimmed",
        affects_cash: true,
      })
    );
  });

  it("says what deleting will undo, and moves focus once the row is gone", async () => {
    vi.mocked(api.getInvestmentActivities).mockResolvedValueOnce([activity()]).mockResolvedValue([]);
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /^Delete the sale/ }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Puts 50 units of XEQT back and takes $600.00 out of cash.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(api.deleteInvestmentActivity).toHaveBeenCalledWith("a1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Nothing recorded yet.")).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Activity" })));
  });

  it("keeps the question open with the server's reason when refused", async () => {
    vi.mocked(api.getInvestmentActivities).mockResolvedValue([activity()]);
    vi.mocked(api.deleteInvestmentActivity).mockRejectedValue(new ApiError("Its money has since been used.", 422));
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /^Delete the sale/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Its money has since been used.");
  });

  it("words each kind of undo", () => {
    const bought = activity({ type: "BUY", amount: -600, fee: 5, quantity: "10", reduces_holding: false, adds_holding: true });
    expect(undoSummary(bought, "CAD")).toBe("Removes 10 units of XEQT and puts $605.00 back in cash.");
    expect(undoSummary(activity({ affects_cash: false, reduces_holding: false }), "CAD")).toBe(
      "Removes this record. Your holdings and cash stay as they are."
    );
  });
});

describe("Pay with cash when adding a holding", () => {
  const fill = async () => {
    fireEvent.click(await screen.findByRole("button", { name: /Add holding/ }));
    fireEvent.change(screen.getByPlaceholderText("VFV or VFV.TO"), { target: { value: "VFV" } });
    fireEvent.change(screen.getByPlaceholderText("100"), { target: { value: "2" } });
  };
  const cost = (value: string) => fireEvent.change(screen.getByPlaceholderText("10000.00"), { target: { value } });
  const submit = () => fireEvent.submit(screen.getByPlaceholderText("100").closest("form")!);

  it("is on when the cash covers the cost", async () => {
    renderView();
    await screen.findByRole("heading", { name: "Activity" });
    await fill();
    cost("300");
    expect(cashBox().checked).toBe(true);
    expect(screen.getByText("Pay with cash in this account ($500.00 available)")).toBeDefined();
    submit();
    await waitFor(() =>
      expect(api.createHolding).toHaveBeenCalledWith(expect.objectContaining({ pay_from_cash: true }))
    );
  });

  it("is off, with the reason, when it doesn't", async () => {
    renderView();
    await screen.findByRole("heading", { name: "Activity" });
    await fill();
    cost("500.01");
    expect(cashBox().checked).toBe(false);
    expect(cashBox().disabled).toBe(true);
    expect(screen.getByText("Not enough cash: this costs $500.01.")).toBeDefined();
    submit();
    await waitFor(() => expect(api.createHolding).toHaveBeenCalled());
    expect(vi.mocked(api.createHolding).mock.calls[0][0]).not.toHaveProperty("pay_from_cash");
  });
});
