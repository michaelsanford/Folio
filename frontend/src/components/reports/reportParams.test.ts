import { describe, expect, it } from "vitest";
import type { Account, Category, HouseholdMember, Tag } from "../../types";
import { parseRoute, routeHref } from "../../utils/route";
import { setFormatPrefs, DEFAULT_FORMAT_PREFS } from "../../utils/format";
import { ledgerParams } from "./ledgerLink";
import { rangeDates, readReport, toQuery, validDay, type Known } from "./reportParams";
import { reportChange } from "./reportText";

const known: Known = {
  accounts: [{ id: "a1" } as Account, { id: "hidden", redacted: true } as Account],
  categories: [{ id: "c1", type: "EXPENSE" } as Category, { id: "move", type: "TRANSFER" } as Category],
  householdMembers: [{ id: "m1" } as HouseholdMember],
  tags: [{ id: "t1" } as Tag],
};
const today = new Date(2026, 11, 28, 23, 30);
const read = (search: string, at = today) => readReport(parseRoute(`?view=reports&${search}`).params, known, at);
const days = (range: Parameters<typeof rangeDates>[0], y: number, m: number, d: number) => {
  const { from, to } = rangeDates(range, new Date(y, m - 1, d, 23, 30));
  return `${from} ${to}`;
};

describe("report address", () => {
  it("defaults to this year's spending by category against last year", () => {
    expect(read("")).toEqual({
      kind: "expense",
      group: "category",
      range: "this-year",
      compare: "previous_year",
      from: "2026-01-01",
      to: "2026-12-28",
      account: "",
      category: "",
      person: "",
      tag: "",
    });
  });

  it("round trips every choice", () => {
    const params = {
      kind: "income",
      group: "person",
      range: "custom",
      compare: "previous_period",
      from: "2026-02-01",
      to: "2026-02-28",
      account: "a1",
      category: "c1",
      person: "m1",
      tag: "t1",
    };
    const view = readReport(parseRoute(routeHref({ view: "reports", params }).slice(1)).params, known, today);
    expect(view).toEqual(params);
    expect(toQuery(view)).toEqual({
      start: "2026-02-01",
      end: "2026-02-28",
      group_by: "member",
      kind: "income",
      compare: "previous_period",
      account_id: "a1",
      category_id: "c1",
      member_id: "m1",
      tag_id: "t1",
    });
  });

  it("falls back on unknown or impossible values", () => {
    const view = read(
      "kind=x&group=month&range=x&compare=x&account=hidden&category=move&person=nobody&tag=gone&from=2026-02-30",
    );
    expect(view).toEqual(read(""));
    expect(read("range=custom&from=2026-02-30&to=banana")).toMatchObject({ from: "2026-01-01", to: "2026-12-28" });
    expect(read("category=uncategorized&person=unassigned")).toMatchObject({
      category: "uncategorized",
      person: "unassigned",
    });
    expect(validDay("2025-02-29")).toBe("");
    expect(validDay("2028-02-29")).toBe("2028-02-29");
    expect(validDay("0202-01-01")).toBe("");
  });

  it("asks nothing when From is after To, and leaves out a comparison of nothing", () => {
    expect(toQuery(read("range=custom&from=2026-05-02&to=2026-05-01"))).toBeNull();
    expect(toQuery(read("compare=none"))!.compare).toBeUndefined();
  });
});

describe("ranges", () => {
  it("covers each range at year end", () => {
    expect(days("this-month", 2026, 12, 28)).toBe("2026-12-01 2026-12-28");
    expect(days("last-month", 2026, 12, 28)).toBe("2026-11-01 2026-11-30");
    expect(days("last-3-months", 2026, 12, 28)).toBe("2026-09-01 2026-11-30");
    expect(days("this-year", 2026, 12, 28)).toBe("2026-01-01 2026-12-28");
    expect(days("last-year", 2026, 12, 28)).toBe("2025-01-01 2025-12-31");
    expect(days("last-12-months", 2026, 12, 28)).toBe("2025-12-01 2026-11-30");
  });

  it("reaches into the year before in January", () => {
    expect(days("this-month", 2026, 1, 1)).toBe("2026-01-01 2026-01-01");
    expect(days("last-month", 2026, 1, 15)).toBe("2025-12-01 2025-12-31");
    expect(days("last-3-months", 2026, 1, 15)).toBe("2025-10-01 2025-12-31");
    expect(days("last-12-months", 2026, 1, 15)).toBe("2025-01-01 2025-12-31");
  });

  it("handles month ends and leap years", () => {
    expect(days("last-month", 2026, 3, 31)).toBe("2026-02-01 2026-02-28");
    expect(days("last-month", 2028, 3, 31)).toBe("2028-02-01 2028-02-29");
    expect(days("last-3-months", 2026, 5, 31)).toBe("2026-02-01 2026-04-30");
    expect(days("this-month", 2028, 2, 29)).toBe("2028-02-01 2028-02-29");
    expect(days("last-12-months", 2028, 3, 1)).toBe("2027-03-01 2028-02-29");
  });
});

describe("change wording", () => {
  it("says the direction, dollars and percent, with more spending as bad news", () => {
    setFormatPrefs(DEFAULT_FORMAT_PREFS);
    expect(reportChange(5540, 5120, "expense", "CAD")).toEqual({
      direction: "up",
      text: "Up $420.00 (+8.2%)",
      good: false,
    });
    expect(reportChange(5540, 5120, "income", "CAD").good).toBe(true);
    expect(reportChange(50, 100, "expense", "CAD")).toMatchObject({ text: "Down $50.00 (−50%)", good: true });
    expect(reportChange(0.1 + 0.2, 0.3, "expense", "CAD")).toMatchObject({ text: "No change", good: null });
  });

  it("gives no percentage from a zero or negative earlier total", () => {
    expect(reportChange(20, 0, "expense", "CAD").text).toBe("Up $20.00");
    expect(reportChange(20, -5, "expense", "CAD").text).toBe("Up $25.00");
    expect(reportChange(-20, 0, "expense", "CAD").text).toBe("Down $20.00");
  });
});

describe("ledger links", () => {
  const query = (patch: Partial<Parameters<typeof ledgerParams>[0]> = {}) =>
    ({ start: "2026-01-01", end: "2026-12-28", group_by: "category", kind: "expense", ...patch }) as const;
  const dates = { from: "2026-01-01", to: "2026-12-28" };

  it("carries the dates, the filters and the group for every grouping", () => {
    expect(ledgerParams(query({ account_id: "a1", tag_id: "t1", member_id: "unassigned" }), "c1")).toEqual({
      ...dates,
      account: "a1",
      tag: "t1",
      person: "unassigned",
      category: "c1",
    });
    expect(ledgerParams(query(), "uncategorized")).toEqual({ ...dates, uncategorized: "1" });
    expect(ledgerParams(query({ group_by: "payee", category_id: "uncategorized" }), "Corner Shop")).toEqual({
      ...dates,
      uncategorized: "1",
      q: "Corner Shop",
    });
    expect(ledgerParams(query({ group_by: "member" }), "unassigned")).toEqual({ ...dates, person: "unassigned" });
    expect(ledgerParams(query({ group_by: "account" }), "a1")).toEqual({ ...dates, account: "a1" });
    expect(ledgerParams(query({ group_by: "tag" }), "t1")).toEqual({ ...dates, tag: "t1" });
  });

  it("makes no link the ledger can't honour", () => {
    expect(ledgerParams(query({ group_by: "tag" }), "untagged")).toBeNull();
    expect(ledgerParams(query({ group_by: "tag", tag_id: "t1" }), "t2")).toBeNull();
  });
});
