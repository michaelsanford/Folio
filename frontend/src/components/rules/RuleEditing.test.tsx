import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { RulesManagerView } from "./RulesManagerView";
import { api, ApiError } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import type { Account, CategorizationRule, Category } from "../../types";

const category = (id: string, name: string): Category => ({
  id,
  name,
  slug: id,
  color: "green",
  icon: "coffee",
  type: "EXPENSE",
  is_budgeted: true,
  is_rollover: false,
  sort_order: 0,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});
const categories = [category("dining", "Dining"), category("groceries", "Groceries")];
const accounts = [{ id: "acc-1", name: "Visa", type: "CREDIT_CARD" } as Account];
const rule: CategorizationRule = {
  id: "rule-1",
  category_id: "groceries",
  pattern: "METRO",
  pattern_type: "STARTS_WITH",
  priority: 3,
  normalized_payee_override: "Metro",
  target_account_id: "someone-elses",
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

describe("editing rules", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?view=rules");
    mockViewport("desktop");
    vi.spyOn(api, "getRules").mockResolvedValue([rule]);
    vi.spyOn(api.classification, "getStatus").mockRejectedValue(new Error("off"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const open = async () => {
    render(<RulesManagerView categories={categories} accounts={accounts} />);
    const edit = await screen.findByRole("button", { name: "Edit rule METRO" });
    edit.focus();
    fireEvent.click(edit);
    return screen.getByRole("dialog", { name: "Edit rule" });
  };

  it("prefills the form and leaves a limit to an unseen account alone", async () => {
    const update = vi.spyOn(api, "updateRule").mockResolvedValue({ ...rule, pattern: "METRO PLUS" });
    const dialog = await open();
    const value = (label: RegExp) => (within(dialog).getByLabelText(label) as HTMLInputElement).value;
    expect(value(/Pattern/)).toBe("METRO");
    expect(value(/Match type/)).toBe("STARTS_WITH");
    expect(value(/Priority/)).toBe("3");
    expect(value(/Payee override/)).toBe("Metro");
    expect(within(dialog).getByRole("button", { name: /Category/ }).textContent).toContain("Groceries");
    expect(value(/Only for one account/)).toBe("hidden");
    expect(dialog.innerHTML).not.toContain("someone-elses");
    expect(dialog.textContent).toContain("from now on");

    fireEvent.change(within(dialog).getByLabelText(/Pattern/), { target: { value: "METRO PLUS" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(update).toHaveBeenCalledWith("rule-1", {
      category_id: "groceries",
      pattern: "METRO PLUS",
      pattern_type: "STARTS_WITH",
      priority: 3,
      normalized_payee_override: "Metro",
    });
  });

  it("can lift the account limit", async () => {
    const update = vi.spyOn(api, "updateRule").mockResolvedValue(rule);
    const dialog = await open();
    fireEvent.change(within(dialog).getByLabelText(/Only for one account/), { target: { value: "" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ target_account_id: null });
  });

  it.each([
    ["A rule with that pattern and match type already exists.", 409],
    ["Invalid regular expression.", 422],
  ])("shows %s and keeps what was typed", async (message, status) => {
    vi.spyOn(api, "updateRule").mockRejectedValue(new ApiError(message, status));
    const dialog = await open();
    fireEvent.change(within(dialog).getByLabelText(/Pattern/), { target: { value: "(" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(message);
    expect((within(dialog).getByLabelText(/Pattern/) as HTMLInputElement).value).toBe("(");
  });

  it("turns a rule off and says so", async () => {
    const update = vi.spyOn(api, "updateRule").mockResolvedValue({ ...rule, is_active: false });
    render(<RulesManagerView categories={categories} accounts={accounts} />);
    const toggle = await screen.findByRole("switch", { name: "Use rule METRO" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(update).toHaveBeenCalledWith("rule-1", { is_active: false }));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(toggle.textContent).toContain("Off");
  });

  it("puts the switch back and reports a failed change", async () => {
    vi.spyOn(api, "updateRule").mockRejectedValue(new ApiError("Server is down.", 500));
    render(<RulesManagerView categories={categories} accounts={accounts} />);
    const toggle = await screen.findByRole("switch", { name: "Use rule METRO" });
    fireEvent.click(toggle);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't turn the rule for METRO off. Server is down.");
    expect(toggle.getAttribute("aria-checked")).toBe("true");
  });

  it("offers the switch and editing from the phone sheet", async () => {
    mockViewport("phone");
    vi.spyOn(api, "updateRule").mockResolvedValue({ ...rule, is_active: false });
    render(<RulesManagerView categories={categories} accounts={accounts} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rule METRO, details and actions" }));
    const sheet = screen.getByRole("dialog", { name: "METRO" });
    expect(sheet.textContent).toContain("Only for an account you can't see");
    fireEvent.click(within(sheet).getByRole("switch", { name: "Use rule METRO" }));
    await waitFor(() => expect(within(sheet).getByRole("switch").getAttribute("aria-checked")).toBe("false"));
    fireEvent.click(within(sheet).getByRole("button", { name: "Edit rule" }));
    expect(screen.getByRole("dialog", { name: "Edit rule" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Rule METRO, off, details and actions" })).toBeDefined();
  });
});
