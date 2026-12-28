import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../services/api";
import type { Account, DashboardAnalyticsResponse } from "../../types";
import { setAboutMe } from "../../utils/aboutMe";
import { DashboardView } from "./DashboardView";

vi.mock("../../hooks/useChartTheme", () => ({
  useChartTheme: () => new Proxy({}, { get: () => "#000" }),
}));
const chart = vi.hoisted(() => ({ option: null as any, events: null as any, seen: [] as unknown[] }));
vi.mock("../common/LazyChart", () => ({
  LazyChart: ({ option, onEvents }: { option: any; onEvents?: any }) => {
    if (onEvents) {
      chart.option = option;
      chart.events = onEvents;
      chart.seen.push(onEvents);
    }
    return <div />;
  },
}));
vi.mock("./StandingSection", () => ({ StandingSection: () => null }));

const account = (id: string, extra: Partial<Account> = {}): Account => ({
  id,
  name: id,
  type: "CHECKING",
  currency: "CAD",
  current_balance: 100,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const category = (id: string, name: string, amount: number) => ({
  category_id: id,
  category_name: name,
  category_color: null,
  category_icon: null,
  amount,
  percentage: 10,
});

const analytics = {
  current_net_worth: 100,
  total_assets: 100,
  total_liabilities: 0,
  monthly_cash_flow: { total_income: 5000, total_expenses: 3000, net_savings: 2000, savings_rate: 40 },
  net_worth_history: [],
  category_spending: [category("g", "Groceries", 800), category("uncategorized", "Uncategorized", 100)],
  sankey: {
    nodes: [{ name: "Total Income" }, { name: "Expenses" }, { name: "Groceries" }],
    links: [{ source: 0, target: 1, value: 800 }],
  },
  unconverted_currencies: [],
} as unknown as DashboardAnalyticsResponse;

const view = (props: Partial<React.ComponentProps<typeof DashboardView>> = {}) => (
  <DashboardView analytics={analytics} accounts={[account("a"), account("b")]} onNavigate={vi.fn()} {...props} />
);
const show = (props: Partial<React.ComponentProps<typeof DashboardView>> = {}) => render(view(props));
const href = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");

const TILES = {
  income: "See income by category",
  expenses: "See expenses by category",
  savings: "See the month's transactions",
};
const NOTE = "Links to transactions and reports include the accounts the filter leaves out.";

describe("dashboard links", () => {
  beforeEach(() => {
    // Only the clock is faked: the month the links are for depends on it.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 28, 22));
    vi.spyOn(api, "getAttention").mockResolvedValue({ items: [], currency: "CAD" });
    setAboutMe({ dashboard_accounts_view: "list" });
    window.history.replaceState(null, "", "/");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    chart.seen.length = 0;
  });

  it.each([
    ["the current month, a December", undefined, "from=2026-12-01&to=2026-12-31"],
    ["a past month", "2026-02", "from=2026-02-01&to=2026-02-28"],
    ["a past December", "2025-12", "from=2025-12-01&to=2025-12-31"],
    ["a leap February", "2024-02", "from=2024-02-01&to=2024-02-29"],
  ])("cover %s", (_, month, dates) => {
    show({ month, figuresMonth: month });
    expect(href(/^Groceries.*see transactions/)).toBe(`/?view=ledger&category=g&${dates}`);
    expect(href(/^Uncategorized.*see transactions/)).toBe(`/?view=ledger&${dates}&uncategorized=1`);
    expect(href(TILES.income)).toBe(`/?view=reports&${dates}&kind=income&range=custom`);
    expect(href(TILES.expenses)).toBe(`/?view=reports&${dates}&kind=expense&range=custom`);
    expect(href(TILES.savings)).toBe(`/?view=ledger&${dates}`);
  });

  it("follow the month of the figures, not the one still loading", () => {
    show({ month: "2026-10", figuresMonth: "2026-11" });
    expect(href(TILES.savings)).toBe("/?view=ledger&from=2026-11-01&to=2026-11-30");
  });

  it("open in place on a plain click and leave other clicks to the browser", () => {
    show();
    const link = screen.getByRole("link", { name: TILES.savings });
    // Not prevented: the browser opens the tab. (happy-dom also follows it, so go back.)
    expect(fireEvent.click(link, { ctrlKey: true })).toBe(true);
    window.history.replaceState(null, "", "/");
    expect(fireEvent.click(link)).toBe(false);
    expect(window.location.search).toBe("?view=ledger&from=2026-12-01&to=2026-12-31");
  });

  it("carry the account along when the filter leaves one", () => {
    show({ hiddenAccountIds: ["b"] });
    const dates = "from=2026-12-01&to=2026-12-31";
    expect(href(TILES.savings)).toBe(`/?view=ledger&account=a&${dates}`);
    expect(href(TILES.income)).toBe(`/?view=reports&account=a&${dates}&kind=income&range=custom`);
    expect(href(/^Groceries/)).toBe(`/?view=ledger&account=a&category=g&${dates}`);
    act(() => chart.events.click({ dataType: "node", name: "Groceries" }));
    expect(window.location.search).toBe(`?view=ledger&account=a&category=g&${dates}`);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("count a closed account in the months before it closed", () => {
    const closedAccounts = [{ ...account("old"), is_active: false, closed_on: "2026-03-10" }];
    const { rerender } = show({ hiddenAccountIds: ["b"], closedAccounts, figuresMonth: "2026-02" });
    expect(href(TILES.savings)).not.toContain("account=");
    expect(screen.getByText(NOTE)).toBeDefined();
    rerender(view({ hiddenAccountIds: ["b", "old"], closedAccounts, figuresMonth: "2026-02" }));
    expect(href(TILES.savings)).toContain("account=a");
    rerender(view({ hiddenAccountIds: ["b"], closedAccounts }));
    expect(href(TILES.savings)).toContain("account=a");
  });

  it("say they cover every account when several are shown and some are not", () => {
    show({ accounts: [account("a"), account("b"), account("c")], hiddenAccountIds: ["c"] });
    expect(href(TILES.savings)).not.toContain("account=");
    expect(screen.getByText(NOTE)).toBeDefined();
  });

  it("add no note with nothing hidden, even with a single account", () => {
    show({ accounts: [account("a")] });
    expect(href(TILES.savings)).not.toContain("account=");
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("don't carry along an account shared as a total only", () => {
    show({ accounts: [account("a", { redacted: true }), account("b")], hiddenAccountIds: ["b"] });
    expect(href(TILES.savings)).not.toContain("account=");
    expect(screen.getByText(NOTE)).toBeDefined();
  });

  it("lead from each account in the list, except one shared as a total only", () => {
    show({ accounts: [account("mine"), account("theirs", { redacted: true })] });
    expect(href(/^mine.*see transactions/)).toBe("/?view=ledger&account=mine");
    expect(screen.getByText("theirs")).toBeDefined();
    expect(screen.queryByRole("link", { name: /theirs/ })).toBeNull();
  });

  it("lead from each account in the picture, including one not drawn", () => {
    setAboutMe({ dashboard_accounts_view: "chart" });
    show({
      accounts: [account("mine"), account("theirs", { redacted: true }), account("abroad", { currency: "USD" })],
    });
    expect(href(/^abroad.*see transactions/)).toBe("/?view=ledger&account=abroad");
    const cash = screen.getByRole("button", { name: /^Cash/ });
    fireEvent.click(cash);
    const panel = within(document.getElementById(cash.getAttribute("aria-controls")!)!);
    expect(panel.getByRole("link", { name: /^mine/ }).getAttribute("href")).toBe("/?view=ledger&account=mine");
    expect(panel.getByText("theirs")).toBeDefined();
    expect(panel.queryByRole("link", { name: /theirs/ })).toBeNull();
  });

  describe("in the cash flow chart", () => {
    const month = "from=2026-12-01&to=2026-12-31";
    it.each([
      [{ dataType: "node", name: "Groceries" }, `?view=ledger&category=g&${month}`],
      [{ dataType: "edge", data: { source: "Expenses", target: "Groceries" } }, `?view=ledger&category=g&${month}`],
      [{ dataType: "node", name: "Total Income" }, `?view=reports&${month}&kind=income&range=custom`],
      [{ dataType: "node", name: "Expenses" }, `?view=reports&${month}&kind=expense&range=custom`],
      [{ dataType: "node", name: "Other" }, `?view=reports&${month}&kind=expense&range=custom`],
      [{ dataType: "node", name: "Net Savings" }, ""],
    ])("a click on %j goes where it can", (params, search) => {
      show();
      const setCursorStyle = vi.fn();
      chart.events.mousemove(params, { getZr: () => ({ setCursorStyle }) });
      expect(setCursorStyle).toHaveBeenCalledWith(search ? "pointer" : "default");
      act(() => chart.events.click(params));
      expect(window.location.search).toBe(search);
    });

    it("keeps the same handlers, so the chart isn't rebuilt, and can't be dragged", () => {
      const { rerender } = show();
      rerender(view({ month: "2026-11", figuresMonth: "2026-11" }));
      expect(new Set(chart.seen).size).toBe(1);
      expect(chart.option.series[0].draggable).toBe(false);
      act(() => chart.events.click({ dataType: "node", name: "Groceries" }));
      expect(window.location.search).toBe("?view=ledger&category=g&from=2026-11-01&to=2026-11-30");
    });
  });
});
