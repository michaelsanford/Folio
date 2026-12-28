import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RulesManagerView } from "../rules/RulesManagerView";
import { api, ApiError } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import type { Category, CategoryMergePreview, CategoryType, CategoryUsage } from "../../types";

const category = (id: string, name: string, type: CategoryType = "EXPENSE"): Category => ({
  id,
  name,
  slug: id,
  color: "green",
  icon: "coffee",
  type,
  is_budgeted: type === "EXPENSE",
  is_rollover: false,
  sort_order: 0,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});
const categories = [
  category("treats", "Treats"),
  category("dining", "Dining"),
  category("salary", "Salary", "INCOME"),
];
const NOTE = "Counts cover only what you can see.";
const usage: CategoryUsage = {
  transactions: 3,
  categorization_rules: 0,
  budget_lines: 2,
  bills: 2,
  goals: 0,
  blocked_by_closed_year: null,
  built_in: false,
  note: NOTE,
};
const summary = (c: Category) => ({ id: c.id, name: c.name, is_budgeted: true, is_rollover: false });
const preview: CategoryMergePreview = {
  ...usage,
  categorization_rules: 1,
  budget_lines_combined: 1,
  source: summary(categories[0]),
  target: summary(categories[1]),
};

describe("Categories section", () => {
  const onDataModified = vi.fn();

  beforeEach(() => {
    window.history.replaceState(null, "", "/?view=rules&section=categories");
    mockViewport("desktop");
    onDataModified.mockClear();
    vi.spyOn(api, "getRules").mockResolvedValue([]);
    vi.spyOn(api.classification, "getStatus").mockRejectedValue(new Error("off"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const show = () => render(<RulesManagerView categories={categories} onDataModified={onDataModified} accounts={[]} />);

  it("opens from the address, grouped by type, and follows Back", async () => {
    vi.spyOn(api, "getAccounts").mockResolvedValue([]);
    window.history.replaceState(null, "", "/?view=rules");
    show();
    expect(screen.queryByRole("heading", { name: "Income" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Categories/ }));
    expect(window.location.search).toBe("?view=rules&section=categories");
    const expense = screen.getByRole("region", { name: "Expense categories" });
    expect(within(expense).getByText("Treats")).toBeDefined();
    expect(within(expense).getAllByText("Budgeted")).toHaveLength(2);
    // Only spending has a budget.
    expect(within(screen.getByRole("region", { name: "Income categories" })).queryByText(/budgeted/i)).toBeNull();

    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Income" })).toBeNull());
  });

  it("adds an income category and refreshes", async () => {
    vi.spyOn(api, "getAccounts").mockResolvedValue([]);
    const create = vi.spyOn(api, "createCategory").mockResolvedValue(category("tips", "Tips", "INCOME"));
    show();
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));
    const dialog = screen.getByRole("dialog", { name: "Add category" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Tips" } });
    fireEvent.change(within(dialog).getByLabelText("Type"), { target: { value: "INCOME" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add category" }));
    await waitFor(() => expect(onDataModified).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: "Tips", type: "INCOME" }));
    expect(api.getRules).toHaveBeenCalledTimes(2);
  });

  it("previews a delete, then deletes, refreshes and keeps focus on the page", async () => {
    vi.spyOn(api, "getAccounts").mockResolvedValue([]);
    vi.spyOn(api, "getCategoryUsage").mockResolvedValue({ ...usage, built_in: true });
    const del = vi.spyOn(api, "deleteCategory").mockResolvedValue(undefined as never);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Delete category Treats" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Treats?" });
    await within(dialog).findByText("3 transactions will become uncategorized");
    expect(within(dialog).getByText("2 budget lines will be deleted")).toBeDefined();
    expect(within(dialog).getByText("2 bills will have no category")).toBeDefined();
    expect(dialog.textContent).not.toMatch(/0 rules|0 goals/);
    expect(dialog.textContent).toContain(NOTE);
    expect(dialog.textContent).toContain("built-in");
    expect(dialog.textContent).toContain("can't be undone");
    expect(del).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete Treats" }));
    await waitFor(() => expect(onDataModified).toHaveBeenCalled());
    expect(del).toHaveBeenCalledWith("treats");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add category" }));
  });

  it("says when nothing uses it, and blocks a closed year", async () => {
    vi.spyOn(api, "getAccounts").mockResolvedValue([]);
    vi.spyOn(api, "getCategoryUsage").mockResolvedValue({
      ...usage,
      transactions: 0,
      budget_lines: 0,
      bills: 0,
      blocked_by_closed_year: 2024,
    });
    show();
    fireEvent.click(screen.getByRole("button", { name: "Delete category Treats" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Treats?" });
    await within(dialog).findByText("Nothing you can see uses it.");
    expect(within(dialog).getByRole("alert").textContent).toContain("through 2024 are closed");
    expect((within(dialog).getByRole("button", { name: "Delete Treats" }) as HTMLButtonElement).disabled).toBe(true);
  });

  const chooseTarget = () => {
    fireEvent.click(screen.getByRole("button", { name: "Merge category Treats" }));
    const dialog = screen.getByRole("dialog", { name: "Merge Treats" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Merge into/ }));
    // Only the same type is offered, and not itself.
    expect(within(dialog).getAllByRole("option")).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("option", { name: /Dining/ }));
    return dialog;
  };

  it("previews a merge, then merges and refreshes", async () => {
    vi.spyOn(api, "getAccounts").mockResolvedValue([]);
    const look = vi.spyOn(api, "previewCategoryMerge").mockResolvedValue(preview);
    const merge = vi.spyOn(api, "mergeCategory").mockResolvedValue(categories[1]);
    show();
    const dialog = chooseTarget();
    await within(dialog).findByText("3 transactions will move to Dining");
    expect(look).toHaveBeenCalledWith("treats", "dining");
    expect(within(dialog).getByText("1 rule will move to Dining")).toBeDefined();
    expect(within(dialog).getByText("2 bills will move to Dining")).toBeDefined();
    expect(dialog.textContent).toContain("amounts will be added together");
    expect(dialog.textContent).toContain(NOTE);
    expect(merge).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Merge Treats into Dining" }));
    await waitFor(() => expect(onDataModified).toHaveBeenCalled());
    expect(merge).toHaveBeenCalledWith("treats", "dining");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("disables a merge a closed year blocks, and reports one the server refuses", async () => {
    vi.spyOn(api, "getAccounts").mockResolvedValue([]);
    const look = vi.spyOn(api, "previewCategoryMerge").mockResolvedValue({ ...preview, blocked_by_closed_year: 2024 });
    show();
    const dialog = chooseTarget();
    await within(dialog).findByText(/can't be merged/);
    const confirm = within(dialog).getByRole("button", { name: "Merge Treats into Dining" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    cleanup();

    // A closed-year transaction in an account this person can't see.
    look.mockResolvedValue(preview);
    vi.spyOn(api, "mergeCategory").mockRejectedValue(new ApiError("Transactions through 2024 are closed.", 409));
    show();
    const again = chooseTarget();
    await within(again).findByText("3 transactions will move to Dining");
    fireEvent.click(within(again).getByRole("button", { name: "Merge Treats into Dining" }));
    expect((await within(again).findByRole("alert")).textContent).toContain("Transactions through 2024 are closed.");
    expect(onDataModified).not.toHaveBeenCalled();
  });

  it("opens a sheet with the actions on a phone", () => {
    vi.spyOn(api, "getAccounts").mockResolvedValue([]);
    mockViewport("phone");
    show();
    fireEvent.click(screen.getByRole("button", { name: "Category Treats, details and actions" }));
    const sheet = screen.getByRole("dialog", { name: "Treats" });
    fireEvent.click(within(sheet).getByRole("button", { name: "Edit category" }));
    expect(screen.getByRole("dialog", { name: "Edit category" })).toBeDefined();
  });
});
