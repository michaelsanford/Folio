import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api, ApiError } from "../../services/api";
import type { ComparisonResponse, DashboardAnalyticsResponse, Goal } from "../../types";
import { setAboutMe } from "../../utils/aboutMe";
import { takeNewGoal } from "../../utils/newGoal";
import { onOpenProfile } from "../../utils/profileDialog";
import { clearSession, setSession } from "../../utils/session";
import { StandingSection, type StandingSectionProps } from "./StandingSection";

const figures = (net = 1): DashboardAnalyticsResponse => ({
  current_net_worth: net,
  total_assets: 0,
  total_liabilities: 0,
  monthly_cash_flow: { total_income: 0, total_expenses: 0, net_savings: 0, savings_rate: 0 },
  net_worth_history: [],
  category_spending: [],
  sankey: { nodes: [], links: [] },
});

const comparison = (over: Partial<ComparisonResponse> = {}): ComparisonResponse => ({
  age_group: "55_64",
  region: "ON",
  family_type: "family",
  source: { name: "Statistics Canada, Survey", period: "2023", url: "https://example.org/survey" },
  rows: [
    { key: "net_worth", yours: 300000, typical: 400000, holders_percentage: 100, less_reliable: false },
    { key: "home", yours: 0, typical: 500000, holders_percentage: 71.4, less_reliable: false },
    { key: "mortgage", yours: 250000, typical: 200000, holders_percentage: 40, less_reliable: true },
    { key: "tfsa", yours: 9000, typical: null, holders_percentage: null, less_reliable: false },
  ],
  next_age_group: "65_plus",
  next_typical_net_worth: 450000,
  debt_share: {
    yours: 45,
    typical: 11.5,
    source: { name: "Statistics Canada, Accounts", period: "Q4 2025", url: "https://example.org/debt" },
  },
  saving_rate: {
    yours: null,
    typical: 3,
    source: { name: "Statistics Canada, Capital", period: "Q3 2026", url: "https://example.org/save" },
  },
  saving_rate_months: 0,
  cash_months: 2.5,
  untracked: [],
  partial: false,
  unconverted_currencies: [],
  ...over,
});

const goal = (over: Partial<Goal> = {}): Goal => ({
  id: "g1",
  name: "Rainy days",
  type: "EMERGENCY_FUND",
  target_amount: 10000,
  current_amount: 4000,
  effective_current_amount: 4000,
  progress_percentage: 40,
  created_at: "",
  updated_at: "",
  ...over,
});

const props = (over: Partial<StandingSectionProps> = {}): StandingSectionProps => ({
  analytics: figures(),
  accounts: [],
  hiddenCount: 0,
  onNavigate: vi.fn(),
  history: <p>The line chart</p>,
  ...over,
});

const thisYear = new Date().getFullYear();
const getComparison = vi.spyOn(api, "getComparison");
const getGoals = vi.spyOn(api.goals, "getGoals");

describe("StandingSection", () => {
  beforeEach(() => {
    clearSession();
    setAboutMe({ birth_year: thisYear - 58, postal_prefix: "K1A" });
    getComparison.mockReset().mockResolvedValue(comparison());
    getGoals.mockReset().mockResolvedValue([]);
  });
  afterEach(() => {
    setAboutMe({});
    takeNewGoal();
  });

  it("asks with the age group and never the birth year, and says who it compares with", async () => {
    render(<StandingSection {...props()} />);
    expect(await screen.findByText("Compared with families aged 55 to 64 in Ontario")).toBeDefined();
    expect(getComparison).toHaveBeenCalledTimes(1);
    expect(getComparison).toHaveBeenCalledWith({ age_group: "55_64", region: "ON", family_type: "family" });
  });

  it("shows both amounts per row, and flags what is unreliable or not published", async () => {
    render(<StandingSection {...props()} />);
    const rows = within(await screen.findByRole("list", { name: "You next to typical families" })).getAllByRole("listitem");
    expect(rows[0].textContent).toContain("$300,000");
    expect(rows[0].textContent).toContain("$400,000");
    expect(rows[1].textContent).toContain("You $0");
    expect(rows[1].textContent).toContain("71% of these families have one.");
    expect(rows[2].textContent).toContain("Less reliable");
    expect(rows[2].querySelector(".text-negative, .text-positive")).toBeNull();
    expect(rows[3].textContent).toContain("not published");
    expect(within(rows[3]).queryByTestId("comparison-bar")).toBeNull();
    expect(screen.getByText(/2023 medians, in 2023 dollars, among families that have one/)).toBeDefined();
  });

  it("keeps the sign of a net worth below zero and draws no bar for it", async () => {
    getComparison.mockResolvedValue(
      comparison({
        rows: [{ key: "net_worth", yours: -20000, typical: 70000, holders_percentage: 100, less_reliable: false }],
      })
    );
    render(<StandingSection {...props()} />);
    const list = await screen.findByRole("list", { name: "You next to typical families" });
    expect(list.textContent).toContain("−$20,000");
    expect((within(list).getByTestId("comparison-bar").firstElementChild as HTMLElement).style.width).toBe("0%");
  });

  it("gives the measures their source and period, and says when there is nothing to go on", async () => {
    render(<StandingSection {...props()} />);
    expect(await screen.findByText("45%")).toBeDefined();
    expect(screen.getByText("Needs a full month of income and spending")).toBeDefined();
    const link = screen.getByRole("link", { name: /Accounts, Q4 2025/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
  });

  it("carries the open licence notice once, naming every source", async () => {
    render(<StandingSection {...props()} />);
    expect((await screen.findByText(/^Adapted from/)).textContent).toBe(
      "Adapted from Statistics Canada, Survey, 2023; Statistics Canada, Accounts, Q4 2025; Statistics Canada, Capital, Q3 2026. " +
        "This does not constitute an endorsement by Statistics Canada of this product."
    );
  });

  it("announces a change of group only the year before it happens", async () => {
    const { unmount } = render(<StandingSection {...props()} />);
    expect(await screen.findByText(/the next group, the typical net worth is \$450,000/)).toBeDefined();
    expect(screen.queryByText(/Your group changes/)).toBeNull();
    unmount();
    setAboutMe({ birth_year: thisYear - 64 });
    render(<StandingSection {...props()} />);
    expect(await screen.findByText(`Your group changes in ${thisYear + 1}.`)).toBeDefined();
    expect(screen.getByText(/You turn 65/)).toBeDefined();
  });

  it("says what isn't counted, with a way to add it", async () => {
    setAboutMe({ birth_year: thisYear - 58, pension_not_counted: true });
    getComparison.mockResolvedValue(
      comparison({ untracked: ["vehicle", "vehicle_loan"], unconverted_currencies: ["USD"] })
    );
    const onNavigate = vi.fn();
    render(<StandingSection {...props({ onNavigate })} />);
    expect(await screen.findByText(/Your pension isn't counted, so your real figure is higher/)).toBeDefined();
    expect(screen.getByText(/You seem to have a vehicle and a loan on it/)).toBeDefined();
    expect(screen.getByText(/amounts in USD/)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add an account" }));
    expect(onNavigate).toHaveBeenCalledWith("accounts");
  });

  it("says when some accounts are only seen as totals", async () => {
    getComparison.mockResolvedValue(comparison({ partial: true }));
    render(<StandingSection {...props()} />);
    expect(await screen.findByText(/some accounts only as totals/)).toBeDefined();
  });

  it("invites a person with no birth year to add it, asks for nothing, and still shows goals and history", async () => {
    setAboutMe({});
    getGoals.mockResolvedValue([goal()]);
    const opened = vi.fn();
    const stop = onOpenProfile(opened);
    render(<StandingSection {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add your birth year" }));
    expect(opened).toHaveBeenCalledWith("about");
    stop();
    expect(await screen.findByText("Rainy days")).toBeDefined();
    expect(screen.getByRole("button", { name: "Show history" })).toBeDefined();
    expect(getComparison).not.toHaveBeenCalled();
  });

  it("pauses while accounts are left out, and resumes with all of them", async () => {
    const { rerender } = render(<StandingSection {...props({ hiddenCount: 2 })} />);
    expect(screen.getByText(/comparison is paused because 2 accounts are left out/)).toBeDefined();
    expect(getComparison).not.toHaveBeenCalled();
    rerender(<StandingSection {...props()} />);
    expect(await screen.findByText(/Compared with families/)).toBeDefined();
  });

  it("offers another try after a failure", async () => {
    getComparison.mockRejectedValueOnce(new ApiError("Try later.", 500));
    render(<StandingSection {...props()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load the comparison. Try later.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/Compared with families/)).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(getComparison).toHaveBeenCalledTimes(2);
  });

  it("refreshes with new figures while the old ones stay, and ignores a reply that was overtaken", async () => {
    const same = props();
    const { rerender } = render(<StandingSection {...same} />);
    const list = await screen.findByRole("list", { name: "You next to typical families" });
    rerender(<StandingSection {...same} />);
    expect(getComparison).toHaveBeenCalledTimes(1);

    const answers: Array<(c: ComparisonResponse) => void> = [];
    getComparison.mockImplementation(() => new Promise((r) => answers.push(r)));
    rerender(<StandingSection {...same} analytics={figures(2)} />);
    rerender(<StandingSection {...same} analytics={figures(3)} />);
    expect(list.isConnected && list.textContent).toContain("$300,000");
    const worth = (yours: number) =>
      comparison({ rows: [{ key: "net_worth", yours, typical: 400000, holders_percentage: 100, less_reliable: false }] });
    await act(async () => answers[1](worth(333000)));
    await act(async () => answers[0](worth(222000)));
    expect(list.isConnected && list.textContent).toContain("$333,000");
    expect(getComparison).toHaveBeenCalledTimes(3);
  });

  it("shows each goal's progress, pace and how long the emergency fund lasts", async () => {
    getGoals.mockResolvedValue([
      goal({ target_date: `${thisYear + 5}-01-01` }),
      goal({ id: "g2", name: "Half a million", type: "NET_WORTH", target_amount: 500000, target_date: `${thisYear + 5}-01-01` }),
    ]);
    render(<StandingSection {...props()} />);
    expect((await screen.findByRole("progressbar", { name: "Rainy days progress" })).getAttribute("aria-valuenow")).toBe("40");
    expect(await screen.findByText(/Save \$\d+ a month to get there · Your cash covers about 2.5 months of spending/)).toBeDefined();
    expect(screen.getByText(/Needs to grow by \$[\d,]+ a month/)).toBeDefined();
  });

  it("offers three goals to start from, but not to someone who can only look", async () => {
    const onNavigate = vi.fn();
    const { unmount } = render(<StandingSection {...props({ onNavigate })} />);
    fireEvent.click(await screen.findByRole("button", { name: "Net worth" }));
    expect(onNavigate).toHaveBeenCalledWith("goals");
    expect(takeNewGoal()).toBe("NET_WORTH");
    expect(screen.getByRole("button", { name: "Emergency fund" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Savings" })).toBeDefined();
    unmount();

    setSession(
      {
        user_key: "u", email: "viewer@example.com", display_name: "Viewer", role: "VIEWER", member_id: null,
        can_edit: false, is_owner: false, can_manage_people: false, needs_welcome: false, shared_household: true,
      },
      [],
      null
    );
    render(<StandingSection {...props()} />);
    expect(await screen.findByText("No goals yet.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Net worth" })).toBeNull();
  });

  it("mounts the history only while it is open", async () => {
    render(<StandingSection {...props()} />);
    const button = screen.getByRole("button", { name: "Show history" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("The line chart")).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("The line chart")).toBeDefined();
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByText("The line chart")).toBeNull());
  });
});
