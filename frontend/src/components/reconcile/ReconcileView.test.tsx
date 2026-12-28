import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import type { Account, ReconcileRow, ReconcileSheet } from "../../types";
import { api, ApiError } from "../../services/api";
import { ReconcileView } from "./ReconcileView";
import { lastMonthEnd, likelyRow, tickedCents } from "./reconcileMath";

vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
  api: { getReconcileSheet: vi.fn(), finishReconcile: vi.fn() },
}));

const getSheet = vi.mocked(api.getReconcileSheet);
const finishCall = vi.mocked(api.finishReconcile);

const account = (id: string, name: string, type: Account["type"], extra: Partial<Account> = {}): Account => ({
  id,
  name,
  type,
  currency: "CAD",
  current_balance: 0,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const accounts = [
  account("chq", "Chequing", "CHECKING"),
  account("visa", "Visa", "CREDIT_CARD"),
  account("tfsa", "TFSA", "TFSA"),
  account("old", "Old savings", "SAVINGS", { is_active: false }),
];

const row = (id: string, payee: string, amount: number, extra: Partial<ReconcileRow> = {}): ReconcileRow => ({
  id,
  date: "2026-11-12",
  payee,
  raw_payee: payee,
  amount,
  locked: false,
  ...extra,
});

const hydro = row("h", "Hydro-Québec", -84.12, { raw_payee: "HYDRO QC 4471" });
const pay = row("p", "Payroll", 1000);

/** A ledger balance of 1415.88: with nothing ticked it comes to 500.00. */
const sheet = (extra: Partial<ReconcileSheet> = {}): ReconcileSheet => ({
  account_id: "chq",
  statement_date: "2026-11-30",
  since: "2025-12-01",
  has_earlier: false,
  ledger_balance: 1415.88,
  direction: 1,
  currency: "CAD",
  rows: [hydro, pay],
  last: null,
  ...extra,
});

const onDataModified = vi.fn();

async function open(address = "account=chq&to=2026-11-30") {
  window.history.replaceState(null, "", `/?view=ledger&section=reconcile&${address}`);
  const view = render(<ReconcileView accounts={accounts} onDataModified={onDataModified} />);
  await act(async () => {});
  return view;
}

const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const balance = () => screen.getByLabelText(/statement$/i, { selector: "#reconcile-balance" });
const type = (value: string) => fireEvent.change(balance(), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const finishButton = () => screen.getByRole("button", { name: "Finish" });
const click = async (name: string) => {
  await act(async () => press(name));
};

beforeEach(() => {
  getSheet.mockReset().mockResolvedValue(sheet());
  finishCall.mockReset().mockResolvedValue({ id: "r", statement_date: "2026-11-30", statement_balance: 0, transaction_count: 2 });
  onDataModified.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe("reconciling sums", () => {
  it("works a chequing account in cents", () => {
    expect(tickedCents(sheet(), () => false)).toBe(50000);
    expect(tickedCents(sheet(), () => true)).toBe(141588);
    const tiny = sheet({ ledger_balance: 0.3, rows: [row("a", "A", 0.1), row("b", "B", 0.2)] });
    expect(tickedCents(tiny, () => false)).toBe(0);
  });

  it("turns the sign round on a card, where owed is positive", () => {
    const card = sheet({ direction: -1, ledger_balance: 284.12, rows: [hydro] });
    expect(tickedCents(card, () => false)).toBe(20000);
    expect(tickedCents(card, () => true)).toBe(28412);
  });

  it("points at one row only when it is the single explanation", () => {
    const none = () => false;
    expect(likelyRow(sheet(), none, -8412)?.row.id).toBe("h");
    expect(likelyRow(sheet({ direction: -1 }), none, 8412)?.row.id).toBe("h");
    expect(likelyRow(sheet(), () => true, 8412)?.row.id).toBe("h");
    expect(likelyRow(sheet(), () => true, 16824)).toMatchObject({ wrongSign: true });
    expect(likelyRow(sheet({ rows: [hydro, { ...hydro, id: "h2" }] }), none, -8412)).toBeNull();
    expect(likelyRow(sheet(), none, 1)).toBeNull();
    expect(likelyRow(sheet(), none, 0)).toBeNull();
  });

  it("defaults to the end of last month in local time", () => {
    expect(lastMonthEnd(new Date(2027, 0, 1, 23, 30))).toBe("2026-12-31");
    expect(lastMonthEnd(new Date(2028, 2, 31))).toBe("2028-02-29");
  });
});

describe("ReconcileView", () => {
  it("offers only open accounts that get statements, and ignores a bad address", async () => {
    for (const id of ["nope", "tfsa", "old"]) {
      const view = await open(`account=${id}`);
      const select = screen.getByLabelText<HTMLSelectElement>("Account");
      expect(select.value).toBe("");
      expect([...select.options].map((o) => o.text)).toEqual(["Choose an account", "Chequing", "Visa"]);
      view.unmount();
    }
    expect(getSheet).not.toHaveBeenCalled();
  });

  it("asks for the default date when the address has none", async () => {
    await open("account=chq");
    expect(getSheet).toHaveBeenCalledWith("chq", lastMonthEnd(), undefined);
  });

  it("shows the last agreed statement and the card wording", async () => {
    getSheet.mockResolvedValue(
      sheet({ direction: -1, last: { id: "l", statement_date: "2026-10-31", statement_balance: 1234.56, transaction_count: 3 } }),
    );
    await open("account=visa&to=2026-11-30");
    expect(screen.getByText("Last reconciled October 31, 2026 at $1,234.56.")).toBeTruthy();
    expect(screen.getByLabelText("Balance owed on the statement")).toBeTruthy();
    expect(box(/^The statement shows a credit$/)).toBeTruthy();
  });

  it("ticks, matches and sends exactly the ticked rows", async () => {
    await open();
    expect(box(/^Hydro-Québec, −\$84\.12, November 12$/).checked).toBe(false);
    expect(screen.getByText("HYDRO QC 4471")).toBeTruthy();
    type("1415.88");
    expect(screen.getByText("Difference $915.88")).toBeTruthy();
    press("Tick all");
    expect(screen.getByText("2 of 2 ticked")).toBeTruthy();
    expect(screen.getByText("It matches")).toBeTruthy();
    await click("Finish");
    expect(finishCall).toHaveBeenCalledWith("chq", {
      statement_date: "2026-11-30",
      statement_balance: 1415.88,
      since: "2025-12-01",
      transaction_ids: ["h", "p"],
    });
    expect(onDataModified).toHaveBeenCalledTimes(1);
    const message = screen.getByText("Chequing is reconciled to November 30, 2026, with 2 transactions.");
    expect(document.activeElement).toBe(message);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getAllByRole("link", { name: "Back to the ledger" })).toHaveLength(1);
    await click("Reconcile another account");
    expect(document.activeElement).toBe(screen.getByLabelText("Account"));
  });

  it("keeps Finish focusable and says why it can't yet", async () => {
    await open();
    finishButton().focus();
    expect(document.activeElement).toBe(finishButton());
    expect(finishButton().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Enter the statement's closing balance to finish.")).toBeTruthy();
    type("1");
    expect(screen.getByText("Finish is ready once the difference is zero.")).toBeTruthy();
    await click("Finish");
    expect(finishCall).not.toHaveBeenCalled();
  });

  it("agrees matching balances with nothing to tick", async () => {
    getSheet.mockResolvedValue(sheet({ rows: [], ledger_balance: -12.5 }));
    await open();
    expect(screen.getByText(/No transactions to tick/)).toBeTruthy();
    type("12.50");
    fireEvent.click(box(/^The account is overdrawn$/));
    await click("Finish");
    expect(finishCall.mock.calls[0][1]).toMatchObject({ statement_balance: -12.5, transaction_ids: [] });
  });

  it("starts locked rows ticked, and lets a tick survive a new balance and Untick all", async () => {
    getSheet.mockResolvedValue(sheet({ rows: [{ ...hydro, locked: true }, pay] }));
    await open();
    expect(box(/^Hydro/).checked).toBe(true);
    expect(box(/^Payroll/).checked).toBe(false);
    fireEvent.click(screen.getByText("Payroll"));
    type("10");
    expect(box(/^Payroll/).checked).toBe(true);
    press("Untick all");
    expect(box(/^Hydro/).checked).toBe(false);
  });

  it("asks about the one row that explains the difference and goes to it", async () => {
    await open();
    type("415.88");
    expect(screen.getByText("Is Hydro-Québec, $84.12, on the statement?")).toBeTruthy();
    press("Show it");
    expect(document.activeElement).toBe(box(/^Hydro/));
  });

  it("reads the difference out only after a pause", async () => {
    await open();
    vi.useFakeTimers();
    type("500");
    type("512.40");
    const status = () => screen.getAllByRole("status").map((s) => s.textContent).join("");
    expect(status()).not.toContain("12.40");
    act(() => vi.advanceTimersByTime(1000));
    expect(status()).toContain("Difference $12.40");
  });

  it.each([
    ["changed", "the transactions changed"],
    ["not_balanced", "don't match"],
  ])("reloads after %s and keeps the ticks", async (code, words) => {
    finishCall.mockRejectedValue(new ApiError("no", 409, code));
    await open();
    press("Tick all");
    type("1415.88");
    getSheet.mockResolvedValue(sheet({ rows: [hydro, pay, row("n", "New", 0)] }));
    await click("Finish");
    expect(screen.getByRole("alert").textContent).toContain(words);
    expect(getSheet).toHaveBeenCalledTimes(2);
    expect(box(/^Hydro/).checked).toBe(true);
    expect(box(/^New/).checked).toBe(false);
  });

  it("keeps everything after another error", async () => {
    finishCall.mockRejectedValue(new TypeError("offline"));
    await open();
    press("Tick all");
    type("1415.88");
    await click("Finish");
    expect(screen.getByRole("alert").textContent).toContain("Couldn't reach Folio");
    expect(box(/^Hydro/).checked).toBe(true);
    expect((balance() as HTMLInputElement).value).toBe("1415.88");
    expect(getSheet).toHaveBeenCalledTimes(1);
  });

  it("retries a failed load", async () => {
    getSheet.mockRejectedValueOnce(new TypeError("offline"));
    await open();
    await click("Retry");
    expect(box(/^Hydro/)).toBeTruthy();
  });

  it("ignores a late reply for another account", async () => {
    let late: (value: ReconcileSheet) => void = () => {};
    getSheet.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    getSheet.mockResolvedValue(sheet({ rows: [row("v", "Visa row", -1)] }));
    await open();
    await act(async () => fireEvent.change(screen.getByLabelText("Account"), { target: { value: "visa" } }));
    await act(async () => late(sheet()));
    expect(box(/^Visa row/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /^Hydro/ })).toBeNull();
  });

  it("goes a year further back, keeping ticks", async () => {
    getSheet.mockResolvedValue(sheet({ has_earlier: true }));
    await open();
    fireEvent.click(box(/^Payroll/));
    getSheet.mockResolvedValue(
      sheet({ since: "2024-12-01", rows: [row("e", "Early", -5, { date: "2025-03-02" }), hydro, pay] }),
    );
    await click("Show earlier transactions");
    expect(getSheet).toHaveBeenLastCalledWith("chq", "2026-11-30", "2024-12-01");
    await waitFor(() => expect(box(/^Early, −\$5\.00, March 2, 2025$/).checked).toBe(false));
    expect(box(/^Payroll/).checked).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2 }));
  });
});
