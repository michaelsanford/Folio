import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { ClosedYearsModal } from "./ClosedYearsModal";
import { api, ApiError } from "../../services/api";
import { clearSession, setSession } from "../../utils/session";
import type { PeriodsResponse, YearClosure } from "../../types";

const closure = (year: number, overrides: Partial<YearClosure> = {}): YearClosure => ({
  year,
  closed_through: `${year}-12-31`,
  closed_at: `${year + 1}-01-15T12:00:00Z`,
  closed_by_name: "Michael",
  is_active: true,
  archive_available: true,
  archive_bytes: 48_000,
  row_counts: { transactions: 812 },
  ...overrides,
});

const periods: PeriodsResponse = {
  closed_through_year: 2024,
  closures: [closure(2024), closure(2023)],
  closable_years: [2025],
};

const asRole = (role: "OWNER" | "MEMBER") =>
  setSession(
    { user_key: "k", role, can_edit: true, is_owner: role === "OWNER", can_manage_people: role === "OWNER" },
    []
  );

describe("ClosedYearsModal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api.periods, "list").mockResolvedValue(periods);
  });
  afterEach(() => {
    clearSession();
    vi.unstubAllGlobals();
  });

  it("closes a finished year after confirming inline, never with window.confirm", async () => {
    asRole("OWNER");
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmSpy);
    const close = vi.spyOn(api.periods, "close").mockResolvedValue(closure(2025));
    const onChanged = vi.fn();
    render(<ClosedYearsModal onClose={vi.fn()} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole("button", { name: "Close 2025" }));
    expect(screen.getByText("Close 2025? This locks its transactions.")).toBeDefined();
    expect(close).not.toHaveBeenCalled();
    const confirmButton = screen.getByRole("button", { name: "Confirm, close 2025" });
    expect(document.activeElement).toBe(confirmButton);
    fireEvent.click(confirmButton);
    await waitFor(() => expect(close).toHaveBeenCalledWith(2025));
    expect(await screen.findByText("2025 is closed and archived.")).toBeDefined();
    expect(onChanged).toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("goes back to the Close button on Cancel without closing the year", async () => {
    asRole("OWNER");
    const close = vi.spyOn(api.periods, "close");
    render(<ClosedYearsModal onClose={vi.fn()} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Close 2025" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Close 2025? This locks its transactions.")).toBeNull();
    expect(screen.getByRole("button", { name: "Close 2025" })).toBeDefined();
    expect(close).not.toHaveBeenCalled();
  });

  it("shows a failed close inline in a sentence", async () => {
    asRole("OWNER");
    vi.spyOn(api.periods, "close").mockRejectedValue(new ApiError("2025 still has unreviewed imports.", 409));
    render(<ClosedYearsModal onClose={vi.fn()} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Close 2025" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm, close 2025" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't close 2025. 2025 still has unreviewed imports."
    );
  });

  it("is a dialog that closes on Escape", async () => {
    const onClose = vi.fn();
    render(<ClosedYearsModal onClose={onClose} onChanged={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "Closed years" });
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalled();
  });

  it("offers to reopen only the latest closed year", async () => {
    asRole("OWNER");
    render(<ClosedYearsModal onClose={vi.fn()} onChanged={vi.fn()} />);
    expect(await screen.findByText(/Transactions up to Dec 31, 2024 are locked/)).toBeDefined();
    expect(screen.getAllByRole("button", { name: "Reopen" })).toHaveLength(1);
    expect(screen.getAllByText(/Closed Jan 15, 2025 by Michael · 812 transactions/).length).toBe(1);
  });

  it("lets non-owners download archives but not close or reopen", async () => {
    asRole("MEMBER");
    render(<ClosedYearsModal onClose={vi.fn()} onChanged={vi.fn()} />);
    expect(await screen.findByRole("button", { name: "Download the 2024 archive" })).toBeDefined();
    expect(screen.queryByRole("button", { name: /^Close 2025/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reopen" })).toBeNull();
  });
});
