import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import React from "react";
import { GoalsView } from "./GoalsView";
import { CRA_URLS } from "../../constants/canadianAccountTypes";
import { api } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import type { Goal } from "../../types";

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

  it("replaces inline CRA excess warning banners with subtle warning icon tooltips", async () => {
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

    const tfsaWarn = await screen.findByRole("button", { name: "TFSA CRA excess contribution warning" });
    const fhsaWarn = screen.getByRole("button", { name: "FHSA CRA excess contribution warning" });

    expect(screen.queryByText(/CRA excess warning:/i)).toBeNull();
    expect(screen.queryByText(/1% per month penalty tax/i)).toBeNull();

    fireEvent.click(tfsaWarn);
    expect(screen.getByText(/1% per month penalty tax/i)).toBeDefined();
    const tfsaExcessLink = screen.getByRole("link", { name: /CRA TFSA excess rules/i });
    expect(tfsaExcessLink.getAttribute("href")).toBe(CRA_URLS.tfsaOvercontribute);
    expect(tfsaExcessLink.getAttribute("target")).toBe("_blank");
    expect(tfsaExcessLink.getAttribute("rel")).toBe("noopener noreferrer");

    fireEvent.click(fhsaWarn);
    expect(screen.getByText(/1% per month tax penalty applies/i)).toBeDefined();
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
