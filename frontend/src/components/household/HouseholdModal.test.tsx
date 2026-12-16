import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { HouseholdModal } from "./HouseholdModal";
import { WelcomeDialog } from "./WelcomeDialog";
import { CRA_URLS } from "../../constants/canadianAccountTypes";
import { api, ApiError } from "../../services/api";
import { clearSession, setSession } from "../../utils/session";
import type { HouseholdMember, Me } from "../../types";

const owner: Me = {
  user_key: "cognito:me",
  email: "michael.sanford@example.com",
  role: "OWNER",
  member_id: null,
  can_edit: true,
  is_owner: true,
  can_manage_people: true,
  shared_household: true,
};

const kid: HouseholdMember = {
  id: "m-kid",
  name: "Emma",
  role: "Dependent",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const renderModal = (members: HouseholdMember[] = [], onMembersModified = vi.fn()) =>
  render(<HouseholdModal isOpen onClose={vi.fn()} members={members} onMembersModified={onMembersModified} />);

describe("HouseholdModal: adding someone", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setSession(owner, []);
    vi.spyOn(api.people, "list").mockResolvedValue({ people: [], can_manage_people: true });
  });
  afterEach(() => clearSession());

  it("adds and invites a partner in one request", async () => {
    const add = vi
      .spyOn(api.people, "add")
      .mockResolvedValue({ member_id: "m-sam", member_name: "Sam", person: null });
    const onModified = vi.fn();
    renderModal([], onModified);

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Sam" } });
    fireEvent.change(screen.getByLabelText("Relationship"), { target: { value: "Partner" } });
    expect((screen.getByLabelText(/Can sign in/) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "Sam@Example.com" } });
    fireEvent.change(screen.getAllByLabelText("What they can do")[0], { target: { value: "VIEWER" } });
    fireEvent.click(screen.getByRole("button", { name: "Add and invite" }));

    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Sam",
        relationship: "Partner",
        access: "invite",
        email: "sam@example.com",
        role: "VIEWER",
      })
    );
    expect(await screen.findByText(/Sam added. Invitation sent to sam@example.com/)).toBeDefined();
    expect(onModified).toHaveBeenCalled();
  });

  it("makes a dependent bookkeeping only by default", async () => {
    const add = vi
      .spyOn(api.people, "add")
      .mockResolvedValue({ member_id: "m-kid", member_name: "Emma", person: null });
    renderModal();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Emma" } });
    fireEvent.change(screen.getByLabelText("Relationship"), { target: { value: "Dependent" } });
    expect((screen.getByLabelText(/No sign-in/) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByLabelText("Email address")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));

    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(expect.objectContaining({ name: "Emma", access: "none", email: null }))
    );
  });

  it("offers to invite a member who has no sign-in yet", async () => {
    const invite = vi.spyOn(api.people, "invite").mockResolvedValue({} as any);
    renderModal([kid]);

    expect(await screen.findByText(/Dependent · No sign-in/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Invite Emma to sign in" }));
    const form = screen.getByRole("form", { name: "Invite Emma" });
    fireEvent.change(within(form).getByLabelText("Emma’s email address"), { target: { value: "emma@example.com" } });
    fireEvent.submit(form);

    await waitFor(() =>
      expect(invite).toHaveBeenCalledWith({
        email: "emma@example.com",
        role: "VIEWER",
        member_id: "m-kid",
        display_name: "Emma",
      })
    );
  });

  it("adds members without an access choice when nobody else signs in", () => {
    setSession({ ...owner, can_manage_people: false, shared_household: false }, []);
    renderModal();
    expect(screen.queryByText(/Can sign in/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Add member" })).toBeDefined();
  });

  it("hides the CRA subtitle and banner, moving registered account rules into a subtle tooltip with a Canada.ca link", () => {
    renderModal();
    expect(screen.queryByText(/Members for CRA limits/i)).toBeNull();
    expect(screen.queryByText(/The CRA mandates that registered accounts/i)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "CRA registered account rules" }));
    expect(screen.getByText(/The CRA mandates that registered accounts/i)).toBeDefined();

    const link = screen.getByRole("link", { name: /CRA registered plans/i });
    expect(link.getAttribute("href")).toBe(CRA_URLS.registeredPlans);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });
});

describe("WelcomeDialog", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("suggests a name from the email and saves it", async () => {
    const welcome = vi.spyOn(api.people, "welcome").mockResolvedValue({ ...owner, needs_welcome: false });
    const onSaved = vi.fn();
    render(<WelcomeDialog me={{ ...owner, needs_welcome: true }} onSaved={onSaved} onSkip={vi.fn()} />);

    const name = screen.getByLabelText("Your name") as HTMLInputElement;
    expect(name.value).toBe("Michael");
    fireEvent.change(name, { target: { value: "Michael S." } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    await waitFor(() => expect(welcome).toHaveBeenCalledWith({ name: "Michael S.", relationship: "Self" }));
    expect(onSaved).toHaveBeenCalled();
  });

  it("can be skipped", () => {
    const onSkip = vi.fn();
    render(<WelcomeDialog me={{ ...owner, needs_welcome: true }} onSaved={vi.fn()} onSkip={onSkip} />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onSkip).toHaveBeenCalled();
  });
});

describe("HouseholdModal on a phone", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setSession(owner, []);
    vi.spyOn(api.people, "list").mockResolvedValue({ people: [], can_manage_people: true });
  });
  afterEach(() => {
    clearSession();
    vi.unstubAllGlobals();
  });

  it("puts Invite, Edit and Remove in the member's sheet and shows notes in full", async () => {
    const { mockViewport } = await import("../../test/viewport");
    mockViewport("phone");
    renderModal([{ ...kid, notes: "Gets an allowance every second Friday" }]);

    expect(screen.queryByRole("button", { name: "Remove Emma" })).toBeNull();
    expect(screen.getByText("Gets an allowance every second Friday")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Emma: actions" }));
    const sheet = screen.getByRole("dialog", { name: "Emma" });
    const labels = within(sheet)
      .getAllByRole("button")
      .map((b) => b.textContent)
      .filter((t) => t && t !== "");
    expect(labels).toEqual(["Invite to sign in", "Edit member", "Remove member"]);

    fireEvent.click(within(sheet).getByRole("button", { name: "Edit member" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Emma");
  });
});

describe("HouseholdModal: a member who is not an owner", () => {
  const me: Me = { ...owner, user_key: "cognito:sam", role: "MEMBER", is_owner: false, can_manage_people: false, member_id: "m-sam" };
  const sam: HouseholdMember = { ...kid, id: "m-sam", name: "Sam", role: "Partner" };

  beforeEach(() => {
    vi.restoreAllMocks();
    setSession(me, []);
    vi.spyOn(api.people, "list").mockResolvedValue({ people: [], can_manage_people: false });
  });
  afterEach(() => clearSession());

  it("edits only their own member and cannot add or delete anyone", () => {
    renderModal([sam, kid]);
    expect(screen.getByRole("button", { name: "Edit Sam" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Edit Emma" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(screen.queryByLabelText("Name")).toBeNull();
  });
});

describe("HouseholdModal: dialog behaviour", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    setSession(owner, []);
    vi.spyOn(api.people, "list").mockResolvedValue({ people: [], can_manage_people: true });
  });
  afterEach(() => clearSession());

  it("is a dialog named Household that Escape closes", () => {
    const onClose = vi.fn();
    render(<HouseholdModal isOpen onClose={onClose} members={[]} onMembersModified={vi.fn()} />);
    const dialog = screen.getByRole("dialog", { name: "Household" });
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("asks inline, naming the member, before removing and never calls confirm", async () => {
    const confirmSpy = vi.fn();
    vi.stubGlobal("confirm", confirmSpy);
    const del = vi.spyOn(api.household, "deleteMember").mockResolvedValue(undefined as never);
    const onModified = vi.fn();
    renderModal([kid], onModified);
    fireEvent.click(screen.getByRole("button", { name: "Remove Emma" }));
    expect(del).not.toHaveBeenCalled();
    const group = screen.getByRole("group", { name: "Remove Emma?" });
    fireEvent.click(within(group).getByRole("button", { name: "Yes, remove" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith("m-kid"));
    expect(confirmSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("shows a failed save inline, shows Saving… while it runs, and never calls alert", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    let reject!: (e: unknown) => void;
    vi.spyOn(api.people, "add").mockReturnValue(new Promise((_, r) => (reject = r)));
    renderModal([]);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Dana" } });
    fireEvent.click(screen.getByLabelText(/No sign-in/));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const saving = await screen.findByRole("button", { name: "Saving…" });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    reject(new ApiError("That name is taken.", 409));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn’t save the member. That name is taken.");
    expect(alertSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("WelcomeDialog: dialog behaviour", () => {
  const me = { ...owner, display_name: "Michael" } as Me;
  it("is a dialog named by its title, Escape is Not now, and a stray backdrop click does nothing", () => {
    const onSkip = vi.fn();
    render(<WelcomeDialog me={me} onSaved={vi.fn()} onSkip={onSkip} />);
    const dialog = screen.getByRole("dialog", { name: /Welcome to Folio/ });
    fireEvent.click(dialog);
    expect(onSkip).not.toHaveBeenCalled();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it("shows a failed save inline and Saving… while it runs", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    let reject!: (e: unknown) => void;
    vi.spyOn(api.people, "welcome").mockReturnValue(new Promise((_, r) => (reject = r)));
    render(<WelcomeDialog me={me} onSaved={vi.fn()} onSkip={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect((await screen.findByRole("button", { name: "Saving…" }) as HTMLButtonElement).disabled).toBe(true);
    reject(new ApiError("Name is too long.", 422));
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t save your name. Name is too long.");
    expect(alertSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
