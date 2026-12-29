import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { LedgerWorkspace, editStaysInPlace } from "./LedgerWorkspace";
import { presetRange, readFilters, readSort, toQuery } from "./ledgerFilters";
import { api, ApiError } from "../../services/api";
import type { Account, Category, Transaction } from "../../types";
import { mockViewport } from "../../test/viewport";
import { clearSession, setSession } from "../../utils/session";
import { navigate } from "../../utils/route";

const account = (id: string, name: string): Account => ({
  id,
  name,
  type: "CHECKING",
  currency: "CAD",
  current_balance: 0,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});
const accounts = [account("acc-1", "Chequing"), account("acc-2", "Visa")];
const categories = [{ id: "cat-1", name: "Groceries", icon: "shopping-cart", color: "green" } as Category];

const txn = (id: string, patch: Partial<Transaction> = {}): Transaction => ({
  id,
  account_id: "acc-1",
  transaction_date: "2026-03-10T00:00:00Z",
  raw_payee: "Payment sent",
  amount: -50,
  currency: "CAD",
  status: "CLEARED",
  created_at: "2026-03-10T00:00:00Z",
  updated_at: "2026-03-10T00:00:00Z",
  splits: [],
  ...patch,
});
const other = txn("txn-2", { account_id: "acc-2", raw_payee: "Payment received", amount: 50 });

const page = (items: Transaction[], total = items.length) => ({ items, total, page: 1, page_size: 50 });
const mockList = (items = [txn("txn-1")], total?: number) =>
  vi.spyOn(api, "getTransactions").mockResolvedValue(page(items, total));

const address = () => window.location.pathname + window.location.search;
const open = (params: Parameters<typeof navigate>[1] = {}) => {
  navigate("ledger", params);
  return render(<LedgerWorkspace accounts={accounts} categories={categories} onDataModified={vi.fn()} />);
};
const lastQuery = (list: ReturnType<typeof mockList>) => list.mock.calls.at(-1)![0]!;
/** What the browser does on Back: the old entry, then popstate. */
const goBackTo = (state: unknown, url: string) =>
  act(() => {
    window.history.replaceState(state, "", url);
    window.dispatchEvent(new PopStateEvent("popstate", { state }));
  });
const searchBox = () => screen.getByLabelText<HTMLInputElement>("Search payees, notes, amounts and receipts");
const openPanel = () => {
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
  return screen.getByRole("dialog", { name: "Filter and sort" });
};

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
  mockViewport("desktop");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearSession();
});

beforeEach(() => {
  vi.spyOn(api, "getTags").mockResolvedValue([]);
});

describe("Filters in the address", () => {
  it("opens an address already filtered and sorted, with one request", async () => {
    const list = mockList();
    open({ category: "cat-1", from: "2026-03-01", to: "2026-03-31", sort: "amount", order: "asc" });
    await screen.findByText("Payment sent");
    expect(list).toHaveBeenCalledTimes(1);
    expect(lastQuery(list)).toMatchObject({
      category_id: "cat-1",
      start_date: "2026-03-01",
      end_date: "2026-03-31",
      sort_by: "amount",
      sort_order: "asc",
      page: 1,
    });
  });

  it("writes a choice to the address, and Back and the sidebar undo it", async () => {
    const list = mockList([txn("txn-1")], 120);
    open();
    await screen.findByText("Payment sent");
    const state: unknown = window.history.state;
    navigate("dashboard");
    navigate("ledger");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastQuery(list).page).toBe(2));
    const before = list.mock.calls.length;
    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "acc-2" } });
    await waitFor(() => expect(lastQuery(list)).toMatchObject({ account_id: "acc-2", page: 1 }));
    expect(address()).toBe("/?view=ledger&account=acc-2");
    expect(list.mock.calls.length).toBe(before + 1);

    act(() => navigate("ledger"));
    await waitFor(() => expect(lastQuery(list).account_id).toBeUndefined());

    goBackTo(state, "/?view=ledger&account=acc-1");
    await waitFor(() => expect(lastQuery(list).account_id).toBe("acc-1"));
    expect(screen.getByLabelText<HTMLSelectElement>("Account").value).toBe("acc-1");
  });

  it("keeps typed search and amounts out of the address, and restores them", async () => {
    const list = mockList();
    open();
    await screen.findByText("Payment sent");

    fireEvent.change(searchBox(), { target: { value: "doctor" } });
    expect(searchBox().value).toBe("doctor");
    await waitFor(() => expect(lastQuery(list).search).toBe("doctor"));
    const panel = openPanel();
    fireEvent.change(within(panel).getByLabelText("At least"), { target: { value: "10" } });
    fireEvent.change(within(panel).getByLabelText("At most"), { target: { value: "90" } });
    await waitFor(() => expect(lastQuery(list)).toMatchObject({ search: "doctor", min_size: 10, max_size: 90 }));
    expect(address()).toBe("/?view=ledger");

    fireEvent.click(within(panel).getByRole("button", { name: "Done" }));
    const state: unknown = window.history.state;
    act(() => {
      navigate("dashboard");
      navigate("ledger");
    });
    expect(searchBox().value).toBe("");
    goBackTo(state, "/?view=ledger");
    expect(searchBox().value).toBe("doctor");
    await waitFor(() => expect(lastQuery(list)).toMatchObject({ search: "doctor", min_size: 10, max_size: 90 }));
  });

  it("drops a pending search when the sidebar clears the page", async () => {
    const list = mockList();
    open({ account: "acc-1" });
    await screen.findByText("Payment sent");
    fireEvent.change(searchBox(), { target: { value: "doc" } });
    act(() => navigate("ledger"));
    await new Promise((r) => setTimeout(r, 350));
    expect(searchBox().value).toBe("");
    expect(list.mock.calls.every(([q]) => q!.search === undefined)).toBe(true);
  });

  it("ignores bad dates and sorts", async () => {
    const list = mockList();
    open({ from: "2026-02-30", to: "soon", sort: "colour", order: "sideways" });
    await screen.findByText("Payment sent");
    expect(lastQuery(list)).toMatchObject({ sort_by: "transaction_date", sort_order: "desc" });
    expect(lastQuery(list).start_date).toBeUndefined();
    expect(lastQuery(list).end_date).toBeUndefined();
    expect(screen.queryByRole("list", { name: "Active filters" })).toBeNull();
  });

  it("shows ids that no longer exist, so they can be cleared", async () => {
    const list = mockList([]);
    open({ account: "gone", category: "gone", person: "gone" });
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.getByLabelText<HTMLSelectElement>("Account").value).toBe("gone");
    for (const name of ["Unknown account", "Unknown category", "Unknown person"]) {
      fireEvent.click(screen.getByRole("button", { name: `Remove filter: ${name}` }));
    }
    expect(address()).toBe("/?view=ledger");
  });
});

describe("Filtering and sorting", () => {
  it("sorts from the column headers", async () => {
    const list = mockList();
    open();
    await screen.findByText("Payment sent");
    const header = () => screen.getByRole("columnheader", { name: "Payee" });

    fireEvent.click(within(header()).getByRole("button"));
    await waitFor(() => expect(lastQuery(list)).toMatchObject({ sort_by: "normalized_payee", sort_order: "asc" }));
    expect(header().getAttribute("aria-sort")).toBe("ascending");
    fireEvent.click(within(header()).getByRole("button"));
    await waitFor(() => expect(lastQuery(list).sort_order).toBe("desc"));
    expect(address()).toBe("/?view=ledger&sort=payee&order=desc");
  });

  it("sorts and filters from the panel on a phone", async () => {
    mockViewport("phone");
    const list = mockList();
    open({ category: "cat-1" });
    await screen.findByText("Payment sent");
    const panel = openPanel();

    fireEvent.change(within(panel).getByLabelText("Sort by"), { target: { value: "date:asc" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Last year" }));
    fireEvent.click(within(panel).getByRole("checkbox", { name: "Uncategorized only" }));
    const { from, to } = presetRange("last-year");
    await waitFor(() =>
      expect(lastQuery(list)).toMatchObject({ sort_order: "asc", start_date: from, end_date: to, is_uncategorized: true })
    );
    // A category can't also be uncategorized.
    expect(lastQuery(list).category_id).toBeUndefined();
  });

  it("shows active filters as chips that can be removed or cleared", async () => {
    const list = mockList();
    open({ from: "2026-03-01", uncategorized: "1", min: "10" });
    await screen.findByText("Payment sent");
    const filters = screen.getByRole("button", { name: "Filters, 3 active" });

    fireEvent.click(screen.getByRole("button", { name: "Remove filter: Uncategorized only" }));
    expect(document.activeElement).toBe(filters);
    await waitFor(() => expect(lastQuery(list).is_uncategorized).toBeUndefined());
    expect(lastQuery(list).min_size).toBe(10);

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(lastQuery(list).start_date).toBeUndefined());
    expect(lastQuery(list).min_size).toBeUndefined();
    expect(screen.queryByRole("list", { name: "Active filters" })).toBeNull();
  });

  it("says when From is after To, and offers Clear when nothing matches", async () => {
    const list = mockList([]);
    open({ from: "2026-04-01", to: "2026-03-01" });
    await screen.findByText("No transactions match these filters");
    expect(screen.getByText("The From date is after the To date, so nothing can match.")).toBeDefined();
    const empty = screen.getByText("No transactions match these filters").parentElement!;
    fireEvent.click(within(empty).getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(lastQuery(list).start_date).toBeUndefined());
  });

  it("clears the selection when a filter changes", async () => {
    mockList();
    open();
    await screen.findByText("Payment sent");
    fireEvent.click(screen.getByRole("button", { name: "Bulk edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: /^Select Payment sent/ }));
    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "acc-1" } });
    expect(screen.queryByText("1 selected")).toBeNull();
  });

  it("works out date presets across a year end", () => {
    const today = new Date(2026, 0, 15);
    expect(presetRange("this-month", today)).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    expect(presetRange("last-month", today)).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(presetRange("this-year", today)).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(presetRange("last-year", today)).toEqual({ from: "2025-01-01", to: "2025-12-31" });
  });

  it("reads amounts by size and ignores ones that aren't numbers", () => {
    const query = toQuery(readFilters({ min: "-5", max: "lots" }), readSort({}));
    expect(query.min_size).toBe(5);
    expect(query.max_size).toBeUndefined();
  });

  it("reloads an edited row when the change could move or drop it", () => {
    const before = txn("t", { splits: [{ category_id: null, amount: -50 }] });
    const filters = { categoryId: "", memberId: "", search: "" };
    const categorized = { ...before, splits: [{ category_id: "cat-1", amount: -50 }] };
    expect(editStaysInPlace(before, categorized, filters)).toBe(true);
    expect(editStaysInPlace(before, categorized, { ...filters, uncategorized: true })).toBe(false);
    expect(editStaysInPlace(before, { ...before, amount: -5 }, { ...filters, min: "10" })).toBe(false);
    expect(editStaysInPlace(before, { ...before, amount: -500 }, { ...filters, max: "100" })).toBe(false);
    expect(editStaysInPlace(before, { ...before, amount: -60 }, { ...filters, search: "50" })).toBe(false);
    expect(editStaysInPlace(before, { ...before, amount: -60 }, filters, { key: "amount", order: "asc" })).toBe(false);
    expect(
      editStaysInPlace(before, { ...before, raw_payee: "Z" }, filters, { key: "payee", order: "asc" })
    ).toBe(false);
  });
});

describe("Linking transfers by hand", () => {
  const link = () => screen.getByRole("button", { name: "Link Payment sent as a transfer" });

  it("links the chosen candidate, reloads and keeps focus on the row's action", async () => {
    const list = mockList();
    vi.spyOn(api, "getTransferCandidates").mockResolvedValue([other]);
    const save = vi.spyOn(api, "linkTransfer").mockImplementation(async () => {
      list.mockResolvedValue(page([txn("txn-1", { transfer_transaction_id: "txn-2" })]));
      return txn("txn-1");
    });
    open();
    await screen.findByText("Payment sent");
    const action = link();
    action.focus();
    fireEvent.click(action);

    const dialog = screen.getByRole("dialog", { name: "Link as transfer" });
    const choice = await within(dialog).findByRole("radio", { name: /Payment received.*Visa/ });
    // One side out, the other in: the signs must tell them apart.
    expect(dialog.textContent).toMatch(/[-\u2212]\$/);
    expect(dialog.textContent).toMatch(/\+\$/);
    const submit = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Link" });
    expect(submit.disabled).toBe(true);
    fireEvent.click(choice);
    fireEvent.click(submit);

    const unlink = await screen.findByRole("button", { name: "Unlink transfer for Payment sent" });
    expect(save).toHaveBeenCalledWith({ source_transaction_id: "txn-1", target_transaction_id: "txn-2" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(unlink);
  });

  it("says what it looked for when there is nothing to link", async () => {
    mockList();
    vi.spyOn(api, "getTransferCandidates").mockResolvedValue([]);
    open();
    await screen.findByText("Payment sent");
    fireEvent.click(link());
    expect(await screen.findByText("No matching transaction within 14 days in another account.")).toBeDefined();
  });

  it("asks before unlinking and shows a failure in the dialog", async () => {
    mockList([txn("txn-1", { transfer_transaction_id: "txn-2" })]);
    const unlink = vi.spyOn(api, "unlinkTransfer").mockRejectedValue(new ApiError("2025 is closed.", 409));
    open();
    await screen.findByText("Payment sent");
    fireEvent.click(screen.getByRole("button", { name: "Unlink transfer for Payment sent" }));
    expect(unlink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Unlink" }));
    expect((await screen.findByRole("alert")).textContent).toContain("2025 is closed.");
    expect(unlink).toHaveBeenCalledWith("txn-1");
  });

  it("offers it in the phone sheet", async () => {
    mockViewport("phone");
    mockList();
    vi.spyOn(api, "getTransferCandidates").mockResolvedValue([other]);
    open();
    fireEvent.click(await screen.findByRole("button", { name: /^Payment sent/ }));
    fireEvent.click(screen.getByRole("button", { name: "Link as transfer" }));
    expect(await screen.findByRole("radio", { name: /Payment received/ })).toBeDefined();
  });

  it.each([
    ["a viewer", false, undefined],
    ["a closed year", true, 2026],
  ])("shows no link actions for %s", async (_, canEdit, closedThrough) => {
    setSession(
      { user_key: "k", role: canEdit ? "OWNER" : "VIEWER", can_edit: canEdit, is_owner: canEdit, can_manage_people: canEdit },
      [],
      closedThrough
    );
    mockViewport("phone");
    mockList([txn("txn-1"), txn("txn-3", { raw_payee: "Linked", transfer_transaction_id: "txn-4" })]);
    open();
    fireEvent.click(await screen.findByRole("button", { name: /^Payment sent/ }));
    expect(screen.queryByRole("button", { name: /transfer/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  });
});
