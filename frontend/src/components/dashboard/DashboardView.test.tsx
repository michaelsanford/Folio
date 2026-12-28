import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import { DashboardView } from "./DashboardView";
import { api } from "../../services/api";
import type { Account, DashboardAnalyticsResponse } from "../../types";

vi.mock("../../hooks/useChartTheme", () => ({
  useChartTheme: () => new Proxy({}, { get: () => "#000" }),
}));
const charts = vi.hoisted(() => new Map<string, any>());
vi.mock("../common/LazyChart", () => ({
  LazyChart: ({ ariaLabel, option }: { ariaLabel: string; option: any }) => {
    charts.set(ariaLabel.startsWith("Net worth") ? "netWorth" : "cashFlow", option);
    return <div role="img" aria-label={ariaLabel} />;
  },
}));
// Its own tests cover it; here it only has to receive the history chart.
const standing = vi.hoisted(() => ({ props: null as any }));
vi.mock("./StandingSection", () => ({
  StandingSection: (props: any) => {
    standing.props = props;
    return (
      <section>
        <h2>Where you stand</h2>
        {props.history}
      </section>
    );
  },
}));

const acc = (id: string): Account => ({
  id,
  name: id,
  type: "CHECKING",
  currency: "CAD",
  current_balance: 100,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

const analytics = {
  current_net_worth: 231900,
  total_assets: 250000,
  total_liabilities: 18100,
  monthly_cash_flow: { total_income: 5000, total_expenses: 3000, net_savings: 2000, savings_rate: 40 },
  net_worth_history: [
    { date: "Jun", assets: 0, liabilities: 0, net_worth: 212400 },
    { date: "Dec", assets: 0, liabilities: 0, net_worth: 231900 },
  ],
  category_spending: [
    { category_id: "g", category_name: "Groceries", category_color: null, category_icon: null, amount: 800, percentage: 26.7 },
  ],
  sankey: { nodes: [{ name: "Income" }, { name: "Groceries" }], links: [{ source: 0, target: 1, value: 800 }] },
  unconverted_currencies: ["USD"],
} as unknown as DashboardAnalyticsResponse;

const renderView = (props: Partial<React.ComponentProps<typeof DashboardView>> = {}) =>
  render(<DashboardView analytics={analytics} accounts={[acc("a")]} onNavigate={vi.fn()} {...props} />);

describe("DashboardView", () => {
  // NeedsAttention.test covers it; here it stays unanswered.
  beforeEach(() => {
    vi.spyOn(api, "getAttention").mockReturnValue(new Promise(() => {}));
  });

  it("is busy while loading", () => {
    renderView({ analytics: null });
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
  });

  it("shows an error with Retry", () => {
    const onRetry = vi.fn();
    renderView({ analytics: null, error: "Offline", onRetry });
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load the dashboard");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalled();
  });

  it("explains an empty household and offers the first action", () => {
    const onNavigate = vi.fn();
    renderView({ accounts: [], onNavigate });
    fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
    expect(onNavigate).toHaveBeenCalledWith("accounts");
  });

  it("says when the filter hides every account and offers to clear it", () => {
    const onHiddenAccountsChange = vi.fn();
    renderView({ hiddenAccountIds: ["a"], onHiddenAccountsChange });
    expect(screen.getByText("Every account is hidden")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Show all accounts" }));
    expect(onHiddenAccountsChange).toHaveBeenCalledWith([]);
  });

  it("notes currencies left out for want of an exchange rate", () => {
    renderView();
    expect(screen.getByText("Not included: balances in USD (no exchange rate yet).")).toBeDefined();
  });

  it("describes the net worth chart from its data", () => {
    renderView();
    const label = screen.getAllByRole("img").map((e) => e.getAttribute("aria-label"));
    expect(label.some((l) => /Net worth from Jun to Dec, from \$212,400 to \$231,900/.test(l ?? ""))).toBe(true);
    expect(label.some((l) => /Largest categories: Groceries \$800/.test(l ?? ""))).toBe(true);
  });

  it("puts this month first, then cash flow, where you stand and the accounts", () => {
    renderView({ accounts: [acc("a"), acc("b")], hiddenAccountIds: ["b"] });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "This month",
      "Cash flow",
      "Top categories",
      "Where you stand",
      "Net worth",
      "Accounts",
    ]);
    expect(standing.props).toMatchObject({ analytics, hiddenCount: 1 });
  });

  describe("with months nothing is known about", () => {
    const history = (...values: (number | null)[]) =>
      values.map((v, i) => ({ date: `M${i + 1}`, assets: v, liabilities: v === null ? null : 0, net_worth: v }));
    const withHistory = (
      values: (number | null)[],
      extra: Partial<DashboardAnalyticsResponse> = {},
      accounts: Account[] = [acc("a")],
    ) => renderView({ analytics: { ...analytics, net_worth_history: history(...values), ...extra }, accounts });
    const series = () => charts.get("netWorth").series[0];

    beforeEach(() => charts.clear());

    it("leaves a gap in the line and summarises the known months", () => {
      withHistory([null, null, 100, 200, null, 300, 450]);
      expect(series().data).toEqual([null, null, 100, 200, null, 300, 450]);
      expect(series().connectNulls).toBe(false);
      expect(screen.getByRole("img", { name: "Net worth from M3 to M7, from $100 to $450" })).toBeDefined();
    });

    it("shows the change worked out by the server, not the difference between two months", () => {
      withHistory([100, 5000], { net_worth_change: { amount: -40, left_out_account_ids: ["a"] } });
      expect(screen.getByText(/vs last month/).textContent).toMatch(/40 vs last month/);
      expect(screen.queryByText(/4,900/)).toBeNull();
    });

    it("says how many accounts the change leaves out, and names them when asked", () => {
      withHistory([100, 5000], { net_worth_change: { amount: -40, left_out_account_ids: ["a", "gone"] } });
      const button = screen.getByRole("button", { name: /Not counting 2 accounts with no balance for \S+/ });
      const list = document.getElementById(button.getAttribute("aria-controls")!)!;
      expect(list.hidden).toBe(true);
      fireEvent.click(button);
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(list.hidden).toBe(false);
      expect([...list.children].map((li) => li.textContent)).toEqual([acc("a").name, "Another account"]);
    });

    it("mentions no accounts when none is left out", () => {
      withHistory([100, 250], { net_worth_change: { amount: 150, left_out_account_ids: [] } });
      expect(screen.getByText(/vs last month/).textContent).toContain("150");
      expect(screen.queryByRole("button", { name: /Not counting/ })).toBeNull();
    });

    it("leaves the change out when there is nothing to compare with", () => {
      withHistory([100, 200, null, 300], { net_worth_change: null });
      expect(screen.queryByText(/vs last month/)).toBeNull();
    });

    it("keeps a real zero", () => {
      withHistory([0, 0]);
      expect(series().data).toEqual([0, 0]);
      expect(charts.get("netWorth").tooltip.formatter([{ name: "M1", dataIndex: 0 }])).toContain("$0.00");
    });

    it("says there is no data in the tooltip, not $0", () => {
      withHistory([null, 100, 200]);
      const { formatter } = charts.get("netWorth").tooltip;
      expect(formatter([{ name: "M1", dataIndex: 0, value: null }])).toContain("No data");
      expect(formatter([{ name: "M1", dataIndex: 0, value: null }])).not.toContain("$");
      expect(formatter([{ name: "M2", dataIndex: 1, value: 100 }])).toContain("$100.00");
    });

    it("draws a dot for a known month on its own", () => {
      withHistory([100, null, 200, 300]);
      expect(series().showSymbol).toBe(true);
      expect(series().data.map((d: { symbol: string }) => d.symbol)).toEqual(["circle", "none", "none", "none"]);
    });

    it.each([[[null, null]], [[null, 100]], [[]]])("waits for two known months (%j)", (values) => {
      withHistory(values, { net_worth_missing_account_ids: ["a"], net_worth_estimated_account_ids: ["a"] });
      expect(screen.getByText("Net worth history appears after the first month of balances")).toBeDefined();
      expect(charts.has("netWorth")).toBe(false);
      expect(screen.queryByText(/estimated between|Not counted/)).toBeNull();
    });

    it("names estimated and missing accounts, skipping unknown ids", () => {
      withHistory(
        [100, 200],
        { net_worth_estimated_account_ids: ["Home", "gone"], net_worth_missing_account_ids: ["Savings", "TFSA"] },
        [acc("Home"), acc("Savings"), acc("TFSA")],
      );
      expect(screen.getByText("Home is estimated between the values you entered.")).toBeDefined();
      expect(
        screen.getByText("Not counted in months before Folio knows their balances: Savings and TFSA."),
      ).toBeDefined();
    });

    it("uses the singular for one missing account and the plural for two estimated", () => {
      withHistory(
        [100, 200],
        { net_worth_estimated_account_ids: ["Home", "Car"], net_worth_missing_account_ids: ["Savings"] },
        [acc("Home"), acc("Car"), acc("Savings")],
      );
      expect(screen.getByText("Home and Car are estimated between the values you entered.")).toBeDefined();
      expect(screen.getByText("Not counted in months before Folio knows its balance: Savings.")).toBeDefined();
    });

    it("shows no notes when there is nothing to say", () => {
      withHistory([100, 200], { net_worth_estimated_account_ids: ["gone"], net_worth_missing_account_ids: [] });
      expect(screen.queryByText(/estimated between|Not counted/)).toBeNull();
    });
  });

  it("has an h1 and sets and restores the page title", () => {
    document.title = "Before";
    const { unmount } = renderView();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Dashboard");
    expect(document.title).toBe("Dashboard · Folio");
    unmount();
    expect(document.title).toBe("Before");
  });
});
