import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../services/api";
import type { AttentionItem, AttentionResponse, DashboardAnalyticsResponse } from "../../types";
import { setForecastPrefs } from "../../utils/forecastPrefs";
import { clearSession, setSession } from "../../utils/session";
import { DashboardView } from "./DashboardView";
import { attentionLine } from "./attentionText";

vi.mock("../../hooks/useChartTheme", () => ({
  useChartTheme: () => new Proxy({}, { get: () => "#000" }),
}));
vi.mock("../common/LazyChart", () => ({ LazyChart: () => <div /> }));
vi.mock("./StandingSection", () => ({ StandingSection: () => null }));

const uncategorized = (count: number): AttentionItem => ({ kind: "uncategorized", count });
const stale: AttentionItem = {
  kind: "stale_account",
  account_id: "v",
  account_name: "Visa",
  last_date: "2026-11-02",
  days: 56,
};
const overBudget: AttentionItem = {
  kind: "over_budget",
  category_id: "r",
  category_name: "Restaurants",
  spent: 384,
  available: 300,
  over: 84,
};
const term = (days: number): Extract<AttentionItem, { kind: "term_ending" }> => ({
  kind: "term_ending",
  account_id: "m",
  account_name: "Mortgage",
  end_date: "2027-02-01",
  days,
});
const shortfall: AttentionItem = { kind: "shortfall", date: "2027-01-14", first_date: "2027-01-10", lowest_balance: -420 };
const price: AttentionItem = {
  kind: "price_increase",
  account_id: "v",
  item_key: "wsj",
  name: "D J Wsj Nj",
  previous_amount: 4.6,
  amount: 18.38,
  currency: "CAD",
  increased_on: "2026-12-01",
  yearly_increase: 165.36,
};

const answer = (...items: AttentionItem[]): AttentionResponse => ({ items, currency: "CAD" });
const figures = () =>
  ({
    current_net_worth: 0,
    total_assets: 0,
    total_liabilities: 0,
    monthly_cash_flow: { total_income: 0, total_expenses: 0, net_savings: 0, savings_rate: 0 },
    net_worth_history: [],
    category_spending: [],
    sankey: { nodes: [], links: [] },
    unconverted_currencies: [],
  }) as unknown as DashboardAnalyticsResponse;
const first = figures();

const view = (props: Partial<React.ComponentProps<typeof DashboardView>> = {}) => (
  <DashboardView analytics={first} accounts={[]} onNavigate={vi.fn()} {...props} />
);
const section = () => screen.queryByRole("region", { name: "Needs attention" });
const links = () => within(section()!).getAllByRole("link");
const linkLabel = (a: HTMLElement) => a.getAttribute("aria-label");
const settle = () => act(async () => {});
const viewer = () =>
  setSession(
    { user_key: "v", role: "VIEWER", member_id: null, can_edit: false, is_owner: false, can_manage_people: false },
    [],
  );

describe("Needs attention", () => {
  const get = vi.spyOn(api, "getAttention");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 28, 12));
    // A new session, so no list is left over from the test before.
    clearSession();
    setForecastPrefs(null);
    get.mockReset();
    window.history.replaceState(null, "", "/");
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    [uncategorized(12), "12 transactions need a category", "/?view=ledger&uncategorized=1"],
    [uncategorized(1), "1 transaction needs a category", "/?view=ledger&uncategorized=1"],
    [stale, "Nothing new in Visa since November 2, 2026", "/?view=ingestion"],
    [overBudget, "Restaurants is $84 over budget this month", "/?view=budgeting"],
    [{ ...overBudget, over: 0.4 }, "Restaurants is $0.40 over budget this month", "/?view=budgeting"],
    [term(35), "Mortgage term ends February 1, 2027, in 35 days", "/?view=loans&account=m"],
    [term(1), "Mortgage term ends February 1, 2027, in 1 day", "/?view=loans&account=m"],
    [term(0), "Mortgage term ends today, February 1, 2027", "/?view=loans&account=m"],
    [term(-1), "Mortgage term ended February 1, 2027, 1 day ago", "/?view=loans&account=m"],
    [term(-12), "Mortgage term ended February 1, 2027, 12 days ago", "/?view=loans&account=m"],
    [shortfall, "Cash could run short: about −$420 on January 14, 2027", "/?view=budgeting&section=forecast"],
    [price, "D J Wsj Nj went up from $4.60 to $18.38, about $165 more a year", "/?view=budgeting&section=bills"],
  ])("words and links %j", async (item, label, to) => {
    get.mockResolvedValue(answer(item));
    render(view());
    await settle();
    expect(links().map((a) => [linkLabel(a), a.getAttribute("href")])).toEqual([[label, to]]);
  });

  it("renders feature glyphs and visual indicators for every detector", async () => {
    get.mockResolvedValue(
      answer(shortfall, term(-12), overBudget, { ...term(35), account_id: "m2" }, price, stale, uncategorized(12)),
    );
    render(view());
    await settle();

    // Show all 7 rows.
    fireEvent.click(screen.getByRole("button", { name: "Show all (7)" }));
    const rows = links();
    expect(rows).toHaveLength(7);

    const glyphOf = (row: HTMLElement) => row.querySelector("[data-glyph]")?.getAttribute("data-glyph");
    expect(rows.map(glyphOf)).toEqual([
      "shortfall",
      "loan",
      "budget",
      "loan",
      "ticker_up",
      "import",
      "uncategorized",
    ]);

    // Overdue loan uses negative tone; upcoming loan uses warning tone.
    expect(rows[1].querySelector("[data-glyph]")?.className).toContain("text-negative");
    expect(rows[1].textContent).toContain("Ended 12d ago");
    expect(rows[3].querySelector("[data-glyph]")?.className).toContain("text-warning");
    expect(rows[3].textContent).toContain("35d left");

    // Price increase displays stock-ticker triangle, price arrow transition, and yearly impact.
    expect(rows[4].textContent).toContain("D J Wsj Nj");
    expect(rows[4].textContent).toContain("$4.60");
    expect(rows[4].textContent).toContain("$18.38");
    expect(rows[4].textContent).toContain("▲ $13.78 (299.6%)");
    expect(rows[4].textContent).toContain("+$165/yr");

    // Over budget shows spent / available and percentage.
    expect(rows[2].textContent).toContain("$384 / $300");
    expect(rows[2].textContent).toContain("$84 over");
    expect(rows[2].textContent).toContain("128%");

    // Uncategorized reuses dashed warning styling for both glyph and count pill.
    const uncatMarks = rows[6].querySelectorAll("[data-uncategorized]");
    expect(uncatMarks).toHaveLength(2);
    expect(rows[6].textContent).toContain("12");
  });

  it("handles edge cases for shortfall, over_budget, and price_increase", () => {
    const sameDayShortfall = attentionLine({ ...shortfall, first_date: shortfall.date }, "CAD");
    expect(sameDayShortfall?.subtitle).toBe("Lowest on Jan 14, 2027");

    const noBudgetLeft = attentionLine({ ...overBudget, available: 0, over: 384 }, "CAD", "December 2026");
    expect(noBudgetLeft?.budgetBar?.summary).toBe("$384 spent · no budget left · December 2026");
    expect(noBudgetLeft?.budgetBar?.limitShare).toBe(0);
    expect(noBudgetLeft?.trailing).toEqual({
      kind: "figure",
      primary: "$384 over",
      secondary: undefined,
      tone: "negative",
    });

    const fromZero = attentionLine({ ...price, previous_amount: 0, amount: 10, yearly_increase: 120 }, "CAD");
    expect(fromZero?.trailing).toEqual({
      kind: "figure",
      direction: "up",
      primary: "$10.00",
      secondary: "+$120/yr",
      tone: "negative",
    });
  });

  it("leaves out a kind it doesn't know", () => {
    expect(attentionLine({ kind: "later" } as unknown as AttentionItem, "CAD")).toBeNull();
  });

  it("is asked for while the figures are still loading, and sits under the filter", async () => {
    get.mockResolvedValue(answer(shortfall));
    const { rerender } = render(view({ analytics: null }));
    await settle();
    expect(get).toHaveBeenCalledTimes(1);
    expect(section()).toBeNull();
    rerender(view());
    expect(screen.getAllByRole("heading", { level: 2 })[0].textContent).toBe("Needs attention");
  });

  it("is not drawn with nothing to say, while loading, or after a failure", async () => {
    get.mockReturnValueOnce(new Promise(() => {}));
    const loading = render(view());
    expect(section()).toBeNull();
    loading.unmount();
    for (const reply of [() => Promise.resolve(answer()), () => Promise.reject(new Error("Offline"))]) {
      get.mockImplementationOnce(reply);
      const shown = render(view());
      await settle();
      expect(section()).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      shown.unmount();
    }
  });

  it("keeps the list while refreshing, after a failed refresh and on coming back", async () => {
    get.mockResolvedValue(answer(shortfall));
    const shown = render(view());
    await settle();
    get.mockRejectedValue(new Error("Offline"));
    shown.rerender(view({ analytics: figures() }));
    await settle();
    expect(get).toHaveBeenCalledTimes(2);
    expect(links()).toHaveLength(1);
    shown.unmount();
    get.mockReturnValue(new Promise(() => {}));
    render(view());
    expect(links()).toHaveLength(1);
  });

  it("is asked for again when data or forecast choices change, not the month or filter", async () => {
    get.mockResolvedValue(answer(uncategorized(2)));
    const { rerender } = render(view());
    await settle();
    rerender(view({ month: "2026-11", figuresMonth: undefined }));
    rerender(view({ analytics: figures(), month: "2026-11", figuresMonth: "2026-11" }));
    rerender(view({ analytics: figures() }));
    rerender(view({ analytics: figures(), hiddenAccountIds: ["x"] }));
    await settle();
    expect(get).toHaveBeenCalledTimes(1);

    get.mockResolvedValue(answer(uncategorized(1)));
    rerender(view({ analytics: figures(), hiddenAccountIds: ["x"] }));
    await settle();
    expect(get).toHaveBeenCalledTimes(2);
    expect(linkLabel(links()[0])).toBe("1 transaction needs a category");

    await act(async () => setForecastPrefs({ days: 30 }));
    expect(get).toHaveBeenCalledTimes(3);
    expect(get).toHaveBeenLastCalledWith({ days: 30 });
  });

  it("ignores a late reply", async () => {
    let reply!: (value: AttentionResponse) => void;
    get.mockReturnValueOnce(new Promise((resolve) => (reply = resolve))).mockResolvedValueOnce(answer(uncategorized(1)));
    const shown = render(view());
    shown.rerender(view({ analytics: figures() }));
    await settle();
    await act(async () => reply(answer(uncategorized(9))));
    expect(linkLabel(links()[0])).toBe("1 transaction needs a category");
    shown.unmount();
    get.mockReturnValue(new Promise(() => {}));
    render(view());
    expect(linkLabel(links()[0])).toBe("1 transaction needs a category");
  });

  it("shows nothing of the person who signed out, even if their reply arrives afterwards", async () => {
    let reply!: (value: AttentionResponse) => void;
    get.mockResolvedValueOnce(answer(shortfall));
    let shown = render(view());
    await settle();
    shown.rerender(view({ analytics: figures() }));
    shown.unmount();
    get.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
    shown = render(view());
    shown.unmount();
    clearSession();
    await act(async () => reply(answer(uncategorized(9))));
    get.mockReturnValue(new Promise(() => {}));
    render(view());
    expect(section()).toBeNull();
  });

  it("gives someone who can only view nothing they can't fix", async () => {
    viewer();
    get.mockResolvedValue(answer(uncategorized(3), stale, overBudget));
    render(view());
    await settle();
    expect(links().map(linkLabel)).toEqual(["Restaurants is $84 over budget this month"]);
  });

  it("is not drawn for a viewer with only things they can't fix", async () => {
    viewer();
    get.mockResolvedValue(answer(uncategorized(3), stale));
    render(view());
    await settle();
    expect(section()).toBeNull();
  });

  it("shows five, then all of them", async () => {
    get.mockResolvedValue(answer(...Array.from({ length: 9 }, (_, i) => ({ ...term(i + 2), account_id: `m${i}` }))));
    render(view());
    await settle();
    expect(links()).toHaveLength(5);
    const button = screen.getByRole("button", { name: "Show all (9)" });
    fireEvent.click(button);
    expect(links()).toHaveLength(9);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(links()).toHaveLength(5);
  });

  it("names the budget's month when a past one is on screen", async () => {
    get.mockResolvedValue(answer(overBudget));
    render(view({ month: "2026-10", figuresMonth: "2026-10" }));
    await settle();
    expect(linkLabel(links()[0])).toBe("Restaurants is $84 over budget in December 2026");
  });
});
