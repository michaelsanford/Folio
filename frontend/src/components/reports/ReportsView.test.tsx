import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { api, ApiError } from "../../services/api";
import { ThemeProvider } from "../../context/ThemeContext";
import { mockViewport } from "../../test/viewport";
import type { Account, Category, ReportGroup, ReportParams, ReportResponse } from "../../types";
import { navigate, parseRoute } from "../../utils/route";
import { ReportsView } from "./ReportsView";

vi.mock("../common/LazyChart", () => ({
  LazyChart: ({ ariaLabel }: { ariaLabel: string }) => <div role="img" aria-label={ariaLabel} />,
}));

const group = (id: string, label: string, patch: Partial<ReportGroup> = {}): ReportGroup => ({
  id,
  label,
  color: null,
  icon: null,
  total: 100,
  previous_total: 80,
  transaction_count: 1,
  share_percent: 10,
  ...patch,
});

const report = (patch: Partial<ReportResponse> = {}): ReportResponse => ({
  start: "2026-01-01",
  end: "2026-12-28",
  kind: "expense",
  group_by: "category",
  previous_start: "2025-01-01",
  previous_end: "2025-12-28",
  total: 1000,
  previous_total: 800,
  transaction_count: 4,
  groups: [group("c1", "Groceries"), group("uncategorized", "Uncategorized", { total: 0, previous_total: 50 })],
  other: null,
  groups_overlap: false,
  months: [
    { month: "2026-01", total: 600, previous_month: "2025-01", previous_total: 500 },
    { month: "2026-02", total: 400, previous_month: "2025-02", previous_total: 300 },
  ],
  previous_has_records: true,
  currency: "CAD",
  unconverted_currencies: [],
  ...patch,
});

const accounts = [{ id: "a1", name: "Chequing", is_active: true } as Account];
const categories = [{ id: "c1", name: "Groceries", type: "EXPENSE", color: "teal", icon: "zap" } as Category];

/** The server answers for whatever was asked. */
const serve = (patch: Partial<ReportResponse> = {}) =>
  vi
    .spyOn(api, "getReport")
    .mockImplementation((p: ReportParams) =>
      Promise.resolve(report({ group_by: p.group_by, kind: p.kind, ...patch })),
    );

const show = async () => {
  const view = render(
    <ThemeProvider>
      <ReportsView accounts={accounts} categories={categories} householdMembers={[]} />
    </ThemeProvider>,
  );
  await act(async () => {});
  return view;
};
const choose = async (label: string, value: string) => {
  await act(async () => {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  });
};
const see = (name: string) => screen.getByRole("link", { name: `${name}: see transactions` });
const address = () => parseRoute(window.location.search).params;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 28, 12));
  mockViewport("desktop");
  vi.spyOn(api, "getTags").mockResolvedValue([]);
  navigate("reports", {}, { replace: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ReportsView", () => {
  it("shows totals, dates in words, the change, the trend and the notes", async () => {
    const get = serve({ unconverted_currencies: ["USD"] });
    await show();
    expect(get).toHaveBeenCalledWith(
      expect.objectContaining({ start: "2026-01-01", end: "2026-12-28", compare: "previous_year" }),
    );
    expect(screen.getByRole("heading", { level: 1, name: "Reports" })).toBeTruthy();
    expect(
      screen.getByText(
        "Showing January 1, 2026 to December 28, 2026. Compared with January 1, 2025 to December 28, 2025.",
      ),
    ).toBeTruthy();
    expect(screen.getByText(/Up \$200\.00 \(\+25%\)/)).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("aria-label")).toContain("highest in Jan 2026 at $600.00");
    expect(screen.getByText("Show the numbers")).toBeTruthy();
    expect(screen.getByText("Not included: USD (no exchange rate yet).")).toBeTruthy();
    expect(screen.getByText(/Transfers between accounts are left out/)).toBeTruthy();
    // A group only the earlier dates have: zero, and the drop.
    expect(screen.getByText(/Down \$50\.00 \(−100%\)/)).toBeTruthy();
  });

  it("keeps choices in the address, and defaults out of it", async () => {
    serve();
    await show();
    await choose("Dates", "last-month");
    await choose("Grouped by", "account");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Income" }));
    });
    expect(address()).toEqual({ range: "last-month", group: "account", kind: "income" });
    await choose("Dates", "this-year");
    expect(address()).toEqual({ group: "account", kind: "income" });
    await choose("Dates", "custom");
    expect(address()).toMatchObject({ range: "custom", from: "2026-01-01", to: "2026-12-28" });
    await choose("From", "2026-03-01");
    expect(address().from).toBe("2026-03-01");
    await choose("From", "2027-03-01");
    expect(screen.getByText(/From date is after the To date/)).toBeTruthy();
  });

  it("says when nothing was recorded earlier, with no percentage or chart series for it", async () => {
    serve({ previous_has_records: false, previous_total: 0 });
    await show();
    expect(screen.getByText("Nothing recorded from January 1, 2025 to December 28, 2025.")).toBeTruthy();
    expect(screen.queryByText(/%\)/)).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Change" })).toBeNull();
  });

  it("draws no bar for a zero or negative total and skips a one month chart", async () => {
    serve({
      total: -30,
      previous_total: 0,
      months: [{ month: "2026-12", total: -30, previous_month: "2025-12", previous_total: 0 }],
      groups: [group("c1", "Groceries", { total: -30, previous_total: 0, share_percent: null })],
    });
    const { container } = await show();
    expect(screen.getByText(/Refunds were more than spending/)).toBeTruthy();
    expect(container.querySelector("[data-bar]")).toBeNull();
    expect(screen.getByText("No share")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("explains overlapping tags and links only real tags", async () => {
    navigate("reports", { group: "tag" }, { replace: true });
    serve({ groups_overlap: true, groups: [group("t1", "Trip"), group("untagged", "Untagged")] });
    await show();
    expect(screen.getByText(/A transaction with two tags counts in both/)).toBeTruthy();
    expect(see("Trip").getAttribute("href")).toContain("tag=t1");
    expect(screen.queryByRole("link", { name: "Untagged: see transactions" })).toBeNull();
  });

  it.each([
    ["category", "c1", "category=c1"],
    ["category", "uncategorized", "uncategorized=1"],
    ["person", "unassigned", "person=unassigned"],
    ["account", "a1", "account=a1"],
  ])("links a %s group to the ledger (%s)", async (by, id, expected) => {
    navigate("reports", { group: by }, { replace: true });
    serve({ groups: [group(id, "Thing")] });
    await show();
    const link = see(id === "unassigned" ? "Joint or unassigned" : "Thing");
    expect(link.getAttribute("href")).toContain(expected);
    expect(link.getAttribute("href")).toContain("from=2026-01-01&to=2026-12-28");
    fireEvent.click(link);
    expect(parseRoute(window.location.search).view).toBe("ledger");
  });

  it("sends a payee to the ledger without putting the name in the address", async () => {
    navigate("reports", { group: "payee" }, { replace: true });
    serve({ groups: [group("Corner Shop", "Corner Shop")] });
    await show();
    fireEvent.click(screen.getByRole("button", { name: "Corner Shop: see transactions" }));
    expect(window.location.search).toContain("view=ledger");
    expect(window.location.search).not.toContain("Corner");
    expect(sessionStorage.getItem("folio_route_typed")).toContain("Corner Shop");
  });

  it("shows 25 groups, then more, then the rest as one row", async () => {
    mockViewport("phone");
    serve({
      groups: Array.from({ length: 30 }, (_, i) => group(`g${i}`, `Group ${i}`)),
      other: { group_count: 12, total: 40, previous_total: 10 },
    });
    await show();
    const rows = () => within(screen.getByRole("list", { name: "By category" })).getAllByRole("listitem");
    expect(rows()).toHaveLength(25);
    expect(screen.queryByText("12 more")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(rows()).toHaveLength(31);
    expect(rows()[30].textContent).toContain("12 more");
    expect(document.activeElement).toBe(see("Group 25"));
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("keeps the old result while updating and ignores a late reply", async () => {
    const waiting: ((r: ReportResponse) => void)[] = [];
    vi.spyOn(api, "getReport").mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
    await show();
    expect(screen.getByText("Loading the report…")).toBeTruthy();
    await act(async () => waiting[0](report()));
    await choose("Dates", "last-year");
    expect(screen.getByText("Updating the report…")).toBeTruthy();
    expect(screen.getByText("Groceries", { selector: "th span span" })).toBeTruthy();
    await choose("Dates", "last-month");
    await act(async () => waiting[2](report({ total: 222 })));
    await act(async () => waiting[1](report({ total: 111 })));
    expect(document.body.textContent).toContain("$222.00");
    expect(document.body.textContent).not.toContain("$111.00");
  });

  it("offers Retry after an error", async () => {
    const get = vi.spyOn(api, "getReport").mockRejectedValueOnce(new ApiError("No luck.", 400));
    get.mockResolvedValue(report());
    await show();
    expect(screen.getByRole("alert").textContent).toContain("Couldn't load the report. No luck.");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(see("Groceries")).toBeTruthy();
  });

  it("suggests other dates when there is nothing", async () => {
    serve({ total: 0, transaction_count: 0, groups: [], months: [] });
    await show();
    expect(screen.getByText("No spending recorded from January 1, 2026 to December 28, 2026.")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show last year" }));
    });
    expect(address()).toEqual({ range: "last-year" });
  });
});
