import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { LedgerWorkspace } from "./LedgerWorkspace";
import { api, ApiError } from "../../services/api";
import type { Account, Me, Transaction } from "../../types";
import { mockViewport } from "../../test/viewport";
import { REVOKE_AFTER_MS } from "../../utils/download";
import { todayIsoDate } from "../../utils/format";
import { clearSession, setSession } from "../../utils/session";

const account: Account = {
  id: "acc-1",
  name: "Chequing",
  type: "CHECKING",
  currency: "CAD",
  current_balance: 0,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const txn = (extra: Partial<Transaction> = {}): Transaction => ({
  id: "txn-1",
  account_id: "acc-1",
  transaction_date: "2026-10-25",
  raw_payee: "Hydro",
  normalized_payee: "Hydro",
  amount: -50,
  currency: "CAD",
  status: "RECONCILED",
  created_at: "2026-10-25T12:00:00Z",
  updated_at: "2026-10-25T12:00:00Z",
  splits: [],
  ...extra,
});

const viewer: Me = {
  user_key: "u",
  email: "v@example.com",
  display_name: "V",
  role: "VIEWER",
  member_id: null,
  can_edit: false,
  is_owner: false,
  can_manage_people: false,
  needs_welcome: false,
  shared_household: true,
};

const list = (items: Transaction[] = [txn()], total = items.length) =>
  vi.spyOn(api, "getTransactions").mockResolvedValue({ items, total, page: 1, page_size: 50 });

const open = async () => {
  const view = render(<LedgerWorkspace accounts={[account]} categories={[]} onDataModified={vi.fn()} />);
  await waitFor(() => expect(view.container.querySelector('[aria-busy="false"]')).not.toBeNull());
  return view;
};

beforeEach(() => {
  mockViewport("desktop");
  vi.spyOn(api, "getTags").mockResolvedValue([]);
  vi.spyOn(api, "getReceipts").mockResolvedValue([]);
  URL.createObjectURL = vi.fn(() => "blob:file");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearSession();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/?view=ledger");
});

describe("Exporting the ledger", () => {
  it("says how many, sends the filters and order without paging, and saves a dated file", async () => {
    window.history.replaceState(null, "", "/?view=ledger&account=acc-1&from=2026-01-01&sort=amount&order=asc");
    list([txn()], 1214);
    const send = vi.spyOn(api, "exportTransactions").mockResolvedValue(new Blob(["a"]));
    await open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole("button", { name: /^Export 1,214 transactions$/ }));

    const name = `folio-transactions-${todayIsoDate()}.csv`;
    expect(await screen.findByText(`Saved ${name}`)).toBeDefined();
    const query = send.mock.calls[0][0]!;
    expect(query).toMatchObject({ account_id: "acc-1", start_date: "2026-01-01", sort_by: "amount", sort_order: "asc" });
    expect(query).not.toHaveProperty("page");
    expect(query).not.toHaveProperty("page_size");
    const link = vi.mocked(HTMLAnchorElement.prototype.click).mock.contexts[0] as HTMLAnchorElement;
    expect(link.download).toBe(name);
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(REVOKE_AFTER_MS);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:file");
  });

  it("applies typed text first", async () => {
    list();
    const send = vi.spyOn(api, "exportTransactions").mockResolvedValue(new Blob());
    await open();
    fireEvent.change(screen.getByRole("textbox", { name: "Search payees, notes, amounts and receipts" }), {
      target: { value: "hyd" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Export 1 transaction" }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ search: "hyd" }));
    expect(await screen.findByText(/^Saved /)).toBeDefined();
  });

  it("is off, with the reason, when nothing matches", async () => {
    list([]);
    const send = vi.spyOn(api, "exportTransactions");
    await open();
    const button = screen.getByRole("button", { name: "Export CSV" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const reason = document.getElementById(button.getAttribute("aria-describedby")!)!;
    expect(reason.textContent).toBe("Nothing to export: no transactions match.");
    fireEvent.click(button);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    [new ApiError("Choose a shorter range of dates.", 413, "export_too_large"), "Choose a shorter range of dates."],
    [new ApiError("Not available.", 400), "Couldn't export the transactions. Not available."],
  ])("shows a failure near the button", async (error, shown) => {
    list();
    vi.spyOn(api, "exportTransactions").mockRejectedValue(error);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Export 1 transaction" }));
    expect((await screen.findByRole("alert")).textContent).toBe(shown);
  });

  it("is offered to view-only people, without Reconcile", async () => {
    setSession(viewer, []);
    list();
    await open();
    expect(screen.getByRole("button", { name: "Export 1 transaction" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Reconcile" })).toBeNull();
  });

  it("links to reconciling the filtered account", async () => {
    window.history.replaceState(null, "", "/?view=ledger&account=acc-1");
    list();
    await open();
    expect(screen.getByRole("link", { name: "Reconcile" }).getAttribute("href")).toBe(
      "/?view=ledger&account=acc-1&section=reconcile",
    );
  });
});

describe("Reconciled transactions", () => {
  const edit = async () => {
    await open();
    const action = screen.getByRole("button", { name: "Edit Hydro" });
    action.focus();
    fireEvent.click(action);
    return screen.getByRole("dialog", { name: "Edit transaction" });
  };
  const amount = (form: HTMLElement) => within(form).getByLabelText<HTMLInputElement>("Amount");
  const save = () => screen.getByRole("button", { name: "Save changes" });
  // jsdom's step check rejects whole amounts, so the form is submitted directly.
  const submit = () => fireEvent.submit(save().ownerDocument.getElementById(save().getAttribute("form")!)!);
  const question = () => screen.queryByRole("dialog", { name: "Change a reconciled transaction?" });
  const saved = () => vi.spyOn(api, "updateTransaction").mockResolvedValue(txn({ status: "CLEARED" }));

  it.each(["desktop", "phone"] as const)("are marked on %s", async (size) => {
    mockViewport(size);
    list([txn(), txn({ id: "txn-2", raw_payee: "Rent", normalized_payee: "Rent", status: "CLEARED" })]);
    await open();
    expect(screen.getAllByRole("img", { name: "Reconciled" })).toHaveLength(1);
  });

  it("asks before sending, and keeping it changes nothing", async () => {
    list();
    const update = saved();
    const form = await edit();
    fireEvent.change(amount(form), { target: { value: "60" } });
    save().focus();
    submit();

    expect(update).not.toHaveBeenCalled();
    const keep = screen.getByRole("button", { name: "Keep as it is" });
    expect(document.activeElement).toBe(keep);
    fireEvent.click(keep);
    expect(question()).toBeNull();
    expect(amount(form).value).toBe("60");
    expect(document.activeElement).toBe(save());
    expect(update).not.toHaveBeenCalled();
  });

  it("sends the confirmation once after Change anyway", async () => {
    list();
    const update = saved();
    const form = await edit();
    fireEvent.change(within(form).getByLabelText("Date"), { target: { value: "2026-10-26" } });
    submit();
    fireEvent.click(screen.getByRole("button", { name: "Change anyway" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][1]).toMatchObject({ confirm_reconciled: true, transaction_date: "2026-10-26" });
    expect(document.body.style.overflow).toBe("");
  });

  it("asks when only the server knows, then resends with what was typed", async () => {
    list([txn({ status: "CLEARED" })]);
    const update = saved().mockRejectedValueOnce(new ApiError("Reconciled.", 409, "reconciled"));
    const form = await edit();
    fireEvent.change(amount(form), { target: { value: "60" } });
    submit();

    fireEvent.click(await screen.findByRole("button", { name: "Keep as it is" }));
    expect(amount(form).value).toBe("60");
    await waitFor(() => expect(document.activeElement).toBe(save()));
    expect(screen.queryByRole("alert")).toBeNull();

    update.mockRejectedValueOnce(new ApiError("Reconciled.", 409, "reconciled"));
    submit();
    fireEvent.click(await screen.findByRole("button", { name: "Change anyway" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(update).toHaveBeenCalledTimes(3);
    expect(update.mock.calls[1][1]).not.toHaveProperty("confirm_reconciled");
    expect(update.mock.calls[2][1]).toMatchObject({ confirm_reconciled: true, amount: -60 });
  });

  it("shows a later failure in the form", async () => {
    list();
    saved().mockRejectedValue(new ApiError("That year is closed.", 409));
    const form = await edit();
    fireEvent.change(amount(form), { target: { value: "60" } });
    submit();
    fireEvent.click(screen.getByRole("button", { name: "Change anyway" }));
    expect((await within(form).findByRole("alert")).textContent).toContain("That year is closed.");
    expect(amount(form).value).toBe("60");
  });

  it("asks nothing for a change to the notes", async () => {
    list();
    const update = saved();
    const form = await edit();
    fireEvent.change(within(form).getByLabelText("Notes (optional)"), { target: { value: "Paid" } });
    submit();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(update.mock.calls[0][1]).not.toHaveProperty("confirm_reconciled");
  });
});
