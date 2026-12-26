import { describe, expect, it } from "vitest";
import type { Account, AccountType } from "../../types";
import { householdTotals } from "../../utils/householdTotals";
import { barLength, groupAccounts, shareOf } from "./accountGroups";

const acc = (id: string, type: AccountType, current_balance: number, extra: Partial<Account> = {}): Account => ({
  id,
  name: id,
  type,
  currency: "CAD",
  current_balance,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...extra,
});

describe("groupAccounts", () => {
  it("sorts every kind of account into its group, in a fixed order", () => {
    const { own, owe, netWorth } = groupAccounts([
      acc("card", "CREDIT_CARD", 1_000),
      acc("student", "STUDENT_LOAN", 2_000),
      acc("car loan", "VEHICLE_LOAN", 3_000),
      acc("line", "LINE_OF_CREDIT", 4_000),
      acc("mortgage", "MORTGAGE", 90_000),
      acc("art", "OTHER_ASSET", 500),
      acc("car", "VEHICLE_ASSET", 8_000),
      acc("chequing", "CHECKING", 1_500),
      acc("shares", "NON_REGISTERED", 7_000),
      acc("tfsa", "TFSA", 20_000),
      acc("house", "REAL_ESTATE", 200_000),
    ]);
    expect(own.groups.map((g) => g.key)).toEqual(["home", "registered", "investments", "cash", "vehicles", "other_assets"]);
    expect(owe.groups.map((g) => g.key)).toEqual(["mortgage", "credit_lines", "cards", "vehicle_loans", "other_loans"]);
    expect([own.total, owe.total, netWorth]).toEqual([237_000, 100_000, 137_000]);
  });

  it("lists a group's accounts largest first", () => {
    const { own } = groupAccounts([acc("small", "TFSA", 10), acc("big", "RRSP", 30), acc("mid", "FHSA", 20)]);
    expect(own.groups).toHaveLength(1);
    expect(own.groups[0].accounts.map((a) => a.account.id)).toEqual(["big", "mid", "small"]);
  });

  it("moves balances below zero to the other side, and keeps net worth the same", () => {
    const accounts = [
      acc("overdrawn", "CHECKING", -300),
      acc("savings", "SAVINGS", 1_000),
      acc("overpaid", "CREDIT_CARD", -50),
      acc("card", "CREDIT_CARD", 200),
    ];
    const { own, owe, netWorth, crossed } = groupAccounts(accounts);
    expect(own.groups.map((g) => [g.key, g.total])).toEqual([["cash", 1_000], ["credits", 50]]);
    expect(owe.groups.map((g) => [g.key, g.total])).toEqual([["cards", 200], ["overdrawn", 300]]);
    expect(crossed).toBe(true);
    expect(netWorth).toBe(householdTotals(accounts).netWorth);
  });

  it("converts foreign accounts and sets aside those without a rate", () => {
    const { own, unconverted } = groupAccounts(
      [acc("us", "SAVINGS", 100, { currency: "USD" }), acc("eu", "SAVINGS", 100, { currency: "EUR" })],
      [],
      { CAD: 1, USD: 1.5 },
    );
    expect(own.total).toBe(150);
    expect(unconverted.map((a) => a.id)).toEqual(["eu"]);
  });

  it("leaves out filtered accounts, whatever their currency, and counts them", () => {
    const { own, unconverted, hiddenCount } = groupAccounts(
      [acc("a", "CASH", 10), acc("b", "CASH", 20), acc("c", "CASH", 5, { currency: "EUR" })],
      ["b", "c", "gone"],
    );
    expect([own.total, unconverted.length, hiddenCount]).toEqual([10, 0, 2]);
  });

  it("goes negative when debts are larger", () => {
    expect(groupAccounts([acc("a", "CASH", 10), acc("b", "PERSONAL_LOAN", 40)]).netWorth).toBe(-30);
  });

  it("keeps an empty account in its own group and copes with none at all", () => {
    expect(groupAccounts([acc("a", "CREDIT_CARD", 0)]).owe.groups.map((g) => [g.key, g.total])).toEqual([["cards", 0]]);
    expect(groupAccounts([])).toMatchObject({ netWorth: 0, own: { groups: [] }, owe: { groups: [] }, crossed: false });
  });
});

describe("bar maths", () => {
  it("keeps lengths between 0 and 100 and never divides by zero", () => {
    expect([barLength(25, 100), barLength(200, 100), barLength(-1, 100), barLength(5, 0)]).toEqual([25, 100, 0, 0]);
    expect([shareOf(1, 4), shareOf(0, 0)]).toEqual([25, null]);
  });
});
