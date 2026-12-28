import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { App } from "./App";
import { api, ApiError } from "./services/api";
import { emitWriteConflict } from "./services/notifications";
import { setHiddenAccounts } from "./utils/dashboardFilter";
import type { BootstrapResponse, DashboardAnalyticsResponse } from "./types";

vi.mock("./components/common/LazyChart", () => ({
  LazyChart: ({ ariaLabel }: { ariaLabel: string }) => <div role="img" aria-label={ariaLabel} />,
}));
vi.mock("./components/dashboard/AccountsSection", () => ({ AccountsSection: () => null }));
vi.mock("./components/dashboard/StandingSection", () => ({ StandingSection: () => null }));

/** Figures told apart by their income, which is compared with all of an earlier month. */
const figures = (income: number): DashboardAnalyticsResponse => ({
  current_net_worth: 5000,
  total_assets: 5000,
  total_liabilities: 0,
  net_worth_change: { amount: 120, left_out_account_ids: [] },
  monthly_cash_flow: {
    total_income: income,
    total_expenses: 10,
    net_savings: income - 10,
    savings_rate: 50,
    previous: {
      start: "2026-10-01",
      end: "2026-10-31",
      has_records: true,
      total_income: 1,
      total_expenses: 1,
      net_savings: 0,
    },
  },
  net_worth_history: [],
  category_spending: [],
  sankey: { nodes: [], links: [] },
});

const bootstrap: BootstrapResponse = {
  accounts: [
    {
      id: "acc-1",
      name: "Chequing",
      type: "CHECKING",
      currency: "CAD",
      current_balance: 5000,
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ],
  categories: [],
  analytics: figures(1111),
  household_members: [],
  limits: { max_upload_mb: 5 },
};

const byMonth: Record<string, number> = { "2026-11": 2222, "2026-10": 3333, "2025-12": 4444 };
const answer = async (_: readonly string[] = [], month?: string) => figures(month ? (byMonth[month] ?? 9999) : 1111);

const button = (name: string) => screen.getByRole("button", { name });
const heading = () => document.getElementById("this-month")?.textContent;
const text = () => document.body.textContent ?? "";
const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent).join("");
const shows = (amount: string) => waitFor(() => expect(text()).toContain(amount));
const open = async (address = "/") => {
  window.history.replaceState(null, "", address);
  const view = render(<App />);
  await screen.findByRole("button", { name: "Previous month" }, { timeout: 5000 });
  return view;
};

describe("Dashboard month switcher", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 15, 12));
    localStorage.clear();
    sessionStorage.clear();
    setHiddenAccounts([]);
    vi.spyOn(api.auth, "getStatus").mockResolvedValue({
      authenticated: true,
      auth_required: true,
      auth_mode: "cognito",
      cognito_enabled: true,
    });
    vi.spyOn(api.auth, "logout").mockResolvedValue(undefined as never);
    vi.spyOn(api, "getBootstrap").mockResolvedValue(bootstrap);
    vi.spyOn(api, "getDashboardAnalytics").mockImplementation(answer);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setHiddenAccounts([]);
    window.history.replaceState(null, "", "/");
  });

  it("starts on the current month, where Next is unavailable", async () => {
    await open();
    await shows("$1,111");
    expect(heading()).toBe("This month");
    expect(button("Next month").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button("Next month"));
    expect(window.location.search).toBe("");
    expect(screen.queryByRole("button", { name: "This month" })).toBeNull();
    expect(api.getDashboardAnalytics).not.toHaveBeenCalled();
    expect(text()).toContain("December 2026 · Household overview");
    expect(text()).toContain("vs last month");
  });

  it("keeps the month in the address without adding history, and words the page for it", async () => {
    await open();
    const entries = window.history.length;
    fireEvent.click(button("Previous month"));
    await shows("$2,222");
    expect(window.location.search).toBe("?view=dashboard&month=2026-11");
    expect(window.history.length).toBe(entries);
    expect(api.getDashboardAnalytics).toHaveBeenLastCalledWith([], "2026-11");

    expect(heading()).toBe("November 2026");
    expect(text()).toContain("Where income went in November 2026");
    expect(text()).toContain("Spending in November 2026");
    expect(text()).toContain("No spending in November 2026");
    expect(text()).toContain("No income or spending recorded in November 2026");
    expect(text()).toContain("Today is December 15, 2026");
    expect(text()).toContain("Net worth today");
    expect(text()).toContain("since the end of November");
    expect(text()).toContain("vs October");
    // Nothing left that claims to be about the current month, bar the way back to it.
    button("This month").remove();
    expect(text()).not.toMatch(/this month|vs last month|December 2026 ·/i);
    expect(screen.getAllByRole("status").map((s) => s.textContent)).toContain("Showing November 2026");
  });

  it("names the month in the chart's text alternative and the comparison details", async () => {
    vi.mocked(api.getDashboardAnalytics).mockImplementation(async () => ({
      ...figures(2222),
      sankey: { nodes: [{ name: "Income" }, { name: "Savings" }], links: [{ source: 0, target: 1, value: 1 }] },
    }));
    await open("/?view=dashboard&month=2026-11");
    await shows("$2,222");
    expect(screen.getAllByRole("img")[0].getAttribute("aria-label")).toMatch(/^November 2026, income \$2,222/);
    fireEvent.click(screen.getByRole("button", { name: /^Income up/ }));
    expect(text()).not.toContain("This month so far");
  });

  it("steps back over a year end and returns with This month, keeping focus", async () => {
    await open("/?view=dashboard&month=2026-01");
    await shows("$9,999");
    button("Previous month").focus();
    fireEvent.click(button("Previous month"));
    await shows("$4,444");
    expect(window.location.search).toBe("?view=dashboard&month=2025-12");
    expect(document.activeElement).toBe(button("Previous month"));

    fireEvent.click(button("This month"));
    await shows("$1,111");
    expect(window.location.search).not.toContain("month=");
    expect(document.activeElement).toBe(button("Previous month"));
  });

  it("keeps focus on Next when it becomes unavailable", async () => {
    await open("/?view=dashboard&month=2026-11");
    await shows("$2,222");
    button("Next month").focus();
    fireEvent.click(button("Next month"));
    await shows("$1,111");
    expect(document.activeElement).toBe(button("Next month"));
    expect(button("Next month").getAttribute("aria-disabled")).toBe("true");
  });

  it.each(["2026-12", "2027-03", "1999-05", "november", "2026-13"])(
    "treats %s in the address as the current month",
    async (value) => {
      await open(`/?view=dashboard&month=${value}`);
      await shows("$1,111");
      expect(heading()).toBe("This month");
      expect(api.getDashboardAnalytics).not.toHaveBeenCalled();
    },
  );

  it("never shows the current figures to an address asking for another month", async () => {
    let reply: (value: DashboardAnalyticsResponse) => void = () => {};
    vi.mocked(api.getDashboardAnalytics).mockReturnValue(new Promise((r) => (reply = r)));
    await open("/?view=dashboard&month=2026-11");
    expect(text()).toContain("Loading dashboard");
    expect(text()).not.toContain("$1,111");
    await act(async () => reply(figures(2222)));
    expect(heading()).toBe("November 2026");
  });

  it("keeps the shown figures while loading and ends on the month last chosen", async () => {
    const replies: Record<string, (value: DashboardAnalyticsResponse) => void> = {};
    await open();
    await shows("$1,111");
    vi.mocked(api.getDashboardAnalytics).mockImplementation(
      (_, month) => new Promise((r) => (replies[month ?? "now"] = r)),
    );
    fireEvent.click(button("Previous month"));
    expect(heading()).toBe("This month");
    expect(text()).toContain("$1,111");
    expect(text()).toContain("Loading November 2026. The figures below are still for December 2026.");
    fireEvent.click(button("Previous month"));
    await act(async () => replies["2026-10"](figures(3333)));
    await act(async () => replies["2026-11"](figures(2222)));
    expect(heading()).toBe("October 2026");
    expect(text()).toContain("$3,333");
    expect(text()).not.toContain("$2,222");
  });

  it("drops the request when stepping straight back", async () => {
    await open();
    await shows("$1,111");
    let reply: (value: DashboardAnalyticsResponse) => void = () => {};
    vi.mocked(api.getDashboardAnalytics).mockReturnValue(new Promise((r) => (reply = r)));
    fireEvent.click(button("Previous month"));
    fireEvent.click(button("Next month"));
    await act(async () => reply(figures(2222)));
    expect(heading()).toBe("This month");
    expect(text()).not.toContain("$2,222");
    expect(text()).not.toContain("Loading");
  });

  it("says which month failed, keeps the switcher and retries", async () => {
    await open();
    await shows("$1,111");
    vi.mocked(api.getDashboardAnalytics).mockRejectedValueOnce(new ApiError("Server busy", 500));
    fireEvent.click(button("Previous month"));
    await waitFor(() => expect(alerts()).toContain(
      "Couldn't load November 2026. The figures below are still for December 2026. Server busy",
    ));
    expect(heading()).toBe("This month");
    fireEvent.click(button("Retry"));
    await shows("$2,222");
    expect(alerts()).toBe("");
    expect(document.activeElement).toBe(button("Previous month"));
  });

  it("offers the switcher when the first figures fail to load", async () => {
    vi.mocked(api.getDashboardAnalytics).mockRejectedValueOnce(new ApiError("Server busy", 500));
    await open("/?view=dashboard&month=2026-11");
    await waitFor(() => expect(alerts()).toContain("Couldn't load the dashboard"));
    button("Previous month").focus();
    fireEvent.click(button("Previous month"));
    await shows("$3,333");
    expect(heading()).toBe("October 2026");
    expect(document.activeElement).toBe(button("Previous month"));
  });

  it("fetches the shown month again after data changes elsewhere", async () => {
    await open("/?view=dashboard&month=2026-11");
    await shows("$2,222");
    vi.mocked(api.getDashboardAnalytics).mockResolvedValue(figures(5555));
    act(() => emitWriteConflict());
    await shows("$5,555");
    expect(api.getDashboardAnalytics).toHaveBeenLastCalledWith([], "2026-11");
    expect(text()).not.toContain("$1,111");
  });

  it("applies the hidden accounts to the shown month", async () => {
    await open("/?view=dashboard&month=2026-11");
    await shows("$2,222");
    act(() => setHiddenAccounts(["gone"]));
    await waitFor(() => expect(api.getDashboardAnalytics).toHaveBeenLastCalledWith(["gone"], "2026-11"));
  });

  it("forgets the month and its figures at sign-out", async () => {
    await open("/?view=dashboard&month=2026-11");
    await shows("$2,222");
    fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]);
    await waitFor(() => expect(text()).not.toContain("$2,222"));
    expect(window.location.search).toBe("");
  });
});
