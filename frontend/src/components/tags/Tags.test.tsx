import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { LedgerWorkspace } from "../ledger/LedgerWorkspace";
import { TagsSection } from "./TagsSection";
import { api, ApiError } from "../../services/api";
import type { Account, Tag, Transaction } from "../../types";
import { mockViewport } from "../../test/viewport";
import { clearSession, setSession } from "../../utils/session";
import { navigate } from "../../utils/route";

const accounts = [{ id: "acc-1", name: "Chequing", type: "CHECKING", currency: "CAD", is_active: true } as Account];
const tag = (id: string, name: string, n = 2): Tag => ({ id, name, color: "teal", transaction_count: n });
const trip = tag("t-trip", "Trip");
const tax = tag("t-tax", "Tax claim", 1);

const txn = (id: string, patch: Partial<Transaction> = {}): Transaction => ({
  id,
  account_id: "acc-1",
  transaction_date: "2026-03-10T00:00:00Z",
  raw_payee: "Metro",
  amount: -50,
  currency: "CAD",
  status: "CLEARED",
  created_at: "2026-03-10T00:00:00Z",
  updated_at: "2026-03-10T00:00:00Z",
  splits: [],
  ...patch,
});
const tagged = txn("txn-1", { tags: [{ id: "t-trip", name: "Trip", color: "teal" }], receipt_count: 2 });

const mockList = (items = [tagged]) =>
  vi.spyOn(api, "getTransactions").mockResolvedValue({ items, total: items.length, page: 1, page_size: 50 });
const renderLedger = () => render(<LedgerWorkspace accounts={accounts} categories={[]} onDataModified={vi.fn()} />);

const openEdit = async () => {
  await screen.findByText("Metro");
  fireEvent.click(screen.getByRole("button", { name: "Edit Metro" }));
  return screen.getByRole("dialog", { name: "Edit transaction" });
};
const field = (within_: HTMLElement) => within(within_).getByRole<HTMLInputElement>("combobox", { name: "Tags" });
const save = (dialog: HTMLElement) => fireEvent.submit(dialog.querySelector("form")!);
const viewer = () => setSession({ can_edit: false, role: "VIEWER" } as never, [], null, false);

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  navigate("ledger");
  mockViewport("desktop");
  vi.spyOn(api, "getTags").mockResolvedValue([trip, tax]);
  vi.spyOn(api, "getReceipts").mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearSession();
});

describe("the tag field", () => {
  it("finds a tag by typing, with the keyboard, and saves its id", async () => {
    mockList();
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue(tagged);
    renderLedger();
    const dialog = await openEdit();
    const input = field(dialog);

    fireEvent.change(input, { target: { value: "tax" } });
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const option = within(dialog).getByRole("option", { name: "Tax claim" });
    expect(input.getAttribute("aria-activedescendant")).toBe(option.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(update).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("button", { name: "Remove tag Tax claim" })).toBeDefined();

    save(dialog);
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1].tag_ids).toEqual(["t-trip", "t-tax"]);
  });

  it("creates a tag, and keeps what else was typed", async () => {
    mockList();
    const create = vi.spyOn(api, "createTag").mockResolvedValue(tag("t-new", "Cottage", 0));
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue(tagged);
    renderLedger();
    const dialog = await openEdit();
    fireEvent.change(within(dialog).getByLabelText("Notes (optional)"), { target: { value: "dock" } });
    fireEvent.change(field(dialog), { target: { value: "Cottage" } });
    fireEvent.click(within(dialog).getByRole("option", { name: 'Create "Cottage"' }));
    await within(dialog).findByRole("button", { name: "Remove tag Cottage" });
    expect(create).toHaveBeenCalledWith({ name: "Cottage" });
    save(dialog);
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ notes: "dock", tag_ids: ["t-trip", "t-new"] });
  });

  it("uses the tag already there when the name clashes", async () => {
    mockList();
    const clash = new ApiError("That tag exists.", 409, "tag_exists");
    clash.detail = { code: "tag_exists", tag_id: "t-other" };
    vi.spyOn(api, "createTag").mockRejectedValue(clash);
    renderLedger();
    const dialog = await openEdit();
    vi.mocked(api.getTags).mockResolvedValue([trip, tax, tag("t-other", "Reno", 0)]);
    fireEvent.change(field(dialog), { target: { value: "Reno" } });
    fireEvent.keyDown(field(dialog), { key: "Enter" });
    await within(dialog).findByRole("button", { name: "Remove tag Reno" });
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("removes a chip, sending an empty list, and leaves tags out when untouched", async () => {
    mockList();
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue(tagged);
    renderLedger();
    let dialog = await openEdit();
    save(dialog);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect("tag_ids" in update.mock.calls[0][1]).toBe(false);

    dialog = await openEdit();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove tag Trip" }));
    expect(document.activeElement).toBe(field(dialog));
    save(dialog);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1][1].tag_ids).toEqual([]);
  });

  it("blocks the save while a typed name isn't a tag yet", async () => {
    mockList();
    renderLedger();
    const input = field(await openEdit());
    fireEvent.change(input, { target: { value: "Tri" } });
    expect(input.validationMessage).toContain("Choose this tag from the list or create it");
    fireEvent.change(input, { target: { value: "" } });
    expect(input.checkValidity()).toBe(true);
  });

  it("closes its list on Escape without closing the dialog", async () => {
    mockList();
    renderLedger();
    const dialog = await openEdit();
    fireEvent.keyDown(field(dialog), { key: "ArrowDown" });
    expect(within(dialog).getByRole("listbox", { name: "Tags" })).toBeDefined();
    expect(fireEvent.keyDown(field(dialog), { key: "Escape" })).toBe(false);
    expect(within(dialog).queryByRole("listbox", { name: "Tags" })).toBeNull();
  });
});

describe("ledger rows", () => {
  it.each(["desktop", "phone"] as const)("shows tags and the receipt count on %s", async (size) => {
    mockViewport(size);
    mockList();
    renderLedger();
    await screen.findByText("Metro");
    const row = screen.getByText("Metro").closest(size === "phone" ? "li" : "tr")!;
    expect(within(row as HTMLElement).getByText("Trip")).toBeDefined();
    expect(within(row as HTMLElement).getByRole("img", { name: "2 receipts" })).toBeDefined();
  });

  it("filters by tag, keeping its id in the address", async () => {
    const list = mockList();
    renderLedger();
    const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Tag" });
    fireEvent.change(select, { target: { value: "t-tax" } });
    await waitFor(() => expect(list.mock.calls.at(-1)![0]).toMatchObject({ tag_id: "t-tax" }));
    expect(window.location.search).toBe("?view=ledger&tag=t-tax");
  });

  it("offers to clear a tag that no longer exists", async () => {
    mockList([]);
    navigate("ledger", { tag: "gone" });
    renderLedger();
    fireEvent.click(await screen.findByRole("button", { name: "Remove filter: Unknown tag" }));
    expect(window.location.search).toBe("?view=ledger");
  });

  it("adds and removes tags in bulk, without needing a category", async () => {
    mockList();
    const batch = vi.spyOn(api, "batchCategorize").mockResolvedValue({ updated_count: 1 });
    renderLedger();
    await screen.findByText("Metro");
    fireEvent.click(screen.getByRole("button", { name: "Bulk edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    for (const [label, name] of [["Add tags", "Tax claim"], ["Remove tags", "Trip"]]) {
      fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value: name } });
      fireEvent.click(within(screen.getByRole("listbox", { name: label })).getByRole("option", { name }));
    }
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(batch).toHaveBeenCalled());
    expect(batch.mock.calls[0][0]).toMatchObject({
      transaction_ids: ["txn-1"],
      add_tag_ids: ["t-tax"],
      remove_tag_ids: ["t-trip"],
      create_rule: false,
    });
    expect(batch.mock.calls[0][0].category_id).toBeUndefined();
  });

  it("shows a viewer tags and receipts, with nothing to change them", async () => {
    viewer();
    mockList();
    vi.mocked(api.getReceipts).mockResolvedValue([
      { id: "r1", transaction_id: "txn-1", filename: "slip.pdf", content_type: "application/pdf", size_bytes: 2048, created_at: "" },
    ]);
    renderLedger();
    await screen.findByText("Metro");
    expect(screen.getByText("Trip", { selector: "span span" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Bulk edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Metro" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View receipts for Metro" }));
    const dialog = screen.getByRole("dialog", { name: "Metro" });
    await within(dialog).findByRole("button", { name: "View slip.pdf" });
    expect(within(dialog).queryByRole("button", { name: /Add receipt|Delete/ })).toBeNull();
    expect(within(dialog).queryByRole("combobox")).toBeNull();
  });

  it("offers no way to delete a transaction", async () => {
    mockList();
    renderLedger();
    await openEdit();
    expect(screen.queryByRole("button", { name: /delete transaction|delete metro|delete selected/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Bulk edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  });
});

describe("managing tags", () => {
  const load = () => render(<TagsSection />);

  it("lists tags with the count this person can see", async () => {
    load();
    expect(await screen.findByText("1 transaction you can see")).toBeDefined();
    expect(screen.getByText("2 transactions you can see")).toBeDefined();
    expect(screen.getByText("Everyone in the household can see tag names.")).toBeDefined();
  });

  it("creates a tag with a colour, and shows a name clash", async () => {
    const create = vi
      .spyOn(api, "createTag")
      .mockRejectedValueOnce(new ApiError("A tag called Trip already exists.", 409, "tag_exists"))
      .mockResolvedValue(tag("t-new", "Cottage", 0));
    load();
    fireEvent.click(screen.getByRole("button", { name: "Add tag" }));
    const dialog = screen.getByRole("dialog", { name: "Add tag" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "trip" } });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Plum" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add tag" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("already exists");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Cottage" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add tag" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(create).toHaveBeenLastCalledWith({ name: "Cottage", color: "plum" });
  });

  it("renames and recolours", async () => {
    const update = vi.spyOn(api, "updateTag").mockResolvedValue(trip);
    load();
    fireEvent.click(await screen.findByRole("button", { name: "Edit tag Trip" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Holiday" } });
    fireEvent.click(screen.getByRole("radio", { name: "Blue" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("t-trip", { name: "Holiday", color: "blue" }));
  });

  it("deletes after a question that claims no complete count, then keeps focus", async () => {
    const remove = vi.spyOn(api, "deleteTag").mockResolvedValue(undefined);
    vi.mocked(api.getTags).mockResolvedValueOnce([trip, tax]).mockResolvedValue([tax]);
    load();
    fireEvent.click(await screen.findByRole("button", { name: "Delete tag Trip" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Trip?" });
    expect(dialog.textContent).toContain("every transaction that has it");
    expect(dialog.textContent).not.toMatch(/\d/);
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete tag" }));
    await waitFor(() => expect(screen.queryByText("Trip")).toBeNull());
    expect(remove).toHaveBeenCalledWith("t-trip");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add tag" })));
  });

  it("gives a viewer the list only", async () => {
    viewer();
    load();
    await screen.findByText("Trip");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
