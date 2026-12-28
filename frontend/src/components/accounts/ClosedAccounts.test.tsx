import { beforeEach, describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { AccountsManagerView } from "./AccountsManagerView";
import { LedgerWorkspace } from "../ledger/LedgerWorkspace";
import { IngestionWorkspace } from "../ingestion/IngestionWorkspace";
import { RuleDialog } from "../rules/RuleDialog";
import { AccountFilterBar } from "../dashboard/AccountFilterBar";
import { api, ApiError } from "../../services/api";
import type { Account, CategorizationRule, IngestionPreviewResponse, Transaction } from "../../types";
import { mockViewport } from "../../test/viewport";
import { todayIsoDate } from "../../utils/format";

const account = (id: string, name: string, over: Partial<Account> = {}): Account => ({
  id,
  name,
  type: "CHECKING",
  currency: "CAD",
  current_balance: 0,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...over,
});

const everyday = account("open", "Everyday", { current_balance: 412.1 });
const empty = account("empty", "Empty savings");
const old = account("old", "Old chequing", { is_active: false, closed_on: "2026-03-31", institution: "RBC" });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.spyOn(api, "getTags").mockResolvedValue([]);
  vi.spyOn(api, "getReceipts").mockResolvedValue([]);
});

describe("Closing an account", () => {
  const view = (accounts: Account[], onAccountsModified = vi.fn()) => {
    mockViewport("desktop");
    render(<AccountsManagerView accounts={accounts} onAccountsModified={onAccountsModified} />);
    return onAccountsModified;
  };
  const openDialog = (name: string) => {
    fireEvent.click(screen.getByRole("button", { name: `Close account ${name}` }));
    return within(screen.getByRole("dialog"));
  };

  it("closes an empty account on the chosen day, today by default", async () => {
    const close = vi.spyOn(api, "closeAccount").mockResolvedValue(empty);
    const modified = view([empty]);
    const dialog = openDialog("Empty savings");
    expect((dialog.getByLabelText("Closed on") as HTMLInputElement).value).toBe(todayIsoDate());
    fireEvent.click(dialog.getByRole("button", { name: "Close account" }));
    await waitFor(() => expect(modified).toHaveBeenCalled());
    expect(close).toHaveBeenCalledWith("empty", todayIsoDate());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("moves focus to the heading once the account has left the list", async () => {
    vi.spyOn(api, "closeAccount").mockResolvedValue(empty);
    mockViewport("desktop");
    const Page = () => {
      const [accounts, setAccounts] = React.useState([everyday, empty]);
      const reload = () => setAccounts([everyday, { ...empty, is_active: false, closed_on: "2026-12-28" }]);
      return <AccountsManagerView accounts={accounts} onAccountsModified={reload} />;
    };
    render(<Page />);
    fireEvent.click(openDialog("Empty savings").getByRole("button", { name: "Close account" }));
    await screen.findByRole("button", { name: "Reopen Empty savings" });
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Accounts" }));
  });

  it("says what is still in it and won't confirm", () => {
    const close = vi.spyOn(api, "closeAccount");
    view([everyday, account("card", "Visa", { type: "CREDIT_CARD", current_balance: 20 })]);
    let dialog = openDialog("Everyday");
    expect(dialog.getByText("$412.10 is still in it. Move it out or set the balance to zero first.")).toBeDefined();
    expect((dialog.getByRole("button", { name: "Close account" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    dialog = openDialog("Visa");
    expect(dialog.getByText("$20.00 is still owed on it. Pay it off or set the balance to zero first.")).toBeDefined();
    expect(close).not.toHaveBeenCalled();
  });

  it("counts the holdings still in it", async () => {
    const holding = (quantity: string) => ({ quantity }) as Awaited<ReturnType<typeof api.getHoldings>>[number];
    vi.spyOn(api, "getHoldings").mockResolvedValue([holding("2"), holding("1.5"), holding("3"), holding("0")]);
    view([account("inv", "Broker", { type: "INVESTMENT", current_balance: 900 })]);
    const dialog = openDialog("Broker");
    expect(await dialog.findByText("3 holdings are still in it.")).toBeDefined();
    expect((dialog.getByRole("button", { name: "Close account" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the server's refusal and keeps the date", async () => {
    vi.spyOn(api, "closeAccount").mockRejectedValue(
      new ApiError("Its latest transaction is dated 2026-05-02.", 422, "close_date_invalid"),
    );
    const modified = view([empty]);
    const dialog = openDialog("Empty savings");
    fireEvent.change(dialog.getByLabelText("Closed on"), { target: { value: "2026-05-01" } });
    fireEvent.click(dialog.getByRole("button", { name: "Close account" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("2026-05-02");
    expect((dialog.getByLabelText("Closed on") as HTMLInputElement).value).toBe("2026-05-01");
    expect(modified).not.toHaveBeenCalled();
  });

  it("lists closed accounts apart, out of the counts, and reopens them", async () => {
    const reopen = vi.spyOn(api, "reopenAccount").mockResolvedValue(old);
    const theirs = account("hidden", "Someone's old", { is_active: false, redacted: true });
    const modified = view([everyday, old, theirs]);
    expect(screen.getByRole("button", { name: /^All accounts/ }).textContent).toBe("All accounts1");
    const closed = within(screen.getByRole("region", { name: "Closed accounts" }));
    expect(closed.getByText(/RBC · Closed/)).toBeDefined();
    expect(closed.queryByText("Someone's old")).toBeNull();
    expect(closed.getByRole("button", { name: "View transactions in Old chequing" })).toBeDefined();
    expect(closed.getByRole("button", { name: "Delete account Old chequing" })).toBeDefined();
    fireEvent.click(closed.getByRole("button", { name: "Reopen Old chequing" }));
    await waitFor(() => expect(modified).toHaveBeenCalled());
    expect(reopen).toHaveBeenCalledWith("old");
  });

  it("has no closed section when nothing is closed", () => {
    view([everyday]);
    expect(screen.queryByText("Closed accounts")).toBeNull();
  });
});

describe("A closed account elsewhere", () => {
  const txn: Transaction = {
    id: "t1",
    account_id: "old",
    transaction_date: "2026-03-01T12:00:00Z",
    raw_payee: "Hydro",
    normalized_payee: "Hydro",
    amount: -10,
    currency: "CAD",
    status: "CLEARED",
    created_at: "2026-03-01T12:00:00Z",
    updated_at: "2026-03-01T12:00:00Z",
    splits: [],
  };

  it("is named in the ledger, grouped in its filter, and keeps its money fields", async () => {
    mockViewport("desktop");
    vi.spyOn(api, "getTransactions").mockResolvedValue({ items: [txn], total: 1, page: 1, page_size: 50 });
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue(txn);
    render(
      <LedgerWorkspace accounts={[everyday]} closedAccounts={[old]} categories={[]} onDataModified={vi.fn()} />,
    );
    const edit = await screen.findByRole("button", { name: "Edit Hydro" });
    expect(screen.getAllByText("Old chequing").length).toBeGreaterThan(1);
    const group = screen.getByRole("group", { name: "Closed" });
    expect(within(group).getByRole("option", { name: "Old chequing" })).toBeDefined();

    fireEvent.click(edit);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByRole("option", { name: /Old chequing \(closed\)/ })).toBeDefined();
    for (const label of ["Account", "Amount", "Date"]) {
      expect((dialog.getByLabelText(label) as HTMLInputElement).disabled).toBe(true);
    }
    fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(update).toHaveBeenCalled());
    const sent = update.mock.calls[0][1];
    expect(sent).not.toHaveProperty("amount");
    expect(sent).not.toHaveProperty("account_id");
    expect(sent).not.toHaveProperty("transaction_date");
    expect(sent.raw_payee).toBe("Hydro");
  });

  it("is offered to a new transaction by no picker", async () => {
    vi.spyOn(api, "getTransactions").mockResolvedValue({ items: [], total: 0, page: 1, page_size: 50 });
    render(
      <LedgerWorkspace accounts={[everyday]} closedAccounts={[old]} categories={[]} onDataModified={vi.fn()} />,
    );
    fireEvent.click((await screen.findAllByRole("button", { name: /Add transaction/ }))[0]);
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.queryByRole("option", { name: /Old chequing/ })).toBeNull();
  });

  it("stays selected on a rule already limited to it", () => {
    const rule = { id: "r", pattern: "x", pattern_type: "CONTAINS", target_account_id: "old" } as CategorizationRule;
    render(<RuleDialog rule={rule} categories={[]} accounts={[everyday, old]} onClose={vi.fn()} onSaved={vi.fn()} />);
    const select = screen.getByLabelText(/Only for one account/) as HTMLSelectElement;
    expect(select.value).toBe("old");
    expect(select.selectedOptions[0].textContent).toBe("Old chequing (closed)");
  });

  it("stays left out of the dashboard when the filter changes", () => {
    const change = vi.fn();
    render(
      <AccountFilterBar
        accounts={[everyday, empty]}
        closedAccounts={[old]}
        hiddenAccountIds={["old", "gone"]}
        onHiddenAccountsChange={change}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Accounts/ }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Empty savings/ }));
    expect(change).toHaveBeenCalledWith(["old", "empty"]);
  });

  it("asks for a reopen before a matching file is imported, then reads it again", async () => {
    const detected = {
      source_account_key: "a",
      suggested_name: "RBC Chequing (*1234)",
      suggested_type: "CHECKING" as const,
      account_number_mask: "*1234",
      currency: "CAD",
      transaction_count: 1,
      new_count: 1,
      duplicates_count: 0,
    };
    const preview: IngestionPreviewResponse = {
      file_id: "f",
      filename: "a.csv",
      file_type: "CSV",
      account_id: null,
      total_parsed: 1,
      duplicates_count: 0,
      new_count: 1,
      detected_accounts: [{ ...detected, closed_account_id: "old", closed_account_name: "Old chequing" }],
      items: [
        {
          transaction_date: "2026-07-28",
          raw_payee: "Hydro",
          normalized_payee: "Hydro",
          amount: -1,
          currency: "CAD",
          is_duplicate: false,
          import_hash: "h",
          confidence_score: 1,
          source_account_key: "a",
        },
      ],
    };
    const upload = vi
      .spyOn(api, "uploadStatementPreview")
      .mockResolvedValueOnce(preview)
      .mockResolvedValue({ ...preview, detected_accounts: [{ ...detected, matched_account_id: "old" }] });
    const reopen = vi.spyOn(api, "reopenAccount").mockResolvedValue(old);
    const commit = vi.spyOn(api, "commitIngestionBatch");
    const refresh = vi.fn();
    const { container, rerender } = render(
      <IngestionWorkspace accounts={[everyday]} categories={[]} onCommitSuccess={refresh} />,
    );
    const file = new File(["x"], "a.csv", { type: "text/csv" });
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, {
      target: { files: [file] },
    });

    expect(await screen.findByText("This looks like Old chequing, which is closed. Reopen it to import.")).toBeDefined();
    const destination = screen.getByLabelText("Destination") as HTMLSelectElement;
    expect(destination.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /^Import/ }));
    expect(await screen.findByText(/or choose where its rows go/)).toBeDefined();
    expect(commit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Reopen Old chequing" }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(reopen).toHaveBeenCalledWith("old");
    expect(refresh).toHaveBeenCalled();
    rerender(<IngestionWorkspace accounts={[everyday, account("old", "Old chequing")]} categories={[]} onCommitSuccess={refresh} />);
    await waitFor(() =>
      expect((screen.getByLabelText("Destination") as HTMLSelectElement).value).toBe("old"),
    );
    expect(screen.queryByText(/which is closed/)).toBeNull();
  });
});
