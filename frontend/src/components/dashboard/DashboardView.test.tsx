import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import { DashboardView } from "./DashboardView";
import type { Account, DashboardAnalyticsResponse } from "../../types";

vi.mock("../../hooks/useChartTheme", () => ({
  useChartTheme: () => new Proxy({}, { get: () => "#000" }),
}));
vi.mock("../common/LazyChart", () => ({
  LazyChart: ({ ariaLabel }: { ariaLabel: string }) => <div role="img" aria-label={ariaLabel} />,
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

  it("has an h1 and sets and restores the page title", () => {
    document.title = "Before";
    const { unmount } = renderView();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Dashboard");
    expect(document.title).toBe("Dashboard · Folio");
    unmount();
    expect(document.title).toBe("Before");
  });
});
