import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import React from "react";
import type { NavTab } from "../../utils/route";
import { AppLayout } from "./AppLayout";
import { ThemeProvider } from "../../context/ThemeContext";
import { setNavOrder } from "../../utils/navPrefs";

const Layout: React.FC<{ tab: NavTab; children: React.ReactNode }> = ({ tab, children }) => (
  <ThemeProvider>
    <AppLayout activeTab={tab} onTabChange={vi.fn()} accounts={[]}>
      {children}
    </AppLayout>
  </ThemeProvider>
);

describe("AppLayout accessibility", () => {
  beforeEach(() => {
    localStorage.clear();
    setNavOrder(null);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("starts with a Skip to content link that focuses the main region", () => {
    const { container } = render(<Layout tab="dashboard"><h1>Dashboard</h1></Layout>);
    const link = screen.getByRole("link", { name: "Skip to content" });
    expect(container.querySelector("a, button, input, select, textarea, [tabindex]")).toBe(link);
    fireEvent.click(link);
    const main = screen.getByRole("main");
    expect(main.id).toBe("main-content");
    expect(document.activeElement).toBe(main);
  });

  it("marks the current item with aria-current in the sidebar, bottom nav and menu", () => {
    render(<Layout tab="ledger"><h1>Ledger</h1></Layout>);
    const side = within(screen.getByTestId("desktop-sidebar"));
    expect(side.getByRole("button", { name: "Ledger" }).getAttribute("aria-current")).toBe("page");
    expect(side.getByRole("button", { name: "Goals" }).getAttribute("aria-current")).toBeNull();
    const bottom = within(screen.getByRole("navigation", { name: "Primary" }));
    expect(bottom.getByRole("button", { name: "Ledger" }).getAttribute("aria-current")).toBe("page");
    fireEvent.click(screen.getByRole("button", { name: "Toggle navigation menu" }));
    const menu = within(document.getElementById("mobile-menu")!);
    expect(menu.getByRole("button", { name: "Ledger" }).getAttribute("aria-current")).toBe("page");
  });

  it("keeps the same five tabs on phones, with Reports in the menu", () => {
    render(<Layout tab="dashboard"><h1>Dashboard</h1></Layout>);
    const bottom = within(screen.getByRole("navigation", { name: "Primary" }));
    expect(bottom.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Dashboard", "Accounts", "Ledger", "Budget", "Goals",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Toggle navigation menu" }));
    expect(within(document.getElementById("mobile-menu")!).getByRole("button", { name: "Reports" })).toBeTruthy();
  });

  it("keeps visually hidden text inside the scrolling area", () => {
    render(<Layout tab="dashboard"><h1>Dashboard</h1></Layout>);
    expect(document.getElementById("main-content")!.classList.contains("relative")).toBe(true);
  });

  it("lets bottom-nav labels wrap rather than clip", () => {
    render(<Layout tab="dashboard"><h1>Dashboard</h1></Layout>);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.innerHTML).not.toContain("whitespace-nowrap");
    expect(nav.innerHTML).not.toContain("truncate");
  });

  it("moves focus to the new view's heading when the view changes, not on first load", () => {
    const { rerender } = render(<Layout tab="dashboard"><h1>Dashboard</h1></Layout>);
    expect(document.activeElement).toBe(document.body);
    rerender(<Layout tab="ledger"><h1>Ledger</h1></Layout>);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1, name: "Ledger" }));
  });

  it("falls back to the main region when the new view has no h1", () => {
    const { rerender } = render(<Layout tab="dashboard"><h1>Dashboard</h1></Layout>);
    rerender(<Layout tab="goals"><h2>Goals</h2></Layout>);
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("closes the mobile menu on Escape and returns focus to its button", () => {
    render(<Layout tab="dashboard"><h1>Dashboard</h1></Layout>);
    const toggle = screen.getByRole("button", { name: "Toggle navigation menu" });
    fireEvent.click(toggle);
    expect(document.getElementById("mobile-menu")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.getElementById("mobile-menu")).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("leaves document.title to the views", () => {
    document.title = "Rules · Folio";
    render(<Layout tab="rules"><h1>Rules</h1></Layout>);
    expect(document.title).toBe("Rules · Folio");
  });

  it("reorders sidebar, mobile menu, and bottom bar when nav_order is customized", () => {
    setNavOrder(["reports", "ledger", "investments", "budgeting", "dashboard"]);
    render(<Layout tab="dashboard"><h1>Dashboard</h1></Layout>);
    const bottom = within(screen.getByRole("navigation", { name: "Primary" }));
    expect(bottom.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Reports",
      "Ledger",
      "Investments",
      "Budget",
      "Dashboard",
    ]);

    const side = within(screen.getByTestId("desktop-sidebar").querySelector("nav")!);
    expect(side.getAllByRole("button").slice(0, 5).map((b) => b.textContent)).toEqual([
      "Reports",
      "Ledger",
      "Investments",
      "Budget",
      "Dashboard",
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Toggle navigation menu" }));
    const menu = document.getElementById("mobile-menu")!;
    fireEvent.click(within(menu).getByRole("button", { name: "Reorder menu" }));
    expect(document.getElementById("mobile-menu")).toBeNull();
    const dialog = screen.getByRole("dialog", { name: "Appearance" });
    expect(within(dialog).getByRole("list", { name: "Navigation order" })).toBeTruthy();
  });
});
