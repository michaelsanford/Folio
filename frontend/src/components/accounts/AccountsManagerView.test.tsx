import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { AccountsManagerView } from "./AccountsManagerView";
import type { Account, HouseholdMember } from "../../types";
import { api, ApiError } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import { clearSession, setSession } from "../../utils/session";

vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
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
    fireEvent.click(screen.getAllByRole("button", { name: /^Edit / })[1]);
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

const submitForm = () => fireEvent.submit(document.getElementById("account-form")!);

function openEdit(account: Account) {
  render(
    <AccountsManagerView accounts={[account]} householdMembers={[]} onAccountsModified={vi.fn()} />
  );
  fireEvent.click(screen.getByRole("button", { name: /^Edit / }));
}

describe("AccountsManagerView line of credit", () => {
  it("has no term or original principal, and defaults to an interest-only minimum", () => {
    openEdit(heloc);
    expect(screen.queryByText("Term (months)")).toBeNull();
    expect(screen.queryByText("Original principal")).toBeNull();
    expect(screen.getByRole("button", { name: "Interest only" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByLabelText("Minimum payment, percent of balance")).toBeNull();
    // 24,000 at 6% is 120 a month in interest.
    expect(screen.getByText(/At today's balance the minimum is about/).textContent).toMatch(/120/);
  });

  it("saves a percentage minimum and clears the term-loan fields", async () => {
    openEdit(heloc);
    fireEvent.click(screen.getByRole("button", { name: "% of balance" }));
    fireEvent.change(screen.getByLabelText("Minimum payment, percent of balance"), {
      target: { value: "3" },
    });
    // Submit the form directly: jsdom's step validation misjudges 6 as off a 0.01 step.
    submitForm();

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

    const rules = screen.getByRole("dialog", { name: /Line of Credit/ });
    // A dialog of its own, above the account form and the dropdown.
    expect(within(rules).getAllByRole("button", { name: "Close" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("dialog").length).toBe(2);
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

    expect(screen.queryByRole("button", { name: /^Delete account/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Joint Chequing: details and actions" }));
    const sheet = screen.getByRole("dialog", { name: "Joint Chequing" });
    expect(within(sheet).getByRole("button", { name: /^Edit / })).toBeDefined();
    expect(within(sheet).queryByRole("button", { name: /^Delete account/ })).toBeNull();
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
    expect(screen.getAllByRole("button", { name: /^Edit / }).length).toBe(2);
    expect(screen.queryByRole("button", { name: /^Delete account/ })).toBeNull();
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
    fireEvent.click(screen.getByRole("button", { name: /^Edit / }));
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
    expect(screen.queryByRole("button", { name: /^Delete account/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Edit / }));
    fireEvent.click(screen.getByRole("button", { name: /^Delete account/ }));
    expect(screen.getByRole("alert").textContent).toMatch(/Delete Joint Chequing\?/);
    expect(api.deleteAccount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Keep account" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.deleteAccount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /^Delete account/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Delete for good/ }));
    await waitFor(() => expect(api.deleteAccount).toHaveBeenCalledWith("acc-2"));
    expect(api.deleteAccount).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onAccountsModified).toHaveBeenCalled());
  });

  it("shows why a delete was refused, in the dialog", async () => {
    vi.mocked(api.deleteAccount).mockRejectedValueOnce(new ApiError("2025 is closed.", 409));
    render(<AccountsManagerView accounts={[mockAccounts[1]]} householdMembers={[]} onAccountsModified={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit / }));
    fireEvent.click(screen.getByRole("button", { name: /^Delete account/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Delete for good/ }));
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
    submitForm();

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
    submitForm();
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(lastUpdate().name).toBe("Renamed");
    expect(lastUpdate()).not.toHaveProperty("balance_as_of_date");
  });

  it("sends the date when the balance changed", async () => {
    vi.mocked(api.updateAccount).mockClear();
    openEdit(chequing);
    fireEvent.change(screen.getByLabelText("Current balance"), { target: { value: "9000" } });
    fireEvent.change(screen.getByLabelText("As of date"), { target: { value: "2026-03-31" } });
    submitForm();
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

describe("AccountsManagerView account dialog", () => {
  const stubAlert = () => {
    const alert = vi.fn();
    vi.stubGlobal("alert", alert);
    return alert;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("is a dialog named by its title, closes on Escape and gives focus back", () => {
    render(<AccountsManagerView accounts={[mockAccounts[1]]} householdMembers={[]} onAccountsModified={vi.fn()} />);
    const edit = screen.getByRole("button", { name: /^Edit / });
    edit.focus();
    fireEvent.click(edit);
    const dialog = screen.getByRole("dialog", { name: "Edit account" });
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(edit);
  });

  it("shows a failed save inline and never calls alert()", async () => {
    const alert = stubAlert();
    vi.mocked(api.updateAccount).mockRejectedValueOnce(new ApiError("That name is taken.", 409));
    openEdit(mockAccounts[1]);
    submitForm();
    const message = await screen.findByRole("alert");
    expect(message.textContent).toBe("Couldn't save the account. That name is taken.");
    expect(alert).not.toHaveBeenCalled();
  });

  it("says Saving… and disables Save while the request runs", async () => {
    let finish: (v?: unknown) => void = () => {};
    vi.mocked(api.updateAccount).mockImplementationOnce(() => new Promise((r) => (finish = r)) as never);
    openEdit(mockAccounts[1]);
    submitForm();
    const save = await screen.findByRole("button", { name: "Saving…" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    finish({});
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("names the account in its delete button", () => {
    openEdit(mockAccounts[1]);
    expect(screen.getByRole("button", { name: "Delete account Joint Chequing" })).toBeDefined();
  });

  it("opens the icon picker as a dialog over the form", async () => {
    const alert = stubAlert();
    openEdit(mockAccounts[1]);
    fireEvent.click(within(screen.getByRole("dialog", { name: "Edit account" })).getByRole("button", { name: "Change icon and colour" }));
    const picker = screen.getByRole("dialog", { name: "Account icon and colour" });
    expect(screen.getAllByRole("dialog").length).toBe(2);
    fireEvent.click(within(picker).getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Account icon and colour" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Edit account" })).toBeDefined();
    expect(alert).not.toHaveBeenCalled();
  });

  it("reports a failed icon change on a card inside the picker", async () => {
    const alert = stubAlert();
    vi.mocked(api.updateAccount).mockRejectedValueOnce(new ApiError("Try again later.", 500));
    render(<AccountsManagerView accounts={[mockAccounts[1]]} householdMembers={[]} onAccountsModified={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Change icon and colour" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    const message = await screen.findByRole("alert");
    expect(message.textContent).toBe("Couldn't save the icon. Try again later.");
    expect(screen.getByRole("dialog", { name: "Account icon and colour" })).toBeDefined();
    expect(alert).not.toHaveBeenCalled();
  });

  it("marks the chosen visibility and owners", () => {
    setSession({ member_id: "member-1", shared_household: true } as never, []);
    render(<AccountsManagerView accounts={[mockAccounts[1]]} householdMembers={mockMembers} onAccountsModified={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit / }));
    const group = screen.getByRole("group", { name: "Who can see it" });
    const radios = within(group).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.filter((r) => r.checked).length).toBe(1);
    fireEvent.click(radios[1]);
    expect(radios[1].checked).toBe(true);
    expect(screen.getByRole("button", { name: /Sarah/ }).getAttribute("aria-pressed")).toBe("true");
    clearSession();
  });

  it("operates the institution autocomplete by keyboard and closes it on Escape", () => {
    openEdit(mockAccounts[1]);
    const input = screen.getByRole("combobox", { name: "Institution" }) as HTMLInputElement;
    expect(input.getAttribute("aria-expanded")).toBe("false");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const listbox = screen.getByRole("listbox", { name: "Institutions" });
    expect(input.getAttribute("aria-controls")).toBe(listbox.id);
    const options = within(listbox).getAllByRole("option");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).toBe(options[1].id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(input.value.length).toBeGreaterThan(0);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeDefined();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    // Escape closed the list only: the dialog is still up.
    expect(screen.getByRole("dialog", { name: "Edit account" })).toBeDefined();
  });

  it("closes the account type list on Escape, keeping the dialog", () => {
    openEdit(mockAccounts[1]);
    const trigger = screen.getByRole("button", { name: /Account type/ });
    fireEvent.click(trigger);
    expect(screen.getByRole("listbox", { name: "Account types" })).toBeDefined();
    expect(screen.getAllByRole("option").some((o) => o.getAttribute("aria-selected") === "true")).toBe(true);
    fireEvent.keyDown(screen.getByPlaceholderText("Search account types"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole("dialog", { name: "Edit account" })).toBeDefined();
  });
});

describe("AccountsManagerView saving and currencies", () => {
  const save = async (account: Account, change: () => void) => {
    vi.mocked(api.updateAccount).mockClear();
    openEdit(account);
    change();
    submitForm();
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    // As the server receives it: undefined fields are not sent at all.
    return JSON.parse(JSON.stringify(vi.mocked(api.updateAccount).mock.calls.at(-1)![1])) as Record<string, unknown>;
  };
  const rename = () => fireEvent.change(screen.getByLabelText(/Account name/i), { target: { value: "New name" } });
  const chequing: Account = {
    ...mockAccounts[1],
    owner_member_ids: [],
    institution: "Example Bank",
    account_number_mask: "1234",
  };
  const loan: Account = {
    ...chequing,
    id: "acc-loan",
    name: "Boat loan",
    type: "VEHICLE_LOAN",
    current_balance: 9000,
    interest_rate: 6,
    loan_origination_date: "2025-01-01T00:00:00",
    current_term: {
      id: "t-1",
      account_id: "acc-loan",
      start_date: "2025-01-01",
      balance_as_of_date: "2025-01-01",
      balance_as_of: 10000,
      interest_rate: 6,
      compounding: "MONTHLY",
      payment_frequency: "MONTHLY",
      payment: 300,
      term_months: 36,
      amortization_months: 36,
    } as Account["current_term"],
  };

  it("does not send the balance when only the name changed", async () => {
    const sent = await save(chequing, rename);
    expect(sent.name).toBe("New name");
    expect(sent).not.toHaveProperty("current_balance");
    expect(sent).not.toHaveProperty("balance_as_of_date");
  });

  it("does not send a loan's untouched term, which would put its old balance back", async () => {
    const sent = await save(loan, rename);
    expect(sent).not.toHaveProperty("current_balance");
    expect(sent).not.toHaveProperty("current_term");
  });

  it("sends cleared optional fields as null", async () => {
    const sent = await save(loan, () => {
      fireEvent.change(screen.getByDisplayValue("Example Bank"), { target: { value: "" } });
      fireEvent.change(screen.getByDisplayValue("1234"), { target: { value: "" } });
      fireEvent.change(screen.getByLabelText(/Origination date/i), { target: { value: "" } });
    });
    expect(sent).toMatchObject({ institution: null, account_number_mask: null, loan_origination_date: null });
  });

  it("shows each account in its own currency and the totals in the household's", () => {
    const usd: Account = { ...chequing, id: "acc-usd", name: "US chequing", currency: "USD", current_balance: 1000 };
    const eur: Account = { ...usd, id: "acc-eur", name: "Euro chequing", currency: "EUR" };
    render(
      <AccountsManagerView accounts={[chequing, usd, eur]} fxRates={{ CAD: 1, USD: 1.4 }} onAccountsModified={vi.fn()} />
    );
    expect(screen.getByText("US chequing").closest(".border-b")!.textContent).toContain("US$1,000.00");
    expect(screen.getByText("Net position").parentElement!.textContent).toContain("$9,900.00");
    expect(screen.getByText("Not included: balances in EUR (no exchange rate yet).")).toBeDefined();
  });
});

describe("AccountsManagerView payment due day", () => {
  const visa: Account = {
    id: "visa",
    name: "Visa Infinite",
    type: "CREDIT_CARD",
    currency: "CAD",
    current_balance: 3200,
    payment_due_day: 21,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
  const field = () => screen.getByLabelText("Payment due day (optional)") as HTMLInputElement;
  const sent = () => vi.mocked(api.updateAccount).mock.calls[0][1];

  afterEach(() => vi.mocked(api.updateAccount).mockClear());

  it("shows the saved day with its helper and saves a new one", async () => {
    openEdit(visa);
    expect(field().value).toBe("21");
    const described = field().getAttribute("aria-describedby")!;
    expect(document.getElementById(described)!.textContent).toBe(
      "Day of the month your card payment is due. Used in the cash flow forecast."
    );
    fireEvent.change(field(), { target: { value: "5" } });
    submitForm();
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(sent().payment_due_day).toBe(5);
  });

  it("sends null when cleared", async () => {
    openEdit(visa);
    fireEvent.change(field(), { target: { value: "" } });
    submitForm();
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(sent().payment_due_day).toBeNull();
  });

  it("does not save a day that is not a whole number from 1 to 31", () => {
    openEdit(visa);
    for (const value of ["0", "32", "1.5"]) {
      fireEvent.change(field(), { target: { value } });
      expect(screen.getByText("Enter a whole number from 1 to 31.")).toBeDefined();
      submitForm();
    }
    expect(api.updateAccount).not.toHaveBeenCalled();
  });

  it("is absent and not sent for other account types", async () => {
    openEdit(mockAccounts[1]);
    expect(screen.queryByLabelText("Payment due day (optional)")).toBeNull();
    submitForm();
    await waitFor(() => expect(api.updateAccount).toHaveBeenCalled());
    expect(sent().payment_due_day).toBeUndefined();
  });
});

describe("AccountsManagerView reconciling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearSession();
    window.history.replaceState(null, "", "/");
  });

  const card: Account = { ...mockAccounts[1], id: "acc-3", name: "Visa", type: "CREDIT_CARD" };
  const view = () => render(<AccountsManagerView accounts={[...mockAccounts, card]} onAccountsModified={vi.fn()} />);

  it("offers Reconcile on eligible accounts only, as a link to the screen", () => {
    view();
    expect(screen.getByRole("link", { name: "Reconcile Joint Chequing" }).getAttribute("href")).toBe(
      "/?view=ledger&account=acc-2&section=reconcile",
    );
    expect(screen.getByRole("link", { name: "Reconcile Visa" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Reconcile Michael TFSA" })).toBeNull();
  });

  it("offers nothing to a viewer", () => {
    setSession({ can_edit: false } as never, []);
    view();
    expect(screen.queryByRole("link", { name: /^Reconcile/ })).toBeNull();
  });

  it("is in the sheet on a phone", () => {
    mockViewport("phone");
    view();
    fireEvent.click(screen.getByRole("button", { name: "Joint Chequing: details and actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Reconcile" }));
    expect(window.location.search).toBe("?view=ledger&account=acc-2&section=reconcile");
  });
});
