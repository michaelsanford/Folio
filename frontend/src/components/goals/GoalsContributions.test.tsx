import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { GoalsView } from "./GoalsView";
import { ApiError, api } from "../../services/api";
import { clearSession, setSession } from "../../utils/session";
import { formatDate } from "../../utils/format";
import type { Account, CraSummaryResponse, Goal, HouseholdMember, MyContributionRoom } from "../../types";

vi.mock("../../services/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/api")>()),
  api: {
    goals: { getGoals: vi.fn(), getCraLimits: vi.fn(), createGoal: vi.fn(), updateGoal: vi.fn() },
    myRoom: { get: vi.fn(), save: vi.fn(), remove: vi.fn() },
  },
}));

const summary: CraSummaryResponse = {
  tax_year: 2026,
  tfsa_annual_limit: 7000,
  fhsa_annual_limit: 8000,
  fhsa_lifetime_limit: 40000,
  tfsa_contributed: 1500,
  tfsa_remaining_room: 5500,
  fhsa_contributed: 0,
  fhsa_remaining_room: 8000,
  notes: "",
  rrsp_year: 2026,
  rrsp_annual_limit: 33810,
  rrsp_window_start: "2026-03-03",
  rrsp_window_end: "2027-03-01",
  rrsp: [{ year: 2026, contributed: 1200, window_start: "2026-03-03", window_end: "2027-03-01" }],
  resp: [
    {
      account_id: "r1", account_name: "Kid's RESP", owner_member_ids: ["kid"], contributed: 1000,
      lifetime_contributions: 9000, lifetime_limit: 50000, exceeds_lifetime_amount: false,
      estimated_grant: 200, more_for_full_grant: 1500,
    },
    {
      account_id: "r2", account_name: "Other RESP", owner_member_ids: ["kid"], contributed: 2500,
      lifetime_contributions: 2500, lifetime_limit: 50000, exceeds_lifetime_amount: false,
      estimated_grant: 500, more_for_full_grant: 0,
    },
  ],
};

const myRoom = (tfsa: number | null): MyContributionRoom => ({
  linked: true,
  year: 2026,
  plans: (["TFSA", "FHSA", "RRSP"] as const).map((plan) => {
    const room = plan === "TFSA" ? tfsa : null;
    return {
      plan, year: 2026, window_start: "2026-01-01", window_end: "2026-12-31", room, contributed: 1500,
      remaining: room === null ? null : room - 1500,
    };
  }),
});

const members = [
  { id: "me", name: "Robin" },
  { id: "sam", name: "Sam" },
] as HouseholdMember[];

const account = (id: string, type: string, owner: string) =>
  ({ id, type, name: `${type} ${owner}`, current_balance: 100, currency: "CAD", owner_member_ids: [owner] }) as Account;

const goal = (extra: Partial<Goal>): Goal => ({
  id: "g",
  name: "Goal",
  type: "TFSA_ANNUAL",
  target_amount: 7000,
  current_amount: 0,
  effective_current_amount: 1500,
  progress_percentage: 21,
  tracks_contributions: true,
  tracked_year: 2026,
  tracked_start: "2026-01-01",
  tracked_end: "2026-12-31",
  tracked_member_id: "me",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const view = (props: Partial<React.ComponentProps<typeof GoalsView>> = {}) =>
  render(<GoalsView accounts={[]} categories={[]} householdMembers={members} {...props} />);

const signIn = (memberId: string | null) =>
  setSession({ user_key: "k", role: "OWNER", can_edit: true, is_owner: true, can_manage_people: false, member_id: memberId }, []);

beforeEach(() => {
  vi.clearAllMocks();
  signIn("me");
  vi.mocked(api.goals.getGoals).mockResolvedValue([]);
  vi.mocked(api.goals.getCraLimits).mockResolvedValue(summary);
  vi.mocked(api.goals.createGoal).mockResolvedValue(goal({}));
  vi.mocked(api.goals.updateGoal).mockResolvedValue(goal({}));
  vi.mocked(api.myRoom.get).mockResolvedValue(myRoom(null));
  vi.mocked(api.myRoom.save).mockResolvedValue(undefined as never);
  vi.mocked(api.myRoom.remove).mockResolvedValue(undefined);
});
afterEach(() => clearSession());

const card = (title: RegExp) => within(screen.getByRole("heading", { name: title }).closest("section")!);
// jsdom misjudges two-decimal steps, so the form is submitted directly.
const submit = (dialog: ReturnType<typeof within>) =>
  fireEvent.submit(dialog.getByLabelText("Room (CAD)").closest("form")!);
const chooseHousehold = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Household" }));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(name) }));
};

describe("contribution goals", () => {
  it("say what was contributed, over which window, and note only other people's", async () => {
    vi.mocked(api.goals.getGoals).mockResolvedValue([
      goal({ id: "a", name: "Mine" }),
      goal({
        id: "b", name: "Theirs", type: "RRSP_ANNUAL", tracked_member_id: "sam",
        tracked_start: "2026-03-03", tracked_end: "2027-03-01",
      }),
    ]);
    view();
    expect(await screen.findByText("$1,500 of $7,000 contributed in 2026")).toBeDefined();
    const window = `counts ${formatDate("2026-03-03")} to ${formatDate("2027-03-01")}`;
    expect(screen.getByText((text) => text.includes(window))).toBeDefined();
    expect(screen.getAllByText("Counts only accounts you can see")).toHaveLength(1);
    expect(screen.queryByText(/Manual tracking/)).toBeNull();
  });

  it("keep the note on a typed amount for someone else", async () => {
    vi.mocked(api.goals.getGoals).mockResolvedValue([
      goal({ tracks_contributions: false, tracked_member_id: "sam" }),
    ]);
    view();
    expect(await screen.findByText(/Nothing for Folio to count yet/)).toBeDefined();
    expect(screen.getByText("Counts only accounts you can see")).toBeDefined();
  });

  it("hide the typed amount when there is an account to count, and offer only matching ones", async () => {
    view({ accounts: [account("t", "TFSA", "me"), account("s", "SAVINGS", "me")] });
    fireEvent.click(await screen.findByRole("button", { name: "New goal" }));
    const form = within(screen.getByRole("dialog", { name: "New goal" }));
    const type = form.getByLabelText("Goal type");

    fireEvent.change(type, { target: { value: "TFSA_ANNUAL" } });
    expect(form.getByText(/Folio counts TFSA contributions itself/)).toBeDefined();
    expect(form.queryByLabelText(/Current amount/)).toBeNull();
    expect((form.getByLabelText("Target amount (CAD) *") as HTMLInputElement).value).toBe("7000");
    const linked = form.getByLabelText(/Linked account/) as HTMLSelectElement;
    expect([...linked.options].map((o) => o.value)).toEqual(["", "t"]);

    fireEvent.change(type, { target: { value: "RESP_ANNUAL" } });
    expect((form.getByLabelText("Target amount (CAD) *") as HTMLInputElement).value).toBe("2500");
    expect(form.getByLabelText(/Current amount/)).toBeDefined();

    fireEvent.change(type, { target: { value: "RRSP_ANNUAL" } });
    expect((form.getByLabelText("Target amount (CAD) *") as HTMLInputElement).value).toBe("");

    fireEvent.change(type, { target: { value: "TFSA_ANNUAL" } });
    fireEvent.change(form.getByLabelText("Goal name *"), { target: { value: "TFSA" } });
    fireEvent.change(form.getByLabelText("Target amount (CAD) *"), { target: { value: "7000" } });
    fireEvent.submit(form.getByLabelText("Goal name *").closest("form")!);
    await waitFor(() => expect(api.goals.createGoal).toHaveBeenCalled());
    expect(vi.mocked(api.goals.createGoal).mock.lastCall![0].current_amount).toBeUndefined();
  });
});

describe("room from your CRA notice", () => {
  it("heads your own card, negative when over", async () => {
    vi.mocked(api.myRoom.get).mockResolvedValue(myRoom(1000));
    view({ householdMembers: [members[0]] });
    await screen.findByText("Only you can see this");
    const tfsa = card(/TFSA contribution room/);
    expect(tfsa.getByText(/room from your CRA notice/)).toBeDefined();
    expect(tfsa.getByText(/over your room/)).toBeDefined();
    expect(tfsa.queryByText(/this year$/)).toBeNull();
  });

  it("stays apart from shared figures for the whole household", async () => {
    vi.mocked(api.myRoom.get).mockResolvedValue(myRoom(43219));
    view();
    await screen.findByText("Only you can see this");
    await screen.findByText(/Your own room from your CRA notice/);
    const tfsa = card(/TFSA contribution room/);
    // The card's own figures are still the household's.
    expect(tfsa.getByText(/this year$/)).toBeDefined();
    expect(tfsa.getByText("Only you can see this")).toBeDefined();
  });

  it("isn't on someone else's cards", async () => {
    vi.mocked(api.myRoom.get).mockResolvedValue(myRoom(43219));
    view();
    await screen.findByText("Only you can see this");
    await chooseHousehold("Sam");
    await waitFor(() => expect(screen.queryByText("Only you can see this")).toBeNull());
    expect(screen.queryByText(/43,219/)).toBeNull();
    expect(screen.queryByRole("button", { name: /your .* room/ })).toBeNull();
  });

  it("is the card's heading figure when you filter to yourself", async () => {
    vi.mocked(api.myRoom.get).mockResolvedValue(myRoom(9000));
    view();
    await screen.findByText("Only you can see this");
    await chooseHousehold("Robin");
    await waitFor(() => expect(card(/TFSA contribution room/).queryByText(/this year$/)).toBeNull());
    expect(card(/TFSA contribution room/).getByText(/remaining/)).toBeDefined();
  });

  it("is forgotten when the session ends", async () => {
    vi.mocked(api.myRoom.get).mockResolvedValue(myRoom(9000));
    view();
    await screen.findByText("Only you can see this");
    act(() => clearSession());
    expect(screen.queryByText("Only you can see this")).toBeNull();
  });

  it("points an unlinked person to where they link themselves", async () => {
    signIn(null);
    vi.mocked(api.myRoom.get).mockResolvedValue({ linked: false, year: 2026, plans: [] });
    const onManageHousehold = vi.fn();
    view({ onManageHousehold });
    fireEvent.click(await screen.findByRole("button", { name: "Open household" }));
    expect(onManageHousehold).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Add your .* room/ })).toBeNull();
  });

  it("is entered in a dialog that keeps what was typed when saving fails", async () => {
    vi.mocked(api.myRoom.save).mockRejectedValueOnce(new ApiError("Try again.", 409));
    view();
    const opener = await screen.findByRole("button", { name: "Add your TFSA room" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = within(screen.getByRole("dialog", { name: "Room from your CRA notice" }));
    expect(dialog.getByText("Only you can see this. Connected AI apps can't.")).toBeDefined();
    expect(dialog.queryByRole("button", { name: "Remove" })).toBeNull();
    const amount = dialog.getByLabelText("Room (CAD)") as HTMLInputElement;
    fireEvent.change(amount, { target: { value: "102000.5" } });
    submit(dialog);
    expect((await dialog.findByRole("alert")).textContent).toContain("Try again.");
    expect(amount.value).toBe("102000.5");

    submit(dialog);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.myRoom.save).toHaveBeenLastCalledWith("TFSA", 2026, 102000.5);
    expect(document.activeElement).toBe(opener);
  });

  it("can be removed", async () => {
    vi.mocked(api.myRoom.get).mockResolvedValue(myRoom(9000));
    view();
    fireEvent.click(await screen.findByRole("button", { name: "Change your TFSA room" }));
    const dialog = within(screen.getByRole("dialog", { name: "Room from your CRA notice" }));
    fireEvent.click(await dialog.findByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.myRoom.remove).toHaveBeenCalledWith("TFSA", 2026));
  });
});

describe("RRSP and RESP cards", () => {
  it("show the dollar limit as a maximum and each plan's grant", async () => {
    view();
    await screen.findByRole("heading", { name: "RRSP contributions (2026)" });
    const rrsp = card(/RRSP contributions/);
    expect(rrsp.getByText(/The most anyone can add in new room for 2026 is \$33,810/)).toBeDefined();
    expect(rrsp.queryByText(/remaining/)).toBeNull();

    const first = card(/RESP: Kid's RESP/);
    expect(first.getByText(/lifetime recorded/).textContent).toContain("$50,000");
    expect(first.getByText(/more this year would earn the full \$500 grant/).textContent).toContain("$1,500");
    expect(first.getByText(/Limits are per child/)).toBeDefined();
    expect(card(/RESP: Other RESP/).queryByText(/would earn the full/)).toBeNull();
  });

  it("are left out without such accounts", async () => {
    vi.mocked(api.goals.getCraLimits).mockResolvedValue({ ...summary, rrsp: [], resp: [] });
    view();
    await screen.findByRole("heading", { name: /TFSA contribution room/ });
    expect(screen.queryByRole("heading", { name: /RRSP contributions|RESP:/ })).toBeNull();
  });
});
