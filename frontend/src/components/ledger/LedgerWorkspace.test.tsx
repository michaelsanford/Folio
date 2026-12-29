import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { LedgerWorkspace, editStaysInPlace } from "./LedgerWorkspace";
import { api, ApiError } from "../../services/api";
import type { Account, Category, HouseholdMember, Transaction } from "../../types";
import { mockViewport } from "../../test/viewport";
import { setTableColumns } from "../../utils/tableColumnsPref";
import { clearSession, setSession } from "../../utils/session";

const mockMembers: HouseholdMember[] = [
  {
    id: "member-1",
    name: "Michael",
    color: "#3B82F6",
    role: "Primary",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "member-2",
    name: "Sarah",
    color: "#EC4899",
    role: "Partner",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const mockAccounts: Account[] = [
  {
    id: "acc-1",
    name: "RBC Chequing",
    type: "CHECKING",
    currency: "CAD",
    current_balance: 5000,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const mockCategories: Category[] = [
  {
    id: "cat-1",
    name: "Groceries",
    slug: "groceries",
    icon: "shopping-cart",
    color: "green",
    type: "EXPENSE",
    is_budgeted: true,
    is_rollover: false,
    sort_order: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const mockTransactions: Transaction[] = [
  {
    id: "txn-1",
    account_id: "acc-1",
    transaction_date: "2026-10-25T12:00:00Z",
    raw_payee: "LOBLAWS #1234 TORONTO",
    normalized_payee: "Loblaws",
    notes: "Weekly shop",
    amount: -85.5,
    currency: "CAD",
    status: "CLEARED",
    assigned_member_id: "member-1",
    created_at: "2026-10-25T12:00:00Z",
    updated_at: "2026-10-25T12:00:00Z",
    splits: [{ category_id: "cat-1", amount: -85.5 }],
  },
  {
    id: "txn-2",
    account_id: "acc-1",
    transaction_date: "2026-10-25T14:00:00Z",
    raw_payee: "Hydro One",
    normalized_payee: "Hydro One",
    amount: -120.0,
    currency: "CAD",
    status: "CLEARED",
    assigned_member_id: null,
    created_at: "2026-10-25T14:00:00Z",
    updated_at: "2026-10-25T14:00:00Z",
    splits: [],
  },
];

const mockList = () =>
  vi.spyOn(api, "getTransactions").mockResolvedValue({
    items: mockTransactions,
    total: mockTransactions.length,
    page: 1,
    page_size: 50,
  });

const renderLedger = (props: Partial<React.ComponentProps<typeof LedgerWorkspace>> = {}) =>
  render(
    <LedgerWorkspace
      accounts={mockAccounts}
      categories={mockCategories}
      householdMembers={mockMembers}
      onDataModified={vi.fn()}
      {...props}
    />
  );

/** Opens a Picker and chooses an option. */
const pick = (button: HTMLElement, option: string) => {
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: option }));
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearSession();
  // The Show choice is remembered per person; start each test from the defaults.
  setTableColumns({});
  // Filters live in the address, which outlasts a test.
  sessionStorage.clear();
  window.history.replaceState(null, "", "/?view=ledger");
});

beforeEach(() => {
  vi.spyOn(api, "getTags").mockResolvedValue([]);
  vi.spyOn(api, "getReceipts").mockResolvedValue([]);
});

describe("An empty ledger", () => {
  it.each([true, false])("offers the sample data only where it can be loaded (%s)", async (available) => {
    vi.spyOn(api, "getTransactions").mockResolvedValue({ items: [], total: 0, page: 1, page_size: 50 });
    renderLedger({ demoDataAvailable: available });
    expect((await screen.findAllByText("No transactions yet")).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("button", { name: "Load Canadian sample ledger" }).length > 0).toBe(available);
  });
});

describe("LedgerWorkspace household features", () => {
  beforeEach(() => {
    mockViewport("desktop");
    mockList();
  });

  it("filters by person from the Person picker", async () => {
    renderLedger();
    fireEvent.click(screen.getByRole("button", { name: /^Person All members/ }));
    expect(screen.getByRole("option", { name: "Joint or unassigned" })).toBeDefined();
    fireEvent.click(screen.getByRole("option", { name: "Michael" }));

    await waitFor(() =>
      expect(api.getTransactions).toHaveBeenCalledWith(expect.objectContaining({ assigned_member_id: "member-1" }))
    );
  });

  it("filters by category from the Category picker", async () => {
    renderLedger();
    pick(screen.getByRole("button", { name: /^Category All categories/ }), "Groceries");
    await waitFor(() =>
      expect(api.getTransactions).toHaveBeenCalledWith(expect.objectContaining({ category_id: "cat-1" }))
    );
  });

  it("shows the assigned person, or joint when there is none", async () => {
    renderLedger();
    await screen.findByText("Hydro One");
    const rows = screen.getAllByRole("row");
    const loblaws = rows.find((r) => r.textContent?.includes("Loblaws"))!;
    const hydro = rows.find((r) => r.textContent?.includes("Hydro One"))!;
    expect(within(loblaws).getByText("Michael")).toBeDefined();
    expect(within(hydro).getByText("Joint or unassigned")).toBeDefined();
  });

  it("picks the household member in the transaction form", async () => {
    renderLedger();
    fireEvent.click(screen.getByRole("button", { name: /Add transaction/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Household member Joint or unassigned/ }));
    expect(screen.getByRole("option", { name: "Michael" })).toBeDefined();
    fireEvent.click(screen.getByRole("option", { name: "Sarah" }));
    expect(screen.getByRole("button", { name: /^Household member Sarah/ })).toBeDefined();
  });

  it("opens Auto-classify uncategorized and calls the classification API on confirmation", async () => {
    const onDataModified = vi.fn();
    const autoClassifySpy = vi
      .spyOn(api.classification, "autoClassifyUncategorized")
      .mockResolvedValue({ classified_count: 5, remaining_count: 0 });
    renderLedger({ onDataModified });

    fireEvent.click(screen.getByRole("button", { name: /Auto-classify uncategorized/i }));
    expect(screen.getByRole("heading", { name: /Auto-classify uncategorized/i })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /^Classify uncategorized$/i }));

    await waitFor(() => {
      expect(autoClassifySpy).toHaveBeenCalledWith(expect.objectContaining({ min_confidence: 0.75 }));
      expect(screen.getByText("Auto-classification complete")).toBeDefined();
      expect(screen.getByText("5 transactions classified, 0 remaining uncategorized")).toBeDefined();
      expect(onDataModified).toHaveBeenCalled();
    });
  });
});

describe("LedgerWorkspace table", () => {
  beforeEach(() => {
    mockViewport("desktop");
    mockList();
  });

  const showGroup = () => screen.getByRole("group", { name: "Show columns" });
  const headers = () => screen.getAllByRole("columnheader").map((h) => h.textContent);

  it("toggles Person, Notes and Bank text from the Show chips", async () => {
    renderLedger();
    await screen.findByText("Hydro One");
    expect(headers()).toContain("Person");
    expect(headers()).not.toContain("Notes");
    expect(screen.getByText("LOBLAWS #1234 TORONTO").className).toContain("font-mono");
    expect(screen.queryByText("Weekly shop")).toBeNull();

    fireEvent.click(within(showGroup()).getByRole("button", { name: "Notes" }));
    expect(headers()).toContain("Notes");
    expect(screen.getByText("Weekly shop")).toBeDefined();

    fireEvent.click(within(showGroup()).getByRole("button", { name: "Person" }));
    expect(headers()).not.toContain("Person");
    expect(screen.queryByText("Joint or unassigned")).toBeNull();

    fireEvent.click(within(showGroup()).getByRole("button", { name: "Bank text" }));
    expect(screen.queryByText("LOBLAWS #1234 TORONTO")).toBeNull();
  });

  it("shows checkboxes only in bulk edit, with the bulk actions once rows are selected", async () => {
    renderLedger();
    await screen.findByText("Hydro One");
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Bulk edit" }));
    expect(screen.getByRole("checkbox", { name: "Select all" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Hydro One, Oct 25, 2026" }));
    expect(screen.getByRole("status").textContent).toBe("1 selected");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Payee override" })).toBeDefined();
    expect(screen.getByRole("checkbox", { name: "Save as rule" })).toBeDefined();
  });

  it("clears the selection when bulk edit is turned off", async () => {
    renderLedger();
    await screen.findByText("Hydro One");
    const toggle = screen.getByRole("button", { name: "Bulk edit" });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    expect(screen.getByRole("status").textContent).toBe("2 selected");

    fireEvent.click(toggle);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    fireEvent.click(toggle);
    expect(screen.queryByText(/selected$/)).toBeNull();
    expect(screen.getAllByRole("checkbox").every((b) => !(b as HTMLInputElement).checked)).toBe(true);
  });

  it("applies a category to the selected rows", async () => {
    const batch = vi.spyOn(api, "batchCategorize").mockResolvedValue({} as never);
    renderLedger();
    await screen.findByText("Hydro One");
    fireEvent.click(screen.getByRole("button", { name: "Bulk edit" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Hydro One, Oct 25, 2026" }));
    pick(screen.getByRole("button", { name: "Category for selected transactions" }), "Groceries");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(batch).toHaveBeenCalledWith({
        transaction_ids: ["txn-2"],
        category_id: "cat-1",
        normalized_payee: undefined,
        create_rule: false,
      })
    );
  });

  it("changes a row's category from the inline picker", async () => {
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue({} as Transaction);
    renderLedger();
    await screen.findByText("Hydro One");
    pick(screen.getByRole("button", { name: "Category for Hydro One" }), "Groceries");
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("txn-2", { splits: [{ category_id: "cat-1", amount: -120 }] })
    );
  });

  it("offers Edit and Split row actions, never a delete", async () => {
    renderLedger();
    await screen.findByText("Hydro One");
    expect(screen.getByRole("button", { name: "Edit Hydro One" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Split Hydro One" })).toBeDefined();
    expect(screen.queryByRole("button", { name: /delete/i })).toBeNull();
  });

  it("hides Bulk edit and row actions for people who can only view", async () => {
    setSession({ user_key: "k", role: "VIEWER", can_edit: false, is_owner: false, can_manage_people: false }, []);
    renderLedger();
    await screen.findByText("Hydro One");
    expect(screen.queryByRole("button", { name: "Bulk edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Hydro One" })).toBeNull();
    expect(screen.getByRole("button", { name: "Category for Hydro One" }).hasAttribute("disabled")).toBe(true);
  });

  it("locks rows in closed years: a lock mark, no actions and no selection", async () => {
    setSession({ user_key: "k", role: "OWNER", can_edit: true, is_owner: true, can_manage_people: true }, [], 2026);
    renderLedger();
    await screen.findByText("Hydro One");
    expect(screen.getAllByRole("img", { name: "In a closed year" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Edit Hydro One" })).toBeNull();
    expect(screen.getByRole("button", { name: "Category for Hydro One" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Bulk edit" }));
    expect(
      (screen.getByRole("checkbox", { name: "Select Hydro One, Oct 25, 2026" }) as HTMLInputElement).disabled
    ).toBe(true);
  });
});

describe("LedgerWorkspace loading and layout", () => {
  it("renders only the desktop table on wide screens", async () => {
    mockViewport("desktop");
    mockList();
    const { container } = renderLedger({ householdMembers: undefined });
    await waitFor(() => expect(screen.getAllByText("Hydro One").length).toBe(1));
    expect(container.querySelector("table")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Bulk edit" })).toBeDefined();
  });

  it("renders the table on tablets, not the phone feed", async () => {
    mockViewport("tablet");
    mockList();
    const { container } = renderLedger();
    await waitFor(() => expect(screen.getAllByText("Hydro One").length).toBe(1));
    expect(container.querySelector("table")).not.toBeNull();
    expect(screen.queryByRole("list", { name: "Transactions" })).toBeNull();
  });

  it("keeps phone rows read-only and moves Edit, Split and category into a sheet", async () => {
    mockViewport("phone");
    mockList();
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue({} as Transaction);
    const { container } = renderLedger();

    const row = await screen.findByRole("button", { name: /^Hydro One/ });
    expect(container.querySelector("ul.money-stack")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Edit transaction" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Split/ })).toBeNull();
    // Only the filter; no category picker in the rows.
    expect(screen.getAllByRole("button", { name: /^Category/ }).length).toBe(1);
    expect(screen.queryByRole("checkbox")).toBeNull();

    fireEvent.click(row);
    const sheet = screen.getByRole("dialog", { name: "Hydro One" });
    expect(sheet.textContent).toContain("RBC Chequing");
    expect(screen.getByRole("button", { name: "Edit transaction" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Split transaction" })).toBeDefined();

    pick(within(sheet).getByRole("button", { name: /^Category Uncategorized/ }), "Groceries");
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("txn-2", { splits: [{ category_id: "cat-1", amount: -120 }] })
    );
  });

  it("shows checkboxes on phones only in bulk edit, and clears the selection when it's turned off", async () => {
    mockViewport("phone");
    mockList();
    renderLedger();
    await screen.findByRole("button", { name: /^Hydro One/ });
    expect(screen.queryByRole("checkbox")).toBeNull();

    const toggle = screen.getByRole("button", { name: "Bulk edit" });
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Hydro One, Oct 25, 2026" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Loblaws, Oct 25, 2026" }));
    expect(screen.getByRole("status").textContent).toBe("2 selected");
    expect(screen.getByRole("button", { name: "Apply" })).toBeDefined();

    fireEvent.click(toggle);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.queryByText(/selected$/)).toBeNull();
    expect(screen.getAllByRole("checkbox").every((b) => !(b as HTMLInputElement).checked)).toBe(true);
  });

  it("renders only the phone feed on narrow screens", async () => {
    mockViewport("phone");
    mockList();
    const { container } = renderLedger();
    await waitFor(() => expect(screen.getAllByText("Hydro One").length).toBe(1));
    expect(container.querySelector("table")).toBeNull();
  });

  it("says loading, never 'No transactions', before the first rows arrive", async () => {
    mockViewport("desktop");
    let resolve: (value: { items: Transaction[]; total: number; page: number; page_size: number }) => void = () => {};
    const list = vi.spyOn(api, "getTransactions").mockImplementation(() => new Promise((r) => (resolve = r)));

    renderLedger();
    expect(screen.queryByText(/No transactions/)).toBeNull();
    expect(screen.getAllByText("Loading…").length).toBeGreaterThan(0);
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByText(/No transactions/)).toBeNull();

    resolve({ items: mockTransactions, total: mockTransactions.length, page: 1, page_size: 50 });
    await waitFor(() => expect(screen.getByText("Loblaws")).toBeDefined());
  });

  it("keeps the current rows on screen, marked busy, while a filter reloads", async () => {
    mockViewport("desktop");
    let call = 0;
    let resolveSecond: (value: { items: Transaction[]; total: number; page: number; page_size: number }) => void = () => {};
    vi.spyOn(api, "getTransactions").mockImplementation(() => {
      call += 1;
      if (call === 1) return Promise.resolve({ items: mockTransactions, total: mockTransactions.length, page: 1, page_size: 50 });
      return new Promise((r) => (resolveSecond = r));
    });

    const { container } = renderLedger();
    await waitFor(() => expect(screen.getByText("Loblaws")).toBeDefined());

    fireEvent.change(screen.getByLabelText("Search payees, notes, amounts and receipts"), { target: { value: "hydro" } });
    await waitFor(() => expect(call).toBe(2));
    expect(screen.getByText("Loblaws")).toBeDefined();
    expect(container.querySelector('section[aria-busy="true"]')).not.toBeNull();

    resolveSecond({ items: [mockTransactions[1]], total: 1, page: 1, page_size: 50 });
    await waitFor(() => expect(screen.queryByText("Loblaws")).toBeNull());
    expect(screen.getByText("Hydro One")).toBeDefined();
    expect(container.querySelector('section[aria-busy="true"]')).toBeNull();
  });

  it("aborts a stale search so its late response cannot overwrite a newer one", async () => {
    mockViewport("desktop");
    const signals: AbortSignal[] = [];
    let resolveFirst: (value: { items: Transaction[]; total: number; page: number; page_size: number }) => void = () => {};
    vi.spyOn(api, "getTransactions").mockImplementation((params) => {
      signals.push(params!.signal!);
      if (signals.length === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ items: [mockTransactions[1]], total: 1, page: 1, page_size: 50 });
    });

    renderLedger();
    await waitFor(() => expect(signals.length).toBe(1));

    fireEvent.change(screen.getByLabelText("Search payees, notes, amounts and receipts"), {
      target: { value: "hydro" },
    });
    await waitFor(() => expect(screen.getByText("Hydro One")).toBeDefined());
    expect(signals[0].aborted).toBe(true);

    // The first (stale) request finally answers with different rows
    resolveFirst({ items: [mockTransactions[0]], total: 1, page: 1, page_size: 50 });
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByText("Loblaws")).toBeNull();
    expect(screen.getByText("Hydro One")).toBeDefined();
  });
});


/** The form inside the open dialog: its Save button sits in the dialog's footer. */
const dialogForm = () => screen.getByRole("dialog").querySelector("form")!;

describe("LedgerWorkspace saving splits", () => {
  beforeEach(() => {
    mockViewport("desktop");
    mockList();
  });

  it("sends null, never an empty id, for an uncategorized split line", async () => {
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue({} as Transaction);
    renderLedger();
    await screen.findByText("Hydro One");
    fireEvent.click(screen.getByRole("button", { name: "Split Hydro One" }));
    fireEvent.click(screen.getByRole("button", { name: /Add split/ }));
    fireEvent.change(screen.getByLabelText("Amount for split 1"), { target: { value: "70" } });
    fireEvent.change(screen.getByLabelText("Amount for split 2"), { target: { value: "50" } });
    pick(screen.getByRole("button", { name: /^Category for split 2/ }), "Groceries");
    fireEvent.submit(dialogForm());
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("txn-2", {
        splits: [
          { category_id: null, amount: -70, memo: undefined },
          { category_id: "cat-1", amount: -50, memo: undefined },
        ],
      })
    );
  });

  it("signs positive split lines like the expense, so they add up to it", async () => {
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue({} as Transaction);
    renderLedger();
    await screen.findByText("Hydro One");
    fireEvent.click(screen.getByRole("button", { name: "Split Loblaws" }));
    expect(screen.getByRole("dialog", { name: "Split transaction" }).textContent).toContain("Expense of");
    fireEvent.click(screen.getByRole("button", { name: /Add split/ }));
    fireEvent.change(screen.getByLabelText("Amount for split 1"), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText("Amount for split 2"), { target: { value: "25.5" } });
    fireEvent.submit(dialogForm());
    await waitFor(() => expect(update).toHaveBeenCalled());
    const splits = update.mock.calls[0][1].splits!;
    expect(splits.map((s) => s.amount)).toEqual([-60, -25.5]);
    expect(splits.reduce((sum, s) => sum + s.amount, 0)).toBeCloseTo(-85.5, 2);
  });

  it("says inline when the splits don't add up, and saves nothing", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    const update = vi.spyOn(api, "updateTransaction");
    renderLedger();
    await screen.findByText("Hydro One");
    fireEvent.click(screen.getByRole("button", { name: "Split Hydro One" }));
    fireEvent.change(screen.getByLabelText("Amount for split 1"), { target: { value: "100" } });
    fireEvent.submit(dialogForm());
    expect(within(screen.getByRole("dialog")).getByRole("alert").textContent).toMatch(/add up to/);
    expect(update).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("leaves splits to the server when only the amount changes", async () => {
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue({} as Transaction);
    renderLedger();
    await screen.findByText("Hydro One");
    fireEvent.click(screen.getByRole("button", { name: "Edit Hydro One" }));
    const amount = screen.getByLabelText("Amount") as HTMLInputElement;
    expect(amount.value).toBe("120");
    fireEvent.change(amount, { target: { value: "80" } });
    fireEvent.submit(dialogForm());
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ amount: -80, splits: undefined });
  });

  it("sends a null category when the edit form clears it", async () => {
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue({} as Transaction);
    renderLedger();
    await screen.findByText("Hydro One");
    fireEvent.click(screen.getByRole("button", { name: "Edit Loblaws" }));
    const form = dialogForm();
    pick(within(form).getByRole("button", { name: /^Category/ }), "Uncategorized");
    fireEvent.submit(form);
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ splits: [{ category_id: null, amount: -85.5 }] });
  });
});

describe("LedgerWorkspace transaction form", () => {
  const split: Transaction = {
    ...mockTransactions[0],
    splits: [
      { category_id: "cat-1", amount: -60 },
      { category_id: null, amount: -25.5 },
    ],
  };

  beforeEach(() => {
    mockViewport("desktop");
  });

  const openAdd = async () => {
    mockList();
    renderLedger();
    await screen.findByText("Hydro One");
    fireEvent.click(screen.getByRole("button", { name: /Add transaction/ }));
  };

  it("has a page heading and titles the tab while it's open", async () => {
    document.title = "Folio";
    mockList();
    const { unmount } = renderLedger();
    expect(screen.getByRole("heading", { level: 1, name: "Ledger" })).toBeDefined();
    expect(document.title).toBe("Ledger · Folio");
    await screen.findByText("Hydro One");
    unmount();
    expect(document.title).toBe("Folio");
  });

  it("opens as a dialog, closes on Escape and gives focus back", async () => {
    mockList();
    renderLedger();
    await screen.findByText("Hydro One");
    const opener = screen.getByRole("button", { name: /Add transaction/ });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: "Add transaction" });
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog", { name: "Add transaction" })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("saves a new entry as an expense by default: a positive amount stored negative", async () => {
    const create = vi.spyOn(api, "createTransaction").mockResolvedValue({} as Transaction);
    await openAdd();
    const expense = screen.getByRole("button", { name: "Expense" });
    expect(expense.getAttribute("aria-pressed")).toBe("true");
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "85.50" } });
    fireEvent.change(screen.getByLabelText("Payee"), { target: { value: "Loblaws" } });
    pick(within(dialogForm()).getByRole("button", { name: /^Category/ }), "Groceries");
    fireEvent.submit(dialogForm());
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({
      amount: -85.5,
      splits: [{ category_id: "cat-1", amount: -85.5 }],
    });
  });

  it("saves income as a positive amount", async () => {
    const create = vi.spyOn(api, "createTransaction").mockResolvedValue({} as Transaction);
    await openAdd();
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    expect(screen.getByRole("button", { name: "Income" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Expense" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "2400" } });
    fireEvent.change(screen.getByLabelText("Payee"), { target: { value: "Payroll" } });
    fireEvent.submit(dialogForm());
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({ amount: 2400, splits: [] });
  });

  it("preselects income when editing a deposit and shows its size", async () => {
    vi.spyOn(api, "getTransactions").mockResolvedValue({
      items: [{ ...mockTransactions[1], id: "txn-3", raw_payee: "Payroll", normalized_payee: "Payroll", amount: 2400 }],
      total: 1,
      page: 1,
      page_size: 50,
    });
    renderLedger();
    await screen.findByText("Payroll");
    fireEvent.click(screen.getByRole("button", { name: "Edit Payroll" }));
    expect(screen.getByRole("button", { name: "Income" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("2400");
  });

  it("re-signs the split lines when an expense becomes income at the same size", async () => {
    vi.spyOn(api, "getTransactions").mockResolvedValue({ items: [split], total: 1, page: 1, page_size: 50 });
    const update = vi.spyOn(api, "updateTransaction").mockResolvedValue({} as Transaction);
    renderLedger();
    await screen.findByText("Loblaws");
    fireEvent.click(screen.getByRole("button", { name: "Edit Loblaws" }));
    fireEvent.click(screen.getByRole("button", { name: "Income" }));
    fireEvent.submit(dialogForm());
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({
      amount: 85.5,
      splits: [
        { category_id: "cat-1", amount: 60 },
        { category_id: null, amount: 25.5 },
      ],
    });
  });

  it("shows a failed save inline, never in an alert(), and keeps the form open", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    vi.spyOn(api, "createTransaction").mockRejectedValue(
      new ApiError("The date is in a closed year.", 409)
    );
    await openAdd();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText("Payee"), { target: { value: "Tim Hortons" } });
    fireEvent.submit(dialogForm());
    const message = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(message.textContent).toBe("Couldn't save the transaction. The date is in a closed year.");
    expect(screen.getByRole("dialog", { name: "Add transaction" })).toBeDefined();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("disables Save and says Saving… while it saves, so it can't be sent twice", async () => {
    let finish: (t: Transaction) => void = () => {};
    const create = vi
      .spyOn(api, "createTransaction")
      .mockImplementation(() => new Promise<Transaction>((r) => (finish = r)));
    await openAdd();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "12" } });
    fireEvent.change(screen.getByLabelText("Payee"), { target: { value: "Tim Hortons" } });
    fireEvent.submit(dialogForm());
    fireEvent.submit(dialogForm());
    const saving = await screen.findByRole("button", { name: "Saving…" });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    finish({} as Transaction);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add transaction" })).toBeNull());
  });

  it("labels every field in the form", async () => {
    await openAdd();
    for (const name of ["Account", "Amount", "Date", "Payee", "Notes (optional)"]) {
      expect(within(dialogForm()).getByLabelText(name)).toBeDefined();
    }
  });
});

describe("LedgerWorkspace errors", () => {
  beforeEach(() => {
    mockViewport("desktop");
    mockList();
  });

  it("shows an auto-classify failure inside the dialog, not in an alert()", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    vi.spyOn(api.classification, "autoClassifyUncategorized").mockRejectedValue(new TypeError("Failed to fetch"));
    renderLedger();
    fireEvent.click(screen.getByRole("button", { name: /Auto-classify uncategorized/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Classify uncategorized$/i }));
    const message = await within(screen.getByRole("dialog")).findByRole("alert");
    expect(message.textContent).toMatch(/^Couldn't classify the transactions\. Couldn't reach Folio/);
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("reports a failed inline category change as a notice, not an alert()", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    vi.spyOn(api, "updateTransaction").mockRejectedValue(new ApiError("That category no longer exists.", 404));
    renderLedger();
    await screen.findByText("Hydro One");
    pick(screen.getByRole("button", { name: "Category for Hydro One" }), "Groceries");
    await waitFor(() => expect(api.updateTransaction).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(alertSpy).not.toHaveBeenCalled();
  });
});

describe("LedgerWorkspace edits in place", () => {
  const filters = { categoryId: "", memberId: "", search: "" };
  const hydro = mockTransactions[1];

  beforeEach(() => {
    mockViewport("desktop");
  });

  it("patches the edited row from the response instead of reloading the list", async () => {
    const list = mockList();
    const onDataModified = vi.fn();
    const updated: Transaction = {
      ...hydro,
      splits: [{ category_id: "cat-1", amount: -120 }],
      updated_at: "2026-10-26T09:00:00Z",
    };
    vi.spyOn(api, "updateTransaction").mockResolvedValue(updated);
    renderLedger({ onDataModified });
    await screen.findByText("Hydro One");
    expect(list).toHaveBeenCalledTimes(1);

    pick(screen.getByRole("button", { name: "Category for Hydro One" }), "Groceries");
    await waitFor(() => expect(onDataModified).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Category for Hydro One" }).textContent).toContain("Groceries")
    );
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("reloads when the edit moves the row to another account", async () => {
    const list = mockList();
    vi.spyOn(api, "updateTransaction").mockResolvedValue({ ...hydro, account_id: "acc-2" });
    renderLedger();
    await screen.findByText("Hydro One");
    pick(screen.getByRole("button", { name: "Category for Hydro One" }), "Groceries");
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it("reloads when the response is not the edited row", async () => {
    const list = mockList();
    vi.spyOn(api, "updateTransaction").mockResolvedValue({} as Transaction);
    renderLedger();
    await screen.findByText("Hydro One");
    pick(screen.getByRole("button", { name: "Category for Hydro One" }), "Groceries");
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it("keeps a row in place only while it still matches the filters and its date", () => {
    expect(editStaysInPlace(hydro, { ...hydro, notes: "paid" }, filters)).toBe(true);
    expect(editStaysInPlace(hydro, undefined, filters)).toBe(false);
    expect(editStaysInPlace(hydro, { ...hydro, id: "other" }, filters)).toBe(false);
    expect(editStaysInPlace(hydro, { ...hydro, transaction_date: "2026-10-01T00:00:00Z" }, filters)).toBe(false);

    const inGroceries = { ...filters, categoryId: "cat-1" };
    expect(editStaysInPlace(hydro, { ...hydro, splits: [{ category_id: "cat-1", amount: -120 }] }, inGroceries)).toBe(true);
    expect(editStaysInPlace(hydro, { ...hydro, splits: [] }, inGroceries)).toBe(false);

    const joint = { ...filters, memberId: "unassigned" };
    expect(editStaysInPlace(hydro, hydro, joint)).toBe(true);
    expect(editStaysInPlace(hydro, { ...hydro, assigned_member_id: "member-1" }, joint)).toBe(false);
    const michael = { ...filters, memberId: "member-1" };
    expect(editStaysInPlace(hydro, { ...hydro, assigned_member_id: "member-1" }, michael)).toBe(true);
    expect(editStaysInPlace(hydro, { ...hydro, assigned_member_id: "member-2" }, michael)).toBe(false);

    const searching = { ...filters, search: "hydro" };
    expect(editStaysInPlace(hydro, { ...hydro, status: "RECONCILED" }, searching)).toBe(true);
    expect(editStaysInPlace(hydro, { ...hydro, normalized_payee: "Toronto Hydro" }, searching)).toBe(false);
  });
});
