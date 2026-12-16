import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { App, startupPolicy } from "./App";
import { api, ApiError } from "./services/api";
import { emitWriteConflict, notify } from "./services/notifications";
import type { BootstrapResponse } from "./types";

vi.mock("./components/common/LazyChart", () => ({
  LazyChart: () => <div data-testid="mock-chart" />,
}));

const bootstrap: BootstrapResponse = {
  accounts: [
    {
      id: "acc-1",
      name: "RBC Chequing",
      type: "CHECKING",
      currency: "CAD",
      current_balance: 5000,
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ],
  categories: [],
  analytics: {
    current_net_worth: 5000,
    total_assets: 5000,
    total_liabilities: 0,
    monthly_cash_flow: { total_income: 0, total_expenses: 0, net_savings: 0, savings_rate: 0 },
    net_worth_history: [],
    category_spending: [],
    sankey: { nodes: [], links: [] },
  },
  household_members: [],
  limits: { max_upload_mb: 5 },
};

describe("App data loading", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(api.auth, "getStatus").mockResolvedValue({
      authenticated: true,
      auth_required: true,
      auth_mode: "cognito",
      cognito_enabled: true,
    });
    vi.spyOn(api, "getBootstrap").mockResolvedValue(bootstrap);
    vi.spyOn(api, "getAccounts");
    vi.spyOn(api, "getCategories");
    vi.spyOn(api, "getDashboardAnalytics");
    vi.spyOn(api.household, "getMembers");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads the shell with one bootstrap request and renders the lazy dashboard", async () => {
    render(<App />);

    await waitFor(
      () => {
        expect(screen.getAllByText("RBC Chequing").length).toBeGreaterThan(0);
      },
      { timeout: 5000 }
    );
    // The lazily loaded dashboard replaces the Suspense fallback
    await waitFor(() => {
      expect(screen.queryByText("Loading…")).toBeNull();
    });

    expect(api.getBootstrap).toHaveBeenCalledTimes(1);
    expect(api.getAccounts).not.toHaveBeenCalled();
    expect(api.getCategories).not.toHaveBeenCalled();
    expect(api.getDashboardAnalytics).not.toHaveBeenCalled();
    expect(api.household.getMembers).not.toHaveBeenCalled();
  });

  it("reloads everything and shows the notice after a vault conflict", async () => {
    render(<App />);
    await waitFor(() => expect(api.getBootstrap).toHaveBeenCalledTimes(1));

    act(() => {
      notify("The vault was changed elsewhere.", "warning");
      emitWriteConflict();
    });

    await waitFor(() => expect(api.getBootstrap).toHaveBeenCalledTimes(2));
    const region = screen
      .getAllByRole("status")
      .find((el) => el.getAttribute("aria-live") === "polite");
    expect(region?.textContent).toContain("The vault was changed elsewhere.");
  });
});

describe("App start-up", () => {
  const HINT_KEY = "folio:signed-in";
  const signedIn = {
    authenticated: true,
    auth_required: true,
    auth_mode: "cognito" as const,
    cognito_enabled: true,
  };
  const signedOut = { ...signedIn, authenticated: false };
  const originalPolicy = { ...startupPolicy };

  beforeEach(() => {
    localStorage.clear();
    startupPolicy.baseDelayMs = 1;
    startupPolicy.maxDelayMs = 1;
    vi.spyOn(api, "getBootstrap").mockResolvedValue(bootstrap);
  });

  afterEach(() => {
    Object.assign(startupPolicy, originalPolicy);
    vi.restoreAllMocks();
  });

  it("draws the app at once when this browser was signed in, before the check answers", async () => {
    localStorage.setItem(HINT_KEY, JSON.stringify({ auth_mode: "cognito" }));
    let answer: (v: BootstrapResponse) => void = () => {};
    vi.mocked(api.getBootstrap).mockReturnValue(new Promise((r) => (answer = r)));
    vi.spyOn(api.auth, "getStatus").mockResolvedValue(signedIn);

    render(<App />);
    // The shell (its navigation) is up while the session check is still pending.
    expect(screen.getAllByText("Dashboard").length).toBeGreaterThan(0);
    expect(api.getBootstrap).toHaveBeenCalledTimes(1);
    // With a hint the data is requested directly, without a status call first.
    expect(api.auth.getStatus).not.toHaveBeenCalled();

    await act(async () => answer(bootstrap));
    await waitFor(() => expect(screen.getAllByText("RBC Chequing").length).toBeGreaterThan(0));
  });

  it("shows the mark, then says it is waking up, while a first check is slow", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(api.auth, "getStatus").mockReturnValue(new Promise(() => {}));
      render(<App />);
      expect(screen.getByAltText("Folio")).toBeDefined();
      expect(screen.queryByText("Folio is waking up…")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      expect(screen.getByText("Folio is waking up…")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rides out a server that fails while starting, and never shows the sign-in screen for it", async () => {
    const status = vi
      .spyOn(api.auth, "getStatus")
      .mockRejectedValueOnce(new ApiError("Bad gateway", 502))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(signedIn);

    render(<App />);
    await waitFor(() => expect(screen.getAllByText("RBC Chequing").length).toBeGreaterThan(0));
    expect(status).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/Sign in with your invited account/)).toBeNull();
    expect(JSON.parse(localStorage.getItem(HINT_KEY) ?? "null")).toEqual({ auth_mode: "cognito" });
  });

  it("says Folio isn't responding after the deadline, and tries again on request", async () => {
    startupPolicy.deadlineMs = 0;
    const status = vi.spyOn(api.auth, "getStatus").mockRejectedValue(new TypeError("Failed to fetch"));

    render(<App />);
    expect(await screen.findByText("Folio isn’t responding.")).toBeDefined();
    expect(screen.queryByText(/Sign in with your invited account/)).toBeNull();

    status.mockResolvedValue(signedIn);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.getAllByText("RBC Chequing").length).toBeGreaterThan(0));
  });

  it("forgets the hint and shows the sign-in screen when the session has ended", async () => {
    localStorage.setItem(HINT_KEY, JSON.stringify({ auth_mode: "cognito" }));
    vi.mocked(api.getBootstrap).mockRejectedValue(new ApiError("Unauthorized", 401));
    vi.spyOn(api.auth, "getStatus").mockResolvedValue(signedOut);

    render(<App />);
    expect(await screen.findByText(/Sign in with your invited account/)).toBeDefined();
    expect(localStorage.getItem(HINT_KEY)).toBeNull();
    // Bootstrap was tried once; status was asked only after the 401.
    expect(api.getBootstrap).toHaveBeenCalledTimes(1);
    expect(api.auth.getStatus).toHaveBeenCalledTimes(1);
  });


  it("renews an expired session quietly and never shows the sign-in screen", async () => {
    localStorage.setItem(HINT_KEY, JSON.stringify({ auth_mode: "cognito" }));
    vi.mocked(api.getBootstrap).mockRestore();
    const status = vi.spyOn(api.auth, "getStatus").mockResolvedValue(signedIn);
    let bootstraps = 0;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        const json = (code: number, body: unknown) =>
          new Response(JSON.stringify(body), { status: code, headers: { "Content-Type": "application/json" } });
        if (url.startsWith("/api/bootstrap")) return ++bootstraps === 1 ? json(401, { detail: "Unauthorized" }) : json(200, bootstrap);
        if (url === "/api/auth/refresh") return json(200, { authenticated: true });
        return json(404, {});
      })
    );
    let sawLockScreen = false;
    const observer = new MutationObserver(() => {
      if (document.body.textContent?.includes("Sign in with your invited account")) sawLockScreen = true;
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    try {
      render(<App />);
      await waitFor(() => expect(screen.getAllByText("RBC Chequing").length).toBeGreaterThan(0));
    } finally {
      observer.disconnect();
      vi.unstubAllGlobals();
    }
    expect(sawLockScreen).toBe(false);
    expect(calls.filter((u) => u.startsWith("/api/bootstrap"))).toHaveLength(2);
    expect(calls).toContain("/api/auth/refresh");
    expect(status).not.toHaveBeenCalled();
  });

  it("skips the status call when a hinted session loads directly", async () => {
    localStorage.setItem(HINT_KEY, JSON.stringify({ auth_mode: "cognito" }));
    vi.spyOn(api.auth, "getStatus").mockResolvedValue(signedIn);
    render(<App />);
    await waitFor(() => expect(screen.getAllByText("RBC Chequing").length).toBeGreaterThan(0));
    expect(api.getBootstrap).toHaveBeenCalledTimes(1);
    expect(api.auth.getStatus).not.toHaveBeenCalled();
  });

  it("calls status first when there is no hint", async () => {
    vi.spyOn(api.auth, "getStatus").mockResolvedValue(signedIn);
    render(<App />);
    await waitFor(() => expect(screen.getAllByText("RBC Chequing").length).toBeGreaterThan(0));
    expect(api.auth.getStatus).toHaveBeenCalledTimes(1);
  });

  it("reveals the trendline splash for a returning user during a cold start, then exits cleanly", async () => {
    localStorage.setItem(HINT_KEY, JSON.stringify({ auth_mode: "cognito" }));
    let answer: (v: BootstrapResponse) => void = () => {};
    vi.mocked(api.getBootstrap).mockReturnValue(new Promise((r) => (answer = r)));

    vi.useFakeTimers();
    try {
      render(<App />);
      expect(screen.getAllByText("Dashboard").length).toBeGreaterThan(0);
      expect(screen.queryByTestId("startup-splash")).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(450);
      });
      expect(screen.getByTestId("startup-splash")).toBeDefined();
      expect(screen.queryByText("Folio is waking up…")).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1550);
      });
      expect(screen.getAllByText("Folio is waking up…")).toHaveLength(1);

      await act(async () => {
        answer(bootstrap);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1300);
      });
      expect(screen.queryByTestId("startup-splash")).toBeNull();
    } finally {
      vi.useRealTimers();
    }

    await waitFor(() => expect(screen.getAllByText("RBC Chequing").length).toBeGreaterThan(0));
  });
});
