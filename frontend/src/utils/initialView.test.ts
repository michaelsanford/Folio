import { describe, it, expect } from "vitest";
import { parseInitialView, takeInitialView } from "./initialView";

describe("initial view from ?view=", () => {
  it("opens the named tab", () => {
    expect(parseInitialView("?view=ledger")).toBe("ledger");
    expect(parseInitialView("?view=ingestion")).toBe("ingestion");
  });

  it("falls back to the dashboard for missing or unknown values", () => {
    expect(parseInitialView("")).toBe("dashboard");
    expect(parseInitialView("?view=settings")).toBe("dashboard");
    expect(parseInitialView("?view=__proto__")).toBe("dashboard");
  });

  it("removes the query string from the address bar", () => {
    window.history.replaceState(null, "", "/?view=budgeting");
    expect(takeInitialView()).toBe("budgeting");
    expect(window.location.search).toBe("");
    expect(window.location.pathname).toBe("/");
  });

  it("preserves query parameters on /oauth/authorize", () => {
    window.history.replaceState(null, "", "/oauth/authorize?client_id=abc&state=123");
    expect(takeInitialView()).toBe("dashboard");
    expect(window.location.pathname).toBe("/oauth/authorize");
    expect(window.location.search).toBe("?client_id=abc&state=123");
  });
});
