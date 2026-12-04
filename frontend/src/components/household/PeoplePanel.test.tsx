import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { PeoplePanel } from "./PeoplePanel";
import { api, ApiError } from "../../services/api";
import type { HouseholdMember, Me, Person } from "../../types";

const owner: Me = {
  user_key: "cognito:me",
  email: "me@example.com",
  role: "OWNER",
  member_id: null,
  can_edit: true,
  is_owner: true,
  can_manage_people: true,
};

const member = (id: string, name: string): HouseholdMember => ({
  id,
  name,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

const person = (overrides: Partial<Person>): Person => ({
  user_key: "cognito:me",
  email: "me@example.com",
  role: "OWNER",
  status: "ACTIVE",
  created_at: "2026-01-01T00:00:00Z",
  is_me: true,
  ...overrides,
});

const sarah = person({
  user_key: "cognito:sarah",
  email: "sarah@example.com",
  role: "MEMBER",
  member_id: "m2",
  member_name: "Sarah",
  is_me: false,
});

describe("PeoplePanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api.people, "list").mockResolvedValue({ people: [person({}), sarah], can_manage_people: true });
  });

  const renderPanel = (me: Me = owner, onChanged = vi.fn()) =>
    render(
      <PeoplePanel me={me} members={[member("m1", "Michael"), member("m2", "Sarah")]} onChanged={onChanged} />
    );

  it("does not offer a member someone else already is", async () => {
    renderPanel();
    await screen.findByText("sarah@example.com");
    fireEvent.click(screen.getByRole("button", { name: "Which household member you are" }));
    const list = screen.getByRole("listbox", { name: "Which household member you are" });
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    expect(within(list).getByRole("option", { name: "Not linked" })).toBeDefined();
    expect(within(list).getByRole("option", { name: "Michael" })).toBeDefined();
    expect(within(list).queryByRole("option", { name: /Sarah/ })).toBeNull();
  });

  it("links your sign-in to a member chosen from the picker", async () => {
    const updateMe = vi.spyOn(api.people, "updateMe").mockResolvedValue(undefined as never);
    renderPanel();
    await screen.findByText("sarah@example.com");
    fireEvent.keyDown(screen.getByRole("button", { name: "Which household member you are" }), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: /Michael/ }));
    await waitFor(() => expect(updateMe).toHaveBeenCalledWith({ member_id: "m1" }));
  });

  it("shows the member a sign-in is linked to with their avatar", async () => {
    renderPanel();
    const picker = await screen.findByRole("button", { name: "Household member for sarah@example.com" });
    expect(picker.querySelector("[data-initials]")?.textContent).toBe("S");
    expect(picker.textContent).toContain("Sarah");
  });

  it("shows why a change was refused", async () => {
    vi.spyOn(api.people, "update").mockRejectedValue(
      new ApiError("A household needs at least one owner. Make someone else an owner first.", 409, "last_owner")
    );
    renderPanel();
    const role = await screen.findByLabelText("What sarah@example.com can do");
    fireEvent.change(role, { target: { value: "VIEWER" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/at least one owner/);
  });

  it("lists people without controls for someone who is not an owner", async () => {
    vi.spyOn(api.people, "list").mockResolvedValue({ people: [person({ role: "MEMBER" }), sarah], can_manage_people: false });
    renderPanel({ ...owner, role: "MEMBER", is_owner: false, can_manage_people: false });
    expect(await screen.findByText("sarah@example.com")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Resend/ })).toBeNull();
    expect(screen.queryByLabelText(/can do$/)).toBeNull();
    // Sarah's member shows as a person, avatar and name.
    expect(screen.getByText("Sarah").parentElement?.querySelector("[data-initials]")).not.toBeNull();
    // Anyone can still say who they are.
    expect(screen.getByRole("button", { name: "Which household member you are" })).toBeDefined();
  });
});
