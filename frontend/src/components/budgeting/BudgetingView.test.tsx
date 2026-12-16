import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { BudgetingView } from "./BudgetingView";
import { ThemeProvider } from "../../context/ThemeContext";
import { api } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import type { Budget, Category } from "../../types";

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
