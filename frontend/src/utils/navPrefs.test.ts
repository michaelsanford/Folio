import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_NAV_ORDER, MOBILE_BOTTOM_NAV_COUNT } from "../constants/navItems";
import {
  getNavOrder,
  moveNavItem,
  resetNavOrder,
  resolveNavOrder,
  sanitizeNavOrder,
  setNavOrder,
} from "./navPrefs";

describe("navPrefs", () => {
  beforeEach(() => {
    localStorage.clear();
    resetNavOrder();
  });

  it("sanitizes invalid, duplicate, unknown, and default orders", () => {
    expect(sanitizeNavOrder(null)).toBeNull();
    expect(sanitizeNavOrder("dashboard")).toBeNull();
    expect(sanitizeNavOrder([])).toBeNull();
    expect(sanitizeNavOrder(["not-a-tab"])).toBeNull();
    expect(sanitizeNavOrder([...DEFAULT_NAV_ORDER])).toBeNull();

    const cleaned = sanitizeNavOrder(["reports", "dashboard", "reports", "unknown"]);
    expect(cleaned).toEqual([
      "reports",
      "dashboard",
      "accounts",
      "ledger",
      "budgeting",
      "goals",
      "loans",
      "investments",
      "ingestion",
      "rules",
    ]);
  });

  it("filters editor-only tabs after ordering so viewers always get 5 bottom-bar tabs", () => {
    const custom = ["ingestion", "rules", "reports", "dashboard", "ledger"] as const;
    const editorOrder = resolveNavOrder(custom, true);
    expect(editorOrder.slice(0, MOBILE_BOTTOM_NAV_COUNT)).toEqual([
      "ingestion",
      "rules",
      "reports",
      "dashboard",
      "ledger",
    ]);

    const viewerOrder = resolveNavOrder(custom, false);
    expect(viewerOrder).not.toContain("ingestion");
    expect(viewerOrder).not.toContain("rules");
    expect(viewerOrder.slice(0, MOBILE_BOTTOM_NAV_COUNT)).toEqual([
      "reports",
      "dashboard",
      "ledger",
      "accounts",
      "budgeting",
    ]);
  });

  it("moves items immutably and ignores out-of-bounds indices", () => {
    const start = ["dashboard", "accounts", "ledger"] as const;
    expect(moveNavItem(start, 2, 0)).toEqual(["ledger", "dashboard", "accounts"]);
    expect(start).toEqual(["dashboard", "accounts", "ledger"]);
    expect(moveNavItem(start, 1, 1)).toEqual(["dashboard", "accounts", "ledger"]);
    expect(moveNavItem(start, -1, 1)).toEqual(["dashboard", "accounts", "ledger"]);
    expect(moveNavItem(start, 0, 5)).toEqual(["dashboard", "accounts", "ledger"]);
  });

  it("persists custom order in localStorage and removes it when reset", () => {
    setNavOrder(["ledger", "dashboard"]);
    expect(getNavOrder()?.[0]).toBe("ledger");
    expect(JSON.parse(localStorage.getItem("folio.nav.order")!)[0]).toBe("ledger");

    resetNavOrder();
    expect(getNavOrder()).toBeNull();
    expect(localStorage.getItem("folio.nav.order")).toBeNull();
  });
});
