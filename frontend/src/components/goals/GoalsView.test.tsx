import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import React from "react";
import { GoalsView } from "./GoalsView";
import { CRA_URLS } from "../../constants/canadianAccountTypes";
import { api } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import { requestNewGoal } from "../../utils/newGoal";
import { clearSession, setSession } from "../../utils/session";
import type { Account, CraSummaryResponse, Goal, HouseholdMember } from "../../types";

vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
  api: {
    goals: {
      getGoals: vi.fn().mockResolvedValue([]),
      getCraLimits: vi.fn().mockResolvedValue({
        tax_year: 2026,
        tfsa_annual_limit: 7000,
        fhsa_annual_limit: 8000,
        fhsa_lifetime_limit: 40000,
        tfsa_contributed: 0,
        tfsa_remaining_room: 7000,
        fhsa_contributed: 0,
        fhsa_remaining_room: 8000,
        notes: "",
      }),
      createGoal: vi.fn(),
      updateGoal: vi.fn(),
      deleteGoal: vi.fn(),
      getEmergencyFundCalc: vi.fn().mockResolvedValue({
        months: 6,
        lookback_months: 6,
        monthly_fixed_expense: 3000,
        suggested_target: 18000,
        total_spent_in_period: 18000,
        categories: [],
      }),
    },
  },
}));

describe("GoalsView", () => {
  it("renders without crashing", async () => {
    render(
      <GoalsView
        accounts={[]}
        categories={[]}
        householdMembers={[]}
        onDataModified={vi.fn()}
      />
    );
    expect(await screen.findByRole("heading", { level: 1, name: "Goals" })).toBeDefined();
    await waitFor(() => {
      expect(api.goals.getGoals).toHaveBeenCalled();
    });
  });

  it("holds one loading state until goals and contribution room have both answered", async () => {
    render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} onDataModified={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toContain("Loading goals");
    expect(screen.queryByText("No goals yet")).toBeNull();
    expect(screen.queryByText(/TFSA contribution room/)).toBeNull();

    expect(await screen.findByText("No goals yet")).toBeDefined();
    expect(screen.getByText(/TFSA contribution room/)).toBeDefined();
  });

  it("shows subtle CRA rule icons on TFSA and FHSA room cards that link to Canada.ca in a new tab", async () => {
    render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} onDataModified={vi.fn()} />);

    const tfsaTrigger = await screen.findByRole("button", { name: "TFSA CRA contribution room rules" });
    fireEvent.click(tfsaTrigger);
    const tfsaLink = screen.getByRole("link", { name: /CRA TFSA contribution rules/i });
    expect(tfsaLink.getAttribute("href")).toBe(CRA_URLS.tfsaContributing);
    expect(tfsaLink.getAttribute("target")).toBe("_blank");
    expect(tfsaLink.getAttribute("rel")).toBe("noopener noreferrer");

    const fhsaTrigger = screen.getByRole("button", { name: "FHSA CRA contribution room rules" });
    fireEvent.click(fhsaTrigger);
    const fhsaLink = screen.getByRole("link", { name: /CRA FHSA contribution rules/i });
    expect(fhsaLink.getAttribute("href")).toBe(CRA_URLS.fhsaContributing);
    expect(fhsaLink.getAttribute("target")).toBe("_blank");
    expect(fhsaLink.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("suggests checking the room when more than this year's amount went in, without calling it an excess", async () => {
    vi.mocked(api.goals.getCraLimits).mockResolvedValueOnce({
      tax_year: 2026,
      tfsa_annual_limit: 7000,
      fhsa_annual_limit: 8000,
      fhsa_lifetime_limit: 40000,
      tfsa_contributed: 8500,
      tfsa_remaining_room: -1500,
      fhsa_contributed: 9500,
      fhsa_remaining_room: -1500,
      notes: "",
    });

    render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} onDataModified={vi.fn()} />);

    const tfsaWarn = await screen.findByRole("button", { name: "Check your TFSA contribution room" });
    const fhsaWarn = screen.getByRole("button", { name: "Check your FHSA contribution room" });

    expect(screen.queryByText(/over limit/i)).toBeNull();
    expect(screen.queryByText(/1% per month penalty tax/i)).toBeNull();

    fireEvent.click(tfsaWarn);
    expect(screen.getByText(/1% per month penalty tax applies only to a real excess/i)).toBeDefined();
    const tfsaExcessLink = screen.getByRole("link", { name: /CRA TFSA excess rules/i });
    expect(tfsaExcessLink.getAttribute("href")).toBe(CRA_URLS.tfsaOvercontribute);
    expect(tfsaExcessLink.getAttribute("target")).toBe("_blank");
    expect(tfsaExcessLink.getAttribute("rel")).toBe("noopener noreferrer");

    fireEvent.click(fhsaWarn);
    expect(screen.getByText(/1% per month tax penalty applies only to a real excess/i)).toBeDefined();
    const fhsaExcessLink = screen.getByRole("link", { name: /CRA FHSA excess rules/i });
    expect(fhsaExcessLink.getAttribute("href")).toBe(CRA_URLS.fhsaOvercontribute);
    expect(fhsaExcessLink.getAttribute("target")).toBe("_blank");
    expect(fhsaExcessLink.getAttribute("rel")).toBe("noopener noreferrer");
  });
});

const longNotes = "Save for the down payment on a house in the city, including closing costs and land transfer tax";
const goal: Goal = {
  id: "g-1",
  name: "A very long goal name that should wrap rather than be cut off on a phone",
  type: "SAVINGS",
  target_amount: 50000,
  current_amount: 1000,
  effective_current_amount: 1000,
  progress_percentage: 2,
  notes: longNotes,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

describe("GoalsView on a phone", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the full name and notes, and moves Edit and Delete into a sheet", async () => {
    mockViewport("phone");
    vi.mocked(api.goals.getGoals).mockResolvedValue([goal]);
    const confirmSpy = vi.fn().mockReturnValue(true);
    vi.stubGlobal("confirm", confirmSpy);
    vi.mocked(api.goals.deleteGoal).mockResolvedValue(undefined as never);
    render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} onDataModified={vi.fn()} />);

    const name = await screen.findByText(goal.name);
    expect(name.className).not.toContain("truncate");
    expect(screen.getByText(longNotes).className).not.toContain("line-clamp");
    expect(screen.queryByRole("button", { name: "Delete goal" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: `${goal.name}: actions` }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete goal" }));
    const confirmDialog = await screen.findByRole("dialog", { name: `Delete the ${goal.name} goal?` });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Delete goal" }));
    await waitFor(() => expect(api.goals.deleteGoal).toHaveBeenCalledWith("g-1"));
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});

const renderView = (props: Partial<React.ComponentProps<typeof GoalsView>> = {}) =>
  render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} onDataModified={vi.fn()} {...props} />);

describe("GoalsView for a view-only person", () => {
  beforeEach(() => {
    setSession({ user_key: "k", role: "VIEWER", can_edit: false, is_owner: false, can_manage_people: false }, []);
    vi.mocked(api.goals.getGoals).mockResolvedValue([goal]);
  });
  afterEach(() => {
    clearSession();
    vi.unstubAllGlobals();
  });

  it.each(["phone", "desktop"] as const)("shows goals without any way to change them (%s)", async (size) => {
    if (size === "phone") mockViewport("phone");
    renderView();
    expect(await screen.findByText(goal.name)).toBeDefined();
    expect(await screen.findByText(/TFSA contribution room/)).toBeDefined();
    expect(screen.queryByRole("button", { name: /Track as a goal|New goal|: actions|^Edit|^Delete/ })).toBeNull();

    // The calculator still works; only saving its result is left out.
    fireEvent.click(screen.getByRole("button", { name: /emergency fund/i }));
    expect(await screen.findByText("Categories in the target")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Save as emergency goal/ })).toBeNull();
  });
});

describe("GoalsView states", () => {
  beforeEach(() => {
    vi.stubGlobal("alert", vi.fn());
    vi.mocked(api.goals.getGoals).mockReset().mockResolvedValue([]);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("marks loading as busy", () => {
    renderView();
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
  });

  it("shows a load error with Retry that refetches", async () => {
    vi.mocked(api.goals.getGoals).mockRejectedValueOnce(new Error("boom"));
    renderView();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load your goals");
    vi.mocked(api.goals.getGoals).mockResolvedValueOnce([goal]);
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(goal.name)).toBeDefined();
    expect(api.goals.getGoals).toHaveBeenCalledTimes(2);
  });

  it("says when nothing matches the filter and offers to clear it", async () => {
    vi.mocked(api.goals.getGoals).mockResolvedValueOnce([goal]);
    renderView();
    const chip = await screen.findByRole("button", { name: /General savings/ });
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    vi.mocked(api.goals.getGoals).mockResolvedValue([]);
    fireEvent.click(chip);
    expect(await screen.findByText("No goals match this filter")).toBeDefined();
    vi.mocked(api.goals.getGoals).mockResolvedValue([goal]);
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText(goal.name)).toBeDefined();
  });

  it("explains the first action when there are no goals", async () => {
    renderView();
    expect(await screen.findByText("No goals yet")).toBeDefined();
    expect(screen.getByRole("button", { name: "Create goal" })).toBeDefined();
  });

  it("sets the page title and restores it", async () => {
    document.title = "Before";
    const { unmount } = renderView();
    expect(document.title).toBe("Goals · Folio");
    unmount();
    expect(document.title).toBe("Before");
  });

  it("takes the TFSA target from the server's limit", async () => {
    vi.mocked(api.goals.getCraLimits).mockResolvedValueOnce({
      tax_year: 2026,
      tfsa_annual_limit: 7345,
      fhsa_annual_limit: 8000,
      fhsa_lifetime_limit: 40000,
      tfsa_contributed: 0,
      tfsa_remaining_room: 7345,
      fhsa_contributed: 0,
      fhsa_remaining_room: 8000,
      notes: "",
    });
    renderView();
    const track = (await screen.findAllByRole("button", { name: /Track as a goal/ }))[0];
    fireEvent.click(track);
    const dialog = await screen.findByRole("dialog", { name: "New goal" });
    expect((within(dialog).getByLabelText(/Target amount/) as HTMLInputElement).value).toBe("7345");
  });

  it("shows a save error inline, once, without alert, and says Saving…", async () => {
    let reject!: (e: Error) => void;
    vi.mocked(api.goals.createGoal).mockReset().mockReturnValue(new Promise((_, r) => (reject = r)) as never);
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "Create goal" }));
    const dialog = await screen.findByRole("dialog", { name: "New goal" });
    fireEvent.change(within(dialog).getByLabelText(/Goal name/), { target: { value: "Trip" } });
    const save = within(dialog).getByRole("button", { name: "Create goal" });
    expect(save).toBeDefined();
    fireEvent.submit(dialog.querySelector("form")!);
    expect(await within(dialog).findByRole("button", { name: "Saving…" })).toHaveProperty("disabled", true);
    reject(new Error("nope"));
    const err = await within(dialog).findByRole("alert");
    expect(err.textContent).toContain("Couldn't save the goal.");
    expect(api.goals.createGoal).toHaveBeenCalledTimes(1);
    expect(window.alert).not.toHaveBeenCalled();
  });

  it("makes one request per emergency fund category toggle", async () => {
    vi.mocked(api.goals.getEmergencyFundCalc).mockReset().mockResolvedValue({
      months: 6,
      lookback_months: 6,
      monthly_fixed_expense: 3000,
      suggested_target: 18000,
      total_spent_in_period: 18000,
      categories: [{ category_id: "c1", category_name: "Dining", monthly_average: 200 }],
    } as never);
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "Emergency fund calculator" }));
    const box = await screen.findByRole("checkbox", { name: "Include Dining in the target" });
    expect(api.goals.getEmergencyFundCalc).toHaveBeenCalledTimes(1);
    fireEvent.click(box);
    await waitFor(() => expect(api.goals.getEmergencyFundCalc).toHaveBeenCalledTimes(2));
    expect(api.goals.getEmergencyFundCalc).toHaveBeenLastCalledWith(3, 6, ["c1"]);
  });
});

const craFor = (overrides: Partial<CraSummaryResponse> = {}): CraSummaryResponse => ({
  tax_year: 2026,
  tfsa_annual_limit: 7000,
  fhsa_annual_limit: 8000,
  fhsa_lifetime_limit: 40000,
  tfsa_contributed: 0,
  tfsa_remaining_room: 7000,
  fhsa_contributed: 0,
  fhsa_remaining_room: 8000,
  notes: "",
  ...overrides,
});
const members: HouseholdMember[] = ["Robin", "Kim"].map((name, i) => ({
  id: `m-${i + 1}`,
  name,
  color: "#3B82F6",
  role: "Member",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
}));
const carLoan: Account = {
  id: "acc-loan",
  name: "Car loan",
  type: "VEHICLE_LOAN",
  currency: "USD",
  current_balance: 6000,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const roomCard = (kind: string) =>
  screen.getByRole("heading", { name: new RegExp(`${kind} contribution room`) }).closest("section")!;

describe("GoalsView figures", () => {
  beforeEach(() => {
    mockViewport("desktop");
    vi.mocked(api.goals.getGoals).mockReset().mockResolvedValue([]);
    vi.mocked(api.goals.getCraLimits).mockReset().mockResolvedValue(craFor());
    vi.mocked(api.goals.updateGoal).mockReset().mockResolvedValue({} as never);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("measures the household against everyone's limit, and warns when one person went over", async () => {
    const row = { annual_limit: 7000, remaining_annual_room: 0, notes: "" };
    vi.mocked(api.goals.getCraLimits).mockResolvedValue(
      craFor({
        tfsa_total_limit: 14000,
        tfsa_contributed: 9000,
        tfsa_remaining_room: 7000,
        limits: [
          { ...row, account_type: "TFSA", year_to_date_contributions: 9000, exceeds_annual_amount: true, is_over_limit: false },
          { ...row, account_type: "TFSA", year_to_date_contributions: 0, exceeds_annual_amount: false, is_over_limit: false },
        ],
      })
    );
    renderView();
    expect(await screen.findByRole("button", { name: "Check your TFSA contribution room" })).toBeDefined();
    expect(roomCard("TFSA").textContent).toContain("of $14,000 this year");
    expect(screen.queryByRole("button", { name: "Check your FHSA contribution room" })).toBeNull();
  });

  it("calls an FHSA excess an excess only when it is certain", async () => {
    vi.mocked(api.goals.getCraLimits).mockResolvedValue(
      craFor({
        fhsa_contributed: 17000,
        fhsa_remaining_room: 0,
        limits: [
          {
            account_type: "FHSA",
            annual_limit: 8000,
            year_to_date_contributions: 17000,
            remaining_annual_room: 0,
            exceeds_annual_amount: true,
            is_over_limit: true,
            notes: "",
          },
        ],
      })
    );
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "FHSA CRA excess contribution warning" }));
    expect(screen.getByText(/over the most anyone can have/)).toBeDefined();
  });

  it("labels a debt goal by what is paid off and what is left to pay", async () => {
    vi.mocked(api.goals.getGoals).mockResolvedValue([
      {
        ...goal,
        name: "Clear the car loan",
        type: "DEBT_PAYOFF",
        target_amount: 10000,
        effective_current_amount: 4000,
        progress_percentage: 40,
        linked_account_id: "acc-loan",
      },
    ]);
    renderView({ accounts: [carLoan] });
    await screen.findByText("Clear the car loan");
    expect(screen.getByText("Paid off")).toBeDefined();
    expect(screen.getByText("Left to pay")).toBeDefined();
    expect(screen.getByText("Debt to clear")).toBeDefined();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.getByText("Linked account: Car loan").parentElement!.textContent).toContain("US$6,000");
    expect(screen.queryByText(/Manual tracking/)).toBeNull();
  });

  it("sends cleared fields as null when editing, so they don't come back", async () => {
    vi.mocked(api.goals.getGoals).mockResolvedValue([
      { ...goal, target_date: "2027-01-01", linked_account_id: "acc-loan", owner_member_id: "m-1" },
    ]);
    renderView({ accounts: [carLoan], householdMembers: members });
    fireEvent.click(await screen.findByRole("button", { name: `Edit the ${goal.name} goal` }));
    fireEvent.change(screen.getByLabelText("Target date (optional)"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Notes (optional)"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Linked account (optional)"), { target: { value: "" } });
    fireEvent.submit(screen.getByLabelText("Goal name *").closest("form")!);
    await waitFor(() => expect(api.goals.updateGoal).toHaveBeenCalled());
    expect(vi.mocked(api.goals.updateGoal).mock.calls[0][1]).toMatchObject({
      target_date: null,
      notes: null,
      linked_account_id: null,
      owner_member_id: "m-1",
    });
  });

  it("drops a slow reply for the person chosen before", async () => {
    renderView({ householdMembers: members });
    await screen.findByText("No goals yet");
    const goalReplies = new Map<string | undefined, (g: Goal[]) => void>();
    const craReplies = new Map<string | undefined, (c: CraSummaryResponse) => void>();
    vi.mocked(api.goals.getGoals).mockImplementation((_type, id) => new Promise((r) => goalReplies.set(id, r)));
    vi.mocked(api.goals.getCraLimits).mockImplementation((id) => new Promise((r) => craReplies.set(id, r)));
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Household" }));
      fireEvent.click(screen.getByRole("option", { name: new RegExp(name) }));
    };
    choose("Robin");
    choose("Kim");
    expect(screen.queryByText(/TFSA contribution room/)).toBeNull();
    await act(async () => {
      goalReplies.get("m-2")!([{ ...goal, name: "Kim's goal" }]);
      craReplies.get("m-2")!(craFor({ tfsa_contributed: 222 }));
    });
    await act(async () => {
      goalReplies.get("m-1")!([{ ...goal, name: "Robin's goal" }]);
      craReplies.get("m-1")!(craFor({ tfsa_contributed: 111 }));
    });
    expect(screen.getByText("Kim's goal")).toBeDefined();
    expect(screen.queryByText("Robin's goal")).toBeNull();
    expect(roomCard("TFSA").textContent).toContain("$222.00");
  });
});

describe("Net worth goals", () => {
  const worth: Goal = {
    ...goal,
    id: "g-nw",
    name: "Half a million",
    type: "NET_WORTH",
    notes: null,
    target_amount: 500000,
    current_amount: 0,
    effective_current_amount: -20000,
    progress_percentage: 0,
  };

  beforeEach(() => {
    vi.mocked(api.goals.getGoals).mockReset().mockResolvedValue([]);
    vi.mocked(api.goals.getCraLimits).mockReset().mockResolvedValue(craFor());
    vi.mocked(api.goals.createGoal).mockReset();
  });

  it("shows the real total, even below zero, and what is left to go", async () => {
    vi.mocked(api.goals.getGoals).mockResolvedValueOnce([worth]);
    render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} />);
    expect(await screen.findByText("Half a million")).toBeDefined();
    expect(screen.getByText("Net worth today")).toBeDefined();
    expect(screen.getByText("Left to go").nextElementSibling?.textContent).toBe("$520,000");
    expect(screen.queryByText(/Manual tracking/)).toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("0");
  });

  it("opens the form the dashboard asked for, with no account or amount to enter", async () => {
    vi.mocked(api.goals.createGoal).mockResolvedValueOnce(worth);
    requestNewGoal("NET_WORTH");
    render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} />);
    const form = within(await screen.findByRole("dialog", { name: "New goal" }));
    expect((form.getByLabelText("Goal type") as HTMLSelectElement).value).toBe("NET_WORTH");
    expect(form.queryByLabelText(/Linked account/)).toBeNull();
    expect(form.queryByLabelText(/Current amount/)).toBeNull();
    fireEvent.change(form.getByLabelText("Goal name *"), { target: { value: "Half a million" } });
    fireEvent.change(form.getByLabelText("Target amount (CAD) *"), { target: { value: "500000" } });
    fireEvent.submit(form.getByLabelText("Goal name *").closest("form")!);
    await waitFor(() => expect(api.goals.createGoal).toHaveBeenCalled());
    expect(vi.mocked(api.goals.createGoal).mock.lastCall![0]).toMatchObject({
      type: "NET_WORTH",
      target_amount: 500000,
      current_amount: 0,
      linked_account_id: undefined,
    });
  });

  it("starts an emergency fund from the calculator, once", async () => {
    requestNewGoal("EMERGENCY_FUND");
    const { unmount } = render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} />);
    expect(await screen.findByRole("dialog", { name: "Emergency fund calculator" })).toBeDefined();
    unmount();
    render(<GoalsView accounts={[]} categories={[]} householdMembers={[]} />);
    expect(await screen.findByText("No goals yet")).toBeDefined();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
