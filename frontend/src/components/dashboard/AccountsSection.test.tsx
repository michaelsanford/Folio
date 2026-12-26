import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import type { Account, AccountType, FxRates } from "../../types";
import { getAboutMe, setAboutMe } from "../../utils/aboutMe";
import { AccountsSection } from "./AccountsSection";

const acc = (name: string, type: AccountType, current_balance: number, extra: Partial<Account> = {}): Account => ({
  id: name,
  name,
  type,
  currency: "CAD",
  current_balance,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const household = [
  acc("Cottage", "REAL_ESTATE", 300_000),
  acc("Everyday", "CHECKING", 4_000),
  acc("Rainy day", "SAVINGS", 1_000),
  acc("Cottage loan", "MORTGAGE", 100_000),
  acc("Blue card", "CREDIT_CARD", 500, { credit_limit: 2_000 }),
];

const show = (accounts: Account[], hidden: string[] = [], fxRates?: FxRates) =>
  render(<AccountsSection accounts={accounts} hiddenAccountIds={hidden} fxRates={fxRates} onNavigate={vi.fn()} />);
const row = (name: RegExp) => screen.getByRole("button", { name });
const bar = (key: string) => document.querySelector<HTMLElement>(`[data-group="${key}"]`)!;

describe("AccountsSection", () => {
  beforeEach(() => setAboutMe({}));

  it("is a picture by default, and remembers the list", () => {
    show(household);
    expect(screen.getByRole("button", { name: "Chart" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(getAboutMe().dashboard_accounts_view).toBe("list");
    expect(screen.getAllByRole("listitem")).toHaveLength(household.length);
    expect(bar("home")).toBeNull();
  });

  it("puts both bars on one scale and says it all in words", () => {
    show(household);
    expect(bar("home").parentElement!.style.width).toBe("100%");
    expect(parseFloat(bar("mortgage").parentElement!.style.width)).toBeCloseTo((100_500 / 305_000) * 100, 3);
    expect(
      screen.getByText(
        "You own $305,000: Home $300,000, Cash $5,000. You owe $100,500: Mortgage $100,000, Credit cards $500. Net worth $204,500",
      ),
    ).toBeDefined();
    expect(row(/Credit cards.*1 account · <1%.*\$ ?500/)).toBeDefined();
  });

  it("opens a group from its row, with bars on the group's own scale", () => {
    show(household);
    const cash = row(/^Cash/);
    expect(cash.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(cash);
    expect(cash.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(cash.getAttribute("aria-controls")!)!;
    expect(within(panel).getAllByTestId("account-bar").map((b) => b.style.width)).toEqual(["100%", "25%"]);
    fireEvent.click(cash);
    expect(cash.getAttribute("aria-expanded")).toBe("false");
  });

  it("opens a group from the bar and moves to its row", () => {
    show(household);
    fireEvent.click(bar("cards"));
    const cards = row(/^Credit cards/);
    expect(cards.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(cards);
    expect(screen.getByText("Blue card")).toBeDefined();
    expect(screen.getByText(/left$/).textContent).toBe("$1,500 left");
    // A single account has nothing to be compared with.
    expect(screen.queryByTestId("account-bar")).toBeNull();
  });

  it("keeps the bar out of the tab order", () => {
    show(household);
    expect(bar("home").tabIndex).toBe(-1);
    expect(bar("home").closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("says so when debts are larger", () => {
    show([acc("Wallet", "CASH", 100), acc("Loan", "PERSONAL_LOAN", 400)]);
    expect(screen.getByText("Net worth (you owe more than you own)").parentElement!.textContent).toContain("−$300");
    expect(bar("other_loans").parentElement!.style.width).toBe("100%");
  });

  it("explains overdrawn accounts and overpaid cards", () => {
    show([acc("Everyday", "CHECKING", -50), acc("Blue card", "CREDIT_CARD", -20, { credit_limit: 1_000 })]);
    expect(row(/^Accounts below zero.*\$ ?50/)).toBeDefined();
    expect(row(/^Owed back to you.*\$ ?20/)).toBeDefined();
    expect(screen.getByText(/Net worth is the same\./)).toBeDefined();
  });

  it("lists accounts without an exchange rate apart, and converts the rest", () => {
    show(
      [
        acc("US savings", "SAVINGS", 100, { currency: "USD" }),
        acc("Euro savings", "SAVINGS", 80, { currency: "EUR" }),
      ],
      [],
      { CAD: 1, USD: 1.5 },
    );
    expect(screen.getByText("There is no exchange rate yet for EUR.")).toBeDefined();
    expect(screen.getByText("Euro savings")).toBeDefined();
    fireEvent.click(row(/^Cash/));
    expect(screen.getByText("about $150 in CAD")).toBeDefined();
  });

  it("counts the accounts the filter leaves out", () => {
    show(household, ["Everyday"]);
    expect(row(/^Cash.*\$ ?1,000/)).toBeDefined();
    expect(screen.getByText("1 account left out by the filter isn't shown.")).toBeDefined();
  });

  it("copes with no accounts, only empty ones, and only unconverted ones", () => {
    const { unmount } = show([]);
    expect(screen.getByText("No accounts to show")).toBeDefined();
    unmount();
    const empty = show([acc("Everyday", "CHECKING", 0)]);
    expect(row(/^Cash.*\$ ?0/)).toBeDefined();
    expect(document.body.innerHTML).not.toContain("NaN");
    empty.unmount();
    show([acc("Euro savings", "SAVINGS", 80, { currency: "EUR" })]);
    expect(screen.getByText("Not in the picture")).toBeDefined();
    expect(document.querySelector("[data-group]")).toBeNull();
  });
});
