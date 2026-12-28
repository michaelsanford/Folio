import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { BudgetingView } from "./BudgetingView";
import { ThemeProvider } from "../../context/ThemeContext";
import { api } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import { clearSession, setSession } from "../../utils/session";
import type { Budget, Category, Transaction } from "../../types";

vi.mock("../common/LazyChart", () => ({
  LazyChart: ({ ariaLabel }: { ariaLabel: string }) => <div data-testid="mock-chart" aria-label={ariaLabel} />,
}));

const groceries: Category = {
  id: "cat-groceries",
  name: "Groceries",
  slug: "groceries",
  color: "olive",
  icon: "shopping-cart",
  type: "EXPENSE",
  is_budgeted: true,
  is_rollover: false,
  sort_order: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};
const rent: Category = { ...groceries, id: "cat-rent", name: "Rent", slug: "rent", color: "brown", icon: "building-2" };

const budget: Budget = {
  id: "budget-1",
  year: 2026,
  month: 12,
  total_income_target: 0,
  total_expense_target: 2400,
  total_actual_income: 0,
  total_actual_expense: 2250,
  items: [
    { category_id: "cat-groceries", planned_amount: 600, actual_amount: 450, remaining_amount: 150 },
    { category_id: "cat-rent", planned_amount: 1800, actual_amount: 1800, remaining_amount: 0 },
  ],
};

const renderView = () =>
  render(
    <ThemeProvider defaultTheme="folio-emerald" defaultMode="dark">
      <BudgetingView categories={[groceries, rent]} />
    </ThemeProvider>
  );

describe("Budget states and accessibility", () => {
  let alertSpy: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    mockViewport("desktop");
    alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    vi.spyOn(api, "getBudget").mockResolvedValue(budget);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("says it is loading while the budget is on its way", async () => {
    vi.spyOn(api, "getBudget").mockReturnValue(new Promise(() => {}));
    renderView();
    expect(screen.getByText("Loading budget…")).toBeDefined();
    expect(document.querySelector("section[aria-busy='true']")).not.toBeNull();
  });

  it("shows a failed load with a Retry that fetches again", async () => {
    const get = vi.spyOn(api, "getBudget").mockRejectedValueOnce(new Error("boom")).mockResolvedValue(budget);
    renderView();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load the budget");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("explains an empty budget and offers the first action", async () => {
    vi.spyOn(api, "getBudget").mockResolvedValue({ ...budget, items: [] });
    renderView();
    expect(await screen.findByText(/No budget set up for/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add your first category" }));
    expect(screen.getByRole("dialog", { name: "Add category to budget" })).toBeDefined();
  });

  it("says when filters hide everything and clears them", async () => {
    renderView();
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    fireEvent.change(screen.getByRole("textbox", { name: "Filter categories" }), { target: { value: "zzz" } });
    expect(screen.getByText("No categories match these filters")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
  });

  it("describes the chart with the month's real figures", async () => {
    renderView();
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    const labels = screen.getAllByTestId("mock-chart").map((c) => c.getAttribute("aria-label") ?? "");
    const bars = labels.find((l) => l.startsWith("Spending against target by category"))!;
    expect(bars).toContain("Rent $1,800 of $1,800");
    expect(bars).toContain("Groceries $450 of $600");
    expect(labels.some((l) => l.includes("$2,250 of $2,400"))).toBe(true);
  });

  it("shows a failed save inline and never calls alert", async () => {
    vi.spyOn(api, "upsertBudgetItem").mockRejectedValue(new Error("nope"));
    renderView();
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Edit the Groceries target/ }));
    fireEvent.change(screen.getByLabelText("Monthly target for Groceries"), { target: { value: "700" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the Groceries target" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't save the target.");
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("disables Save while saving, so it cannot be submitted twice", async () => {
    const upsert = vi.spyOn(api, "upsertBudgetItem").mockReturnValue(new Promise(() => {}));
    renderView();
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Edit the Groceries target/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save the Groceries target" }));
    const saving = (await screen.findByRole("button", { name: "Saving…" })) as HTMLButtonElement;
    expect(saving.disabled).toBe(true);
    fireEvent.click(saving);
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("names what a removal deletes and reports a failure inline", async () => {
    vi.spyOn(api, "deleteBudgetItem").mockRejectedValue(new Error("nope"));
    renderView();
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Remove the Groceries budget" }));
    const dialog = screen.getByRole("dialog", { name: "Remove the Groceries budget?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove budget" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Couldn't remove the budget.");
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("titles the page and restores the old title on leaving", async () => {
    document.title = "Before";
    const { unmount } = renderView();
    expect(document.title).toBe("Budget · Folio");
    expect(screen.getByRole("heading", { level: 1, name: "Budget" })).toBeDefined();
    unmount();
    expect(document.title).toBe("Before");
  });
});

describe("Budget month and category details", () => {
  beforeEach(() => {
    mockViewport("desktop");
    vi.useFakeTimers({ now: new Date(2026, 11, 15), toFake: ["Date"] });
    vi.spyOn(api, "getBudget").mockResolvedValue(budget);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const monthBudget = (month: number, name: string): Budget => ({
    ...budget,
    id: `budget-${month}`,
    month,
    items: [{ category_id: name, planned_amount: 100, actual_amount: 10, remaining_amount: 90 }],
  });
  const rows = () => document.querySelector("table")?.textContent ?? "";

  it("clears the old month at once and drops its late reply", async () => {
    renderView();
    await waitFor(() => expect(rows()).toContain("Rent"));
    const replies = new Map<number, (b: Budget) => void>();
    vi.mocked(api.getBudget).mockImplementation((_y, m) => new Promise((r) => replies.set(m!, r)));

    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(rows()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await act(async () => replies.get(10)!(monthBudget(10, "cat-rent")));
    await act(async () => replies.get(11)!(monthBudget(11, "cat-groceries")));
    expect(rows()).toContain("Rent");
    expect(rows()).not.toContain("Groceries");
  });

  it("does not bring a month back when a save there finishes after moving on", async () => {
    let finish: () => void = () => {};
    vi.spyOn(api, "upsertBudgetItem").mockReturnValue(new Promise((r) => (finish = () => r({} as never))));
    renderView();
    await waitFor(() => expect(rows()).toContain("Groceries"));
    fireEvent.click(screen.getByRole("button", { name: /Edit the Groceries target/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save the Groceries target" }));
    vi.mocked(api.getBudget).mockResolvedValue(monthBudget(11, "cat-rent"));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(rows()).toContain("Rent"));
    await act(async () => finish());
    expect(vi.mocked(api.getBudget).mock.calls.at(-1)).toEqual([2026, 11]);
  });

  it("names currencies left out of the figures", async () => {
    vi.mocked(api.getBudget).mockResolvedValue({ ...budget, unconverted_currencies: ["USD"] });
    renderView();
    expect(await screen.findByText("Not included: amounts in USD (no exchange rate yet).")).toBeDefined();
  });

  const purchase = (id: string, amount: number, split = amount): Transaction => ({
    id,
    account_id: "acc-1",
    transaction_date: "2026-12-05T00:00:00",
    raw_payee: `SHOP ${id}`,
    amount,
    currency: "CAD",
    status: "CLEARED",
    created_at: "2026-12-05T00:00:00Z",
    updated_at: "2026-12-05T00:00:00Z",
    splits: [
      { category_id: "cat-groceries", amount: split },
      ...(split === amount ? [] : [{ category_id: "cat-rent", amount: amount - split }]),
    ],
  });

  it("lists every transaction, with the category's share of a split and refunds as refunds", async () => {
    const all = [
      purchase("whole", -20),
      purchase("part", -100, -30),
      purchase("back", 15),
      ...Array.from({ length: 220 }, (_, i) => purchase(`n${i}`, -1)),
    ];
    const get = vi.spyOn(api, "getTransactions").mockImplementation(async (params) => {
      const { page = 1, page_size = 50 } = params!;
      return { items: all.slice((page - 1) * page_size, page * page_size), total: all.length, page, page_size };
    });
    renderView();
    await waitFor(() => expect(rows()).toContain("Groceries"));
    fireEvent.click(screen.getByRole("button", { name: /transactions.*Groceries|Groceries.*transactions/i }));
    const dialog = await screen.findByRole("dialog", { name: /transactions/ });
    expect(await within(dialog).findByText("223")).toBeDefined();
    expect(get.mock.calls[0][0]).toMatchObject({ start_date: "2026-12-01", end_date: "2026-12-31T23:59:59" });

    const row = (id: string) => within(dialog).getByText(`SHOP ${id}`, { selector: ".text-main" }).closest("li")!;
    expect(row("whole").querySelector(".money")!.textContent).toBe("$20.00");
    expect(row("part").querySelector(".money")!.textContent).toBe("$30.00");
    expect(row("part").textContent).toContain("Part of $100.00");
    expect(row("back").querySelector(".money")!.textContent).toBe("+$15.00");
    expect(row("back").textContent).toContain("Refund");
  });

  it("leaves out linked transfers, as the category's total does", async () => {
    const all = [
      purchase("spent", -20),
      { ...purchase("moved", -500), transfer_transaction_id: "other-side" },
    ];
    vi.spyOn(api, "getTransactions").mockResolvedValue({ items: all, total: 2, page: 1, page_size: 200 });
    renderView();
    await waitFor(() => expect(rows()).toContain("Groceries"));
    fireEvent.click(screen.getByRole("button", { name: /transactions.*Groceries|Groceries.*transactions/i }));
    const dialog = await screen.findByRole("dialog", { name: /transactions/ });
    expect(await within(dialog).findByText("SHOP spent", { selector: ".text-main" })).toBeDefined();
    expect(within(dialog).queryByText("SHOP moved", { selector: ".text-main" })).toBeNull();
  });
});

describe("A month that carries its targets", () => {
  beforeEach(() => {
    mockViewport("desktop");
    vi.useFakeTimers({ now: new Date(2026, 11, 15), toFake: ["Date"] });
    vi.spyOn(api, "getBudget").mockResolvedValue({ ...budget, carried_from_year: 2026, carried_from_month: 10 });
  });
  afterEach(() => {
    clearSession();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("tells an editor where the targets came from and that a change saves them", async () => {
    renderView();
    expect(await screen.findByText("Carried from October 2026. Changing a target saves this month.")).toBeDefined();
  });

  it("tells a viewer only where they came from", async () => {
    setSession({ user_key: "k", role: "VIEWER", can_edit: false, is_owner: false, can_manage_people: false }, []);
    renderView();
    expect(await screen.findByText("Carried from October 2026.")).toBeDefined();
    expect(screen.queryByText(/saves this month/)).toBeNull();
  });

  it.each(["table", "cards"])("offers a viewer nothing to change in the %s", async (view) => {
    setSession({ user_key: "k", role: "VIEWER", can_edit: false, is_owner: false, can_manage_people: false }, []);
    renderView();
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    if (view === "cards") {
      fireEvent.click(screen.getByRole("button", { name: /card/i }));
      await waitFor(() => expect(document.querySelector("table")).toBeNull());
    }
    expect(screen.getAllByRole("button", { name: /^View .* transactions$/ }).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("button", { name: /^(Edit the|Remove the|Roll over)/ })).toEqual([]);
  });

  it("says nothing for a saved month", async () => {
    vi.mocked(api.getBudget).mockResolvedValue(budget);
    renderView();
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    expect(screen.queryByText(/Carried from/)).toBeNull();
  });

  it("shows how far through the month it is, past, current and future", async () => {
    renderView();
    await waitFor(() => expect(document.querySelector("table")).not.toBeNull());
    expect(screen.getByText("Day 15 of 31 · 48%")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText("Not started · 0%")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText("Day 30 of 30 · 100%")).toBeDefined();
  });
});

describe("Budget views in the address", () => {
  beforeEach(() => {
    sessionStorage.clear();
    window.history.replaceState(null, "", "/?view=budgeting");
    mockViewport("desktop");
    vi.spyOn(api, "getBudget").mockResolvedValue(budget);
    vi.spyOn(api, "getBills").mockResolvedValue({
      items: [],
      monthly_total: 0,
      yearly_total: 0,
      currency: "CAD",
      unconverted_currencies: [],
    });
  });
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const tab = (name: string) =>
    within(screen.getByRole("group", { name: "Budget view" })).getByRole("button", { name });
  const pressed = (name: string) => tab(name).getAttribute("aria-pressed") === "true";

  it("starts on the envelopes and names the section it changes to", async () => {
    renderView();
    expect(pressed("Monthly envelopes")).toBe(true);
    fireEvent.click(tab("Bills"));
    expect(window.location.search).toBe("?view=budgeting&section=bills");
    expect(await screen.findByRole("heading", { level: 1, name: "Bills" })).toBeDefined();
    expect(pressed("Bills")).toBe(true);
    fireEvent.click(tab("Cash flow forecast"));
    expect(window.location.search).toBe("?view=budgeting&section=forecast");
    fireEvent.click(tab("Monthly envelopes"));
    expect(window.location.search).toBe("?view=budgeting");
  });

  it("opens the section a link names and follows Back", async () => {
    window.history.replaceState(null, "", "/?view=budgeting&section=bills");
    renderView();
    expect(await screen.findByRole("heading", { level: 1, name: "Bills" })).toBeDefined();
    act(() => {
      window.history.replaceState(null, "", "/?view=budgeting");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(pressed("Monthly envelopes")).toBe(true);
  });
});
