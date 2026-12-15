import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { AccountsManagerView } from "./AccountsManagerView";
import type { Account, HouseholdMember } from "../../types";
import { api } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import { clearSession, setSession } from "../../utils/session";

vi.mock("../../services/api", () => ({
  api: {
    createAccount: vi.fn().mockResolvedValue({}),
    updateAccount: vi.fn().mockResolvedValue({}),
    deleteAccount: vi.fn().mockResolvedValue({}),
    getLoanPaymentEstimate: vi
      .fn()
      .mockResolvedValue({ payment: null, first_period_interest: 0, payments_per_year: 12 }),
  },
}));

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
    name: "Michael TFSA",
    type: "TFSA",
    currency: "CAD",
    current_balance: 50000,
    owner_member_ids: ["member-1"],
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "acc-2",
    name: "Joint Chequing",
    type: "CHECKING",
    currency: "CAD",
    current_balance: 8500,
    owner_member_ids: ["member-1", "member-2"],
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

describe("AccountsManagerView Household Features", () => {
  it("renders Manage Household button and handles click", () => {
    const handleManage = vi.fn();
    render(
      <AccountsManagerView
        accounts={mockAccounts}
        householdMembers={mockMembers}
        onAccountsModified={vi.fn()}
        onManageHousehold={handleManage}
      />
    );

    const manageBtn = screen.getByRole("button", { name: /Manage Household/i });
    expect(manageBtn).toBeDefined();
    fireEvent.click(manageBtn);
    expect(handleManage).toHaveBeenCalledTimes(1);
  });

  it("shows each account's owners and never a Shared label", () => {
    render(
      <AccountsManagerView
        accounts={mockAccounts}
        householdMembers={mockMembers}
        onAccountsModified={vi.fn()}
      />
    );

    const michael = screen.getAllByText("Michael")[0];
    // A person is their avatar and name as plain text, not a tinted pill.
    expect(michael.parentElement?.querySelector("[data-initials]")?.textContent).toBe("M");
    expect(michael.parentElement?.getAttribute("style")).toBeNull();
    expect(screen.queryByText("Shared")).toBeNull();
  });

  it("lists every owner of a jointly owned account by name", () => {
    render(
      <AccountsManagerView
        accounts={[{ ...mockAccounts[0], owner_member_ids: ["member-1", "member-2"] }]}
        householdMembers={mockMembers}
        onAccountsModified={vi.fn()}
      />
    );

    expect(screen.getByText("Michael")).toBeDefined();
    expect(screen.getByText("Sarah")).toBeDefined();
    expect(screen.queryByText("Michael & Sarah")).toBeNull();
  });

  it("offers every member as an owner, without guidance text", () => {
    render(
      <AccountsManagerView
        accounts={mockAccounts}
        householdMembers={mockMembers}
        onAccountsModified={vi.fn()}
      />
    );

    const addAccountBtn = screen.getByRole("button", { name: /Add Account/i });
    fireEvent.click(addAccountBtn);

    expect(screen.getByText("Owners")).toBeDefined();
    expect(screen.queryByText(/In Canada, registered accounts/i)).toBeNull();
    expect(screen.queryByText(/None selected means shared/i)).toBeNull();

    // One toggle per member.
    const owners = screen.getByRole("group", { name: "Owners" });
    const michael = within(owners).getByRole("button", { name: /Michael/ });
    expect(michael.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(michael);
    expect(michael.getAttribute("aria-pressed")).toBe("true");
    expect(within(owners).getByRole("button", { name: /Sarah/ })).toBeDefined();
  });

  it("needs at least one owner before it saves", () => {
    render(
      <AccountsManagerView
        accounts={mockAccounts}
        householdMembers={mockMembers}
        onAccountsModified={vi.fn()}
      />
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Edit account" })[1]);
    const owners = screen.getByRole("group", { name: "Owners" });
    const save = screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    expect(screen.queryByText("Choose at least one owner.")).toBeNull();

    fireEvent.click(within(owners).getByRole("button", { name: /Michael/ }));
    fireEvent.click(within(owners).getByRole("button", { name: /Sarah/ }));
    expect(screen.getByRole("alert").textContent).toBe("Choose at least one owner.");
    expect(owners.getAttribute("aria-describedby")).toBe("account-owners-hint");
    expect(save.disabled).toBe(true);
    expect(api.updateAccount).not.toHaveBeenCalled();
  });
});

const heloc: Account = {
  id: "acc-loc",
  name: "Home Equity Line",
  type: "LINE_OF_CREDIT",
  currency: "CAD",
  current_balance: -24000,
  interest_rate: 6,
  loan_term_months: 360,
  loan_original_principal: 50000,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

function openEdit(account: Account) {
  render(
    <AccountsManagerView accounts={[account]} householdMembers={[]} onAccountsModified={vi.fn()} />
  );
  fireEvent.click(screen.getByRole("button", { name: "Edit account" }));
}

describe("AccountsManagerView line of credit", () => {
  it("has no term or original principal, and defaults to an interest-only minimum", () => {
    openEdit(heloc);
    expect(screen.queryByText("Term (months)")).toBeNull();
    expect(screen.queryByText("Original principal")).toBeNull();
    expect(screen.getByRole("radio", { name: "Interest only" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByLabelText("Minimum payment, percent of balance")).toBeNull();
    // 24,000 at 6% is 120 a month in interest.
    expect(screen.getByText(/At today's balance the minimum is about/).textContent).toMatch(/120/);
  });

  it("saves a percentage minimum and clears the term-loan fields", async () => {
    openEdit(heloc);
    fireEvent.click(screen.getByRole("radio", { name: "% of balance" }));
    fireEvent.change(screen.getByLabelText("Minimum payment, percent of balance"), {
      target: { value: "3" },
    });
    // Submit the form directly: jsdom's step validation misjudges 6 as off a 0.01 step.
    fireEvent.submit(screen.getByRole("button", { name: "Save changes" }).closest("form")!);

    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(vi.mocked(api.updateAccount).mock.calls.at(-1)?.[1]).toMatchObject({
      interest_rate: 6,
      minimum_payment_percent: 3,
      loan_term_months: null,
      loan_original_principal: null,
      monthly_payment: null,
    });
  });
});

describe("AccountsManagerView number fields", () => {
  it("leaves a zero balance blank so it can be typed straight away", () => {
    openEdit({ ...mockAccounts[1], current_balance: 0 });
    const balance = screen.getByPlaceholderText("0.00") as HTMLInputElement;
    expect(balance.value).toBe("");
    fireEvent.change(balance, { target: { value: "13" } });
    expect(balance.value).toBe("13");
  });
});

describe("Canadian rules modal", () => {
  it("opens above the account type dropdown", () => {
    openEdit(heloc);
    // The trigger shows the current type; open the dropdown, then its (i) button.
    fireEvent.click(screen.getByRole("button", { expanded: false, name: /Line of Credit/ }));
    fireEvent.click(screen.getByRole("button", { name: "Canadian rules for Line of Credit" }));

    const heading = screen.getAllByRole("heading", { name: "Line of Credit" }).at(-1)!;
    const overlay = heading.closest(".fixed.inset-0") as HTMLElement;
    // Portaled to <body>, so the form modal's stacking context can't trap it.
    expect(overlay.parentElement).toBe(document.body);
    expect(within(overlay).getAllByRole("button", { name: "Close" }).length).toBeGreaterThan(0);
  });
});

describe("AccountsManagerView credit cards", () => {
  const card = (overrides: Partial<Account>): Account => ({
    id: "visa",
    name: "Visa Infinite",
    type: "CREDIT_CARD",
    currency: "CAD",
    current_balance: 3200,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  });

  it("shows the balance as debt and how much credit is left", () => {
    const { container } = render(
      <AccountsManagerView accounts={[card({ credit_limit: 15000 })]} householdMembers={[]} onAccountsModified={vi.fn()} />
    );
    // Debt is named by its label, never by a trailing "owed" or a minus sign.
    expect(container.textContent).toMatch(/Debt\$3,200\.00/);
    expect(container.textContent).not.toMatch(/\bowed\b/);
    expect(screen.getByRole("meter", { name: "Credit used" })).toBeDefined();
    expect(container.textContent).toMatch(/\$11,800 available/);
  });

  it("invites adding a limit when there is none", () => {
    render(<AccountsManagerView accounts={[card({})]} householdMembers={[]} onAccountsModified={vi.fn()} />);
    expect(screen.queryByRole("meter")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add a credit limit to see credit left" }));
    expect(screen.getByText("Amount owed")).toBeDefined();
  });
});

describe("AccountsManagerView on a phone", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps cards read-only and leaves Delete out of the card's sheet", () => {
    mockViewport("phone");
    render(<AccountsManagerView accounts={mockAccounts} householdMembers={mockMembers} onAccountsModified={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit account" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Joint Chequing: details and actions" }));
    const sheet = screen.getByRole("dialog", { name: "Joint Chequing" });
    expect(within(sheet).getByRole("button", { name: "Edit account" })).toBeDefined();
    expect(within(sheet).queryByRole("button", { name: "Delete account" })).toBeNull();
  });

  it("opens a card's sheet with a tap anywhere on the card", () => {
    mockViewport("phone");
    render(<AccountsManagerView accounts={mockAccounts} householdMembers={mockMembers} onAccountsModified={vi.fn()} />);
    fireEvent.click(screen.getByText("Michael TFSA"));
    expect(screen.getByRole("dialog", { name: "Michael TFSA" })).toBeDefined();
  });

  it("shows the inline actions on a tablet, without a delete button", () => {
    mockViewport("tablet");
    render(<AccountsManagerView accounts={mockAccounts} householdMembers={mockMembers} onAccountsModified={vi.fn()} />);
    expect(screen.getAllByRole("button", { name: "Edit account" }).length).toBe(2);
    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();
  });
});

describe("AccountsManagerView cards", () => {
  afterEach(() => clearSession());

  it("shows the balance large, with no category, badge or balance label", () => {
    render(<AccountsManagerView accounts={mockAccounts} householdMembers={mockMembers} onAccountsModified={vi.fn()} />);
    expect(screen.queryByText("Current balance")).toBeNull();
    expect(screen.queryByText(/Tax-Free Growth/i)).toBeNull();
    expect(screen.queryByText(/Registered Tax-Advantaged/i)).toBeNull();
    const figure = screen.getByText(/50,000/).closest("[class*='text-3xl']");
    expect(figure).not.toBeNull();
  });

  it("marks who can see each account with a chip", () => {
    setSession(
      { user_key: "u1", role: "OWNER", can_edit: true, is_owner: true, can_manage_people: true, member_id: "member-1", shared_household: true } as never,
      []
    );
    render(
      <AccountsManagerView
        accounts={[
          { ...mockAccounts[0], visibility: "PRIVATE" },
          { ...mockAccounts[1], visibility: "HOUSEHOLD" },
        ]}
        householdMembers={mockMembers}
        onAccountsModified={vi.fn()}
      />
    );
    expect(screen.getByTitle("Only its owners know it exists.").textContent).toBe("Private");
    expect(screen.getByTitle("Everyone sees it and its transactions.").textContent).toBe("Household");
    expect(screen.getByTitle("Only its owners know it exists.").querySelector("svg")).not.toBeNull();
  });

  it("puts an icon on each visibility choice in the Edit dialog", () => {
    setSession(
      { user_key: "u1", role: "OWNER", can_edit: true, is_owner: true, can_manage_people: true, member_id: "member-1", shared_household: true } as never,
      []
    );
    render(<AccountsManagerView accounts={[mockAccounts[0]]} householdMembers={mockMembers} onAccountsModified={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit account" }));
    const group = screen.getByRole("group", { name: "Who can see it" });
    const rows = within(group).getAllByRole("radio").map((r) => r.closest("label")!);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.querySelector("svg")).not.toBeNull();
  });
});

describe("AccountsManagerView deleting", () => {
  it("deletes only from Edit, after a confirmation in the dialog", async () => {
    vi.mocked(api.deleteAccount).mockClear();
    const onAccountsModified = vi.fn();
    render(<AccountsManagerView accounts={[mockAccounts[1]]} householdMembers={[]} onAccountsModified={onAccountsModified} />);
    expect(screen.queryByRole("button", { name: "Delete account" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit account" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Delete Joint Chequing\?/);
    expect(api.deleteAccount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Keep account" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.deleteAccount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete for good" }));
    await waitFor(() => expect(api.deleteAccount).toHaveBeenCalledWith("acc-2"));
    expect(api.deleteAccount).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onAccountsModified).toHaveBeenCalled());
  });

  it("shows why a delete was refused, in the dialog", async () => {
    vi.mocked(api.deleteAccount).mockRejectedValueOnce(new Error("2025 is closed."));
    render(<AccountsManagerView accounts={[mockAccounts[1]]} householdMembers={[]} onAccountsModified={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit account" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete account" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete for good" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/2025 is closed\./));
  });
});

describe("AccountsManagerView mortgage frequencies and current term", () => {
  const mortgageAcc: Account = {
    id: "mort-1",
    name: "Home Mortgage",
    type: "MORTGAGE",
    currency: "CAD",
    current_balance: 398742.15,
    interest_rate: 4.19,
    compounding: "SEMI_ANNUAL",
    payment_frequency: "ACCELERATED_BIWEEKLY",
    loan_term_months: 264,
    monthly_payment: 1380,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    current_term: {
      id: "term-2",
      account_id: "mort-1",
      start_date: "2025-12-01",
      balance_as_of_date: "2026-11-30",
      balance_as_of: 398742.15,
      interest_rate: 4.19,
      compounding: "SEMI_ANNUAL",
      payment_frequency: "ACCELERATED_BIWEEKLY",
      payment: 1380,
      term_months: 60,
      amortization_months: 264,
    },
  };

  it("pre-populates current_term fields when editing a mid-life mortgage", () => {
    openEdit(mortgageAcc);
    expect((screen.getByLabelText("Amount owed") as HTMLInputElement).value).toBe("398742.15");
    expect((screen.getByLabelText("As of date") as HTMLInputElement).value).toBe("2026-11-30");
    expect((screen.getByLabelText("Term start date") as HTMLInputElement).value).toBe("2025-12-01");
    expect((screen.getByLabelText("Term length (months)") as HTMLInputElement).value).toBe("60");
    expect((screen.getByLabelText("Payment frequency") as HTMLSelectElement).value).toBe("ACCELERATED_BIWEEKLY");
    expect(screen.getByLabelText("Bi-weekly payment (P&I)")).toBeDefined();
    expect(screen.getByRole("button", { name: "Renewing? Start a new term" })).toBeDefined();
  });

  it("updates payment label dynamically and submits current_term on save", async () => {
    vi.mocked(api.updateAccount).mockClear();
    openEdit(mortgageAcc);

    fireEvent.change(screen.getByLabelText("Payment frequency"), {
      target: { value: "WEEKLY" },
    });
    expect(screen.getByLabelText("Weekly payment (P&I)")).toBeDefined();
    expect(screen.getByText(/52 payments a year/)).toBeDefined();

    fireEvent.change(screen.getByLabelText("Weekly payment (P&I)"), {
      target: { value: "690" },
    });
    fireEvent.submit(screen.getByRole("button", { name: "Save changes" }).closest("form")!);

    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(vi.mocked(api.updateAccount).mock.calls.at(-1)?.[1]).toMatchObject({
      payment_frequency: "WEEKLY",
      compounding: "SEMI_ANNUAL",
      current_term: expect.objectContaining({
        start_date: "2025-12-01",
        balance_as_of_date: "2026-11-30",
        balance_as_of: 398742.15,
        payment_frequency: "WEEKLY",
        payment: 690,
        term_months: 60,
      }),
    });
  });
});

describe("AccountsManagerView balance date", () => {
  const chequing = mockAccounts[1];
  const lastUpdate = () => vi.mocked(api.updateAccount).mock.calls.at(-1)?.[1] as Record<string, unknown>;

  it("shows an As of date input when editing a chequing account", () => {
    openEdit(chequing);
    expect(screen.getByLabelText("As of date")).toBeDefined();
    expect(screen.getByLabelText("Current balance")).toBeDefined();
  });

  it("starts from the stored anchor date", () => {
    openEdit({ ...chequing, balance_anchor_date: "2026-03-31" });
    expect((screen.getByLabelText("As of date") as HTMLInputElement).value).toBe("2026-03-31");
  });

  it("does not send the date when only the name changed", async () => {
    vi.mocked(api.updateAccount).mockClear();
    openEdit(chequing);
    fireEvent.change(screen.getByDisplayValue("Joint Chequing"), { target: { value: "Renamed" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save changes" }).closest("form")!);
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(lastUpdate().name).toBe("Renamed");
    expect(lastUpdate()).not.toHaveProperty("balance_as_of_date");
  });

  it("sends the date when the balance changed", async () => {
    vi.mocked(api.updateAccount).mockClear();
    openEdit(chequing);
    fireEvent.change(screen.getByLabelText("Current balance"), { target: { value: "9000" } });
    fireEvent.change(screen.getByLabelText("As of date"), { target: { value: "2026-03-31" } });
    fireEvent.submit(screen.getByRole("button", { name: "Save changes" }).closest("form")!);
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(lastUpdate()).toMatchObject({ current_balance: 9000, balance_as_of_date: "2026-03-31" });
  });
});

describe("AccountsManagerView payment estimate", () => {
  const carLoan: Account = {
    id: "car-1",
    name: "Car loan",
    type: "VEHICLE_LOAN",
    currency: "CAD",
    current_balance: 38995,
    interest_rate: 7.49,
    compounding: "MONTHLY",
    payment_frequency: "MONTHLY",
    loan_term_months: 60,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  const estimate = vi.mocked(api.getLoanPaymentEstimate);

  afterEach(() => {
    estimate.mockReset();
    estimate.mockResolvedValue({ payment: null, first_period_interest: 0, payments_per_year: 12 });
  });

  it("asks the server once typing pauses, keeps the last figure meanwhile, and shows nothing on error", async () => {
    estimate.mockResolvedValueOnce({ payment: 781.19, first_period_interest: 243.39, payments_per_year: 12 });
    openEdit(carLoan);

    // Debounced: nothing is asked for the moment the form opens.
    expect(estimate).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByText(/Estimated from remaining amortization: \$781\.19/)).toBeDefined(),
    );
    expect(estimate).toHaveBeenCalledTimes(1);
    expect(estimate.mock.calls[0][0]).toEqual({
      principal: 38995,
      interest_rate: 7.49,
      compounding: "MONTHLY",
      payment_frequency: "MONTHLY",
      amortization_months: 60,
    });

    // Typing a new rate keystroke by keystroke asks once, for the final value,
    // and the previous estimate stays on screen until the new one arrives.
    estimate.mockResolvedValueOnce({ payment: 790.02, first_period_interest: 251.51, payments_per_year: 12 });
    const rate = screen.getByLabelText("Interest rate (APR %)");
    fireEvent.change(rate, { target: { value: "7.7" } });
    fireEvent.change(rate, { target: { value: "7.74" } });
    expect(screen.getByText(/Estimated from remaining amortization: \$781\.19/)).toBeDefined();
    await waitFor(() =>
      expect(screen.getByText(/Estimated from remaining amortization: \$790\.02/)).toBeDefined(),
    );
    expect(estimate).toHaveBeenCalledTimes(2);
    expect(estimate.mock.calls[1][0]).toMatchObject({ interest_rate: 7.74 });

    // When the estimate can't be had, none is shown.
    estimate.mockRejectedValueOnce(new Error("offline"));
    fireEvent.change(rate, { target: { value: "8" } });
    await waitFor(() => expect(estimate).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByText(/Estimated from remaining amortization/)).toBeNull());
  });

  it("warns when the payment entered doesn't cover a period's interest", async () => {
    estimate.mockResolvedValue({ payment: null, first_period_interest: 243.39, payments_per_year: 12 });
    openEdit({ ...carLoan, monthly_payment: 200 });

    await waitFor(() =>
      expect(screen.getByText(/doesn.t cover one period.s interest \(~\$243\.39\)/)).toBeDefined(),
    );
    expect(estimate.mock.calls.at(-1)?.[0]).toMatchObject({ amortization_months: null });
  });
});
