import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { navigate, parseRoute, resetRoute, routeHref, setRouteParams, useRoute } from "./route";

const address = () => window.location.pathname + window.location.search;

beforeEach(() => {
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("reading an address", () => {
  it("opens the named view with its filters", () => {
    expect(parseRoute("?view=ledger&category=c1&from=2026-01-01")).toEqual({
      view: "ledger",
      params: { category: "c1", from: "2026-01-01" },
    });
  });

  it("falls back to the dashboard for missing or unknown views", () => {
    for (const search of ["", "?view=settings", "?view=__proto__"]) {
      expect(parseRoute(search)).toEqual({ view: "dashboard", params: {} });
    }
  });

  it("ignores unknown parameters, typed ones and unsafe values", () => {
    expect(parseRoute("?view=ledger&code=x&q=doctor&min=5&category=<script>").params).toEqual({});
  });
});

describe("writing an address", () => {
  it("leaves out what the person typed", () => {
    expect(routeHref({ view: "ledger", params: { category: "c1", q: "doctor", min: "5" } })).toBe(
      "/?view=ledger&category=c1"
    );
    expect(routeHref({ view: "dashboard", params: {} })).toBe("/");
  });
});

describe("moving around", () => {
  it("adds one history entry per view and none for the view already open", () => {
    const before = window.history.length;
    navigate("ledger", { category: "c1" });
    navigate("ledger", { category: "c1" });
    expect(window.history.length).toBe(before + 1);
    expect(address()).toBe("/?view=ledger&category=c1");
  });

  it("updates filters in place and drops empty ones", () => {
    const { result } = renderHook(() => useRoute());
    act(() => navigate("ledger", { category: "c1", account: "a1" }));
    const before = window.history.length;
    act(() => setRouteParams({ category: "", from: "2026-01-01", q: "doctor" }));
    expect(window.history.length).toBe(before);
    expect(address()).toBe("/?view=ledger&account=a1&from=2026-01-01");
    expect(result.current.params.q).toBe("doctor");
  });

  it("follows Back, bringing typed filters with it", () => {
    const { result } = renderHook(() => useRoute());
    act(() => navigate("ledger", { q: "doctor" }));
    const state: unknown = window.history.state;
    act(() => navigate("goals"));
    expect(result.current).toEqual({ view: "goals", params: {} });
    // What the browser does on Back: the old entry, then popstate.
    act(() => {
      window.history.replaceState(state, "", "/?view=ledger");
      window.dispatchEvent(new PopStateEvent("popstate", { state }));
    });
    expect(result.current).toEqual({ view: "ledger", params: { q: "doctor" } });
  });

  it("forgets what was typed at sign-out", () => {
    navigate("ledger", { account: "a1", q: "doctor" });
    resetRoute();
    expect(address()).toBe("/");
    expect(sessionStorage.getItem("folio_route_typed") ?? "").not.toContain("doctor");
  });

  it("leaves an app-connection request alone", () => {
    window.history.replaceState(null, "", "/oauth/authorize?client_id=abc&state=123");
    const { result } = renderHook(() => useRoute());
    expect(result.current.view).toBe("dashboard");
    act(() => resetRoute());
    expect(address()).toBe("/oauth/authorize?client_id=abc&state=123");
  });
});
