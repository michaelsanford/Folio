import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import React from "react";
import { AppLayout } from "./AppLayout";
import { ThemeProvider } from "../../context/ThemeContext";
import type { Account, FxRates, HouseholdMember } from "../../types";
import { mockViewport } from "../../test/viewport";

const mockAccounts: Account[] = [
  {
    id: "acc-1",
    name: "Main Checking",
    type: "CHECKING",
    institution: "RBC",
    account_number_mask: "*1234",
    currency: "CAD",
    current_balance: 2500,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const mockMembers: HouseholdMember[] = [
  {
    id: "mem-1",
    name: "Alex",
    role: "Owner",
    color: "#3fae86",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

describe("AppLayout Collapsible Sidebar", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const renderLayout = (props?: {
    onTabChange?: (tab: any) => void;
    onManageHousehold?: () => void;
    onSignOut?: () => void;
    householdMembers?: HouseholdMember[];
    accounts?: Account[];
    fxRates?: FxRates;
  }) =>
    render(
      <ThemeProvider>
        <AppLayout
          activeTab="dashboard"
          onTabChange={props?.onTabChange ?? vi.fn()}
          accounts={props?.accounts ?? mockAccounts}
          fxRates={props?.fxRates}
          householdMembers={props?.householdMembers ?? mockMembers}
          onManageHousehold={props?.onManageHousehold ?? vi.fn()}
          onSignOut={props?.onSignOut}
        >
          <div>Main View</div>
        </AppLayout>
      </ThemeProvider>
    );

  it("renders expanded by default with icons and labels, the net worth figures and 20px icons", () => {
    renderLayout();

    const sidebar = screen.getByTestId("desktop-sidebar");
    expect(sidebar.getAttribute("data-collapsed")).toBe("false");
    expect(sidebar.className).toContain("w-64");

    const inside = within(sidebar);
    expect(inside.getByText("Folio")).toBeDefined();
    expect(inside.getByText("Net worth")).toBeDefined();
    expect(inside.getByText("Dashboard")).toBeDefined();
    expect(inside.getByText("Ledger")).toBeDefined();

    const ledgerBtn = inside.getByRole("button", { name: "Ledger" });
    const ledgerSvg = ledgerBtn.querySelector("svg");
    expect(ledgerSvg?.getAttribute("class")).toContain("w-5");
    expect(ledgerSvg?.getAttribute("class")).toContain("h-5");
  });

  it("converts foreign accounts in the totals and names a currency it can't", () => {
    const foreign = (id: string, currency: string): Account => ({ ...mockAccounts[0], id, currency, current_balance: 1000 });
    renderLayout({
      accounts: [...mockAccounts, foreign("acc-usd", "USD"), foreign("acc-eur", "EUR")],
      fxRates: { CAD: 1, USD: 1.4 },
    });
    const figures = screen.getByTestId("sidebar-figures");
    expect(figures.querySelectorAll(".money")[0].textContent).toBe("$3,900");
    expect(figures.textContent).toContain("Not included: EUR (no exchange rate yet)");
  });

  it("shows net worth, assets and debt as one decimal-aligned stack, debt as a positive amount", () => {
    renderLayout();
    const figures = screen.getByTestId("sidebar-figures");
    expect(figures.querySelector("dl")!.className).toContain("money-stack");
    const labels = [...figures.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(labels).toEqual(["Net worth", "Assets", "Debt"]);
    // Whole dollars on every row: the stack never mixes cents.
    expect(figures.querySelectorAll(".money-cents")).toHaveLength(0);
    const debt = figures.querySelectorAll<HTMLElement>(".money")[2];
    expect(debt.dataset.tone).toBe("plain");
    expect(debt.textContent!.startsWith("−")).toBe(false);
  });

  it("puts Household, Appearance, then you and Sign out in the foot, with no palette name, swatch or mode toggle", () => {
    const onManageHousehold = vi.fn();
    const onSignOut = vi.fn();
    renderLayout({ onManageHousehold, onSignOut });
    const foot = within(screen.getByTestId("sidebar-foot"));
    const names = foot.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(names[0]).toMatch(/household/i);
    expect(names[1]).toBe("Appearance");
    expect(names[names.length - 1]).toBe("Sign out");
    const sidebar = within(screen.getByTestId("desktop-sidebar"));
    expect(sidebar.queryByRole("button", { name: "Toggle colour mode" })).toBeNull();
    expect(sidebar.queryByText("Folio Emerald")).toBeNull();
    fireEvent.click(foot.getByRole("button", { name: /household/i }));
    expect(onManageHousehold).toHaveBeenCalledTimes(1);
  });

  it("collapses to icon-only mode, enlarges icons to w-6 h-6, persists state, and expands back", () => {
    const onTabChange = vi.fn();
    renderLayout({ onTabChange });

    const sidebar = screen.getByTestId("desktop-sidebar");
    const inside = within(sidebar);

    fireEvent.click(inside.getByRole("button", { name: "Collapse sidebar" }));

    expect(sidebar.getAttribute("data-collapsed")).toBe("true");
    expect(sidebar.className).toContain("w-[72px]");
    expect(localStorage.getItem("folio-sidebar-collapsed")).toBe("true");

    // Text labels and Net worth snapshot are hidden in icon-only mode
    expect(inside.queryByText("Net worth")).toBeNull();
    expect(inside.queryByText("Dashboard")).toBeNull();
    expect(inside.queryByText("Ledger")).toBeNull();

    // Collapsed nav buttons keep accessible aria-label + title tooltips and enlarged w-6 h-6 icons
    const collapsedLedgerBtn = inside.getByRole("button", { name: "Ledger" });
    expect(collapsedLedgerBtn.getAttribute("title")).toBe("Ledger");
    const collapsedSvg = collapsedLedgerBtn.querySelector("svg");
    expect(collapsedSvg?.getAttribute("class")).toContain("w-6");
    expect(collapsedSvg?.getAttribute("class")).toContain("h-6");

    fireEvent.click(collapsedLedgerBtn);
    expect(onTabChange).toHaveBeenCalledWith("ledger");

    // Expand back to icons + labels
    fireEvent.click(inside.getByRole("button", { name: "Expand sidebar" }));
    expect(sidebar.getAttribute("data-collapsed")).toBe("false");
    expect(sidebar.className).toContain("w-64");
    expect(localStorage.getItem("folio-sidebar-collapsed")).toBe("false");
    expect(inside.getByText("Net worth")).toBeDefined();
    expect(inside.getByText("Ledger")).toBeDefined();
  });

  it("initializes collapsed from localStorage and keeps utility buttons interactive", () => {
    localStorage.setItem("folio-sidebar-collapsed", "true");
    const onManageHousehold = vi.fn();
    renderLayout({ onManageHousehold });

    const sidebar = screen.getByTestId("desktop-sidebar");
    expect(sidebar.getAttribute("data-collapsed")).toBe("true");
    const inside = within(sidebar);

    // Household button clickable in collapsed mode, with a tooltip
    const householdBtn = inside.getByRole("button", { name: /household/i });
    expect(householdBtn.getAttribute("title")).toBe(householdBtn.getAttribute("aria-label"));
    fireEvent.click(householdBtn);
    expect(onManageHousehold).toHaveBeenCalledTimes(1);

    // The rail keeps your avatar, labelled
    expect(inside.getByRole("button", { name: "Your profile" })).toBeDefined();
    expect(inside.queryByRole("button", { name: "Toggle colour mode" })).toBeNull();

    // Appearance button opens theme modal from collapsed mode
    const appearanceBtn = inside.getByRole("button", { name: "Appearance" });
    fireEvent.click(appearanceBtn);
    expect(screen.getByText("Appearance")).toBeDefined();
  });

  it("renders a Sign out button when onSignOut is provided and invokes it on click", () => {
    const onSignOut = vi.fn();
    render(
      <ThemeProvider>
        <AppLayout
          activeTab="dashboard"
          onTabChange={vi.fn()}
          accounts={mockAccounts}
          householdMembers={mockMembers}
          onManageHousehold={vi.fn()}
          onSignOut={onSignOut}
        >
          <div>Main View</div>
        </AppLayout>
      </ThemeProvider>
    );

    const sidebar = screen.getByTestId("desktop-sidebar");
    const signOutBtn = within(sidebar).getByRole("button", { name: "Sign out" });
    fireEvent.click(signOutBtn);
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});

describe("Sidebar on a tablet", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  const renderTablet = () =>
    render(
      <ThemeProvider>
        <AppLayout activeTab="dashboard" onTabChange={vi.fn()} accounts={mockAccounts}>
          <div>Main View</div>
        </AppLayout>
      </ThemeProvider>
    );

  it("starts as the narrow rail when nothing is stored", () => {
    mockViewport("tablet");
    renderTablet();
    expect(screen.getByTestId("desktop-sidebar").getAttribute("data-collapsed")).toBe("true");
  });

  it("keeps a stored choice to show the full sidebar", () => {
    mockViewport("tablet");
    localStorage.setItem("folio-sidebar-collapsed", "false");
    renderTablet();
    expect(screen.getByTestId("desktop-sidebar").getAttribute("data-collapsed")).toBe("false");
  });

  it("starts expanded on a desktop", () => {
    mockViewport("desktop");
    renderTablet();
    expect(screen.getByTestId("desktop-sidebar").getAttribute("data-collapsed")).toBe("false");
  });
});
