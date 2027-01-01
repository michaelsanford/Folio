import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NavOrderSettings } from "./NavOrderSettings";
import { getNavOrder, resetNavOrder } from "../../utils/navPrefs";
import { clearSession, setSession } from "../../utils/session";

describe("NavOrderSettings", () => {
  beforeEach(() => {
    localStorage.clear();
    resetNavOrder();
  });

  afterEach(() => {
    cleanup();
    clearSession();
  });

  it("renders default order with mobile bottom bar and menu-only zones", () => {
    render(<NavOrderSettings />);
    expect(screen.getByText("Bottom bar on mobile")).toBeTruthy();
    expect(screen.getByText("Menu only on mobile")).toBeTruthy();

    const list = screen.getByRole("list", { name: "Navigation order" });
    const ids = Array.from(list.querySelectorAll("li[data-nav-id]")).map((el) => el.getAttribute("data-nav-id"));
    expect(ids).toEqual([
      "dashboard",
      "accounts",
      "ledger",
      "budgeting",
      "goals",
      "reports",
      "loans",
      "investments",
      "ingestion",
      "rules",
    ]);

    expect((screen.getByRole("button", { name: "Move Dashboard up" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Move Rules down" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Reset order" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("moves items with Up/Down buttons and resets back to default", () => {
    render(<NavOrderSettings />);
    fireEvent.click(screen.getByRole("button", { name: "Move Reports up" }));
    expect(getNavOrder()?.slice(0, 6)).toEqual([
      "dashboard",
      "accounts",
      "ledger",
      "budgeting",
      "reports",
      "goals",
    ]);

    const resetBtn = screen.getByRole("button", { name: "Reset order" }) as HTMLButtonElement;
    expect(resetBtn.disabled).toBe(false);
    fireEvent.click(resetBtn);
    expect(getNavOrder()).toBeNull();
  });

  it("supports drag-and-drop reordering", () => {
    const { container } = render(<NavOrderSettings />);
    const reports = container.querySelector('li[data-nav-id="reports"] [draggable="true"]')!;
    const accounts = container.querySelector('li[data-nav-id="accounts"] [draggable="true"]')!;

    fireEvent.dragStart(reports);
    fireEvent.dragOver(accounts);
    fireEvent.drop(accounts);
    fireEvent.dragEnd(reports);

    expect(getNavOrder()?.slice(0, 3)).toEqual(["dashboard", "reports", "accounts"]);
  });

  it("hides editor-only tabs for viewers and keeps reordering working", () => {
    setSession(
      { user_key: "viewer-1", role: "VIEWER", can_edit: false, is_owner: false, can_manage_people: false },
      []
    );
    render(<NavOrderSettings />);
    const list = within(screen.getByRole("list", { name: "Navigation order" }));
    expect(list.queryByText("Import")).toBeNull();
    expect(list.queryByText("Rules")).toBeNull();

    fireEvent.click(list.getByRole("button", { name: "Move Reports up" }));
    expect(getNavOrder()?.slice(0, 5)).toEqual([
      "dashboard",
      "accounts",
      "ledger",
      "budgeting",
      "reports",
    ]);
  });
});
