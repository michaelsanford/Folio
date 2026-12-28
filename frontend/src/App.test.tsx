import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { App, startupPolicy } from "./App";
import { api, ApiError } from "./services/api";
import { emitWriteConflict, notify } from "./services/notifications";
import { getAvatarPref, setAvatarPref } from "./utils/avatarPref";
import { getHiddenAccounts, setHiddenAccounts } from "./utils/dashboardFilter";
import { getSession } from "./utils/session";
import { setTableColumns } from "./utils/tableColumnsPref";
import type { BootstrapResponse } from "./types";

vi.mock("./components/common/LazyChart", () => ({
  LazyChart: () => <div data-testid="mock-chart" />,
}));
// These tests tell whose data is on screen by its account names, which the
// dashboard's default picture shows only once a group is opened.
vi.mock("./components/dashboard/AccountsSection", () => ({
  AccountsSection: ({ accounts }: { accounts: { id: string; name: string }[] }) => (
    <ul>{accounts.map((a) => <li key={a.id}>{a.name}</li>)}</ul>
  ),
}));
vi.mock("./components/dashboard/StandingSection", () => ({ StandingSection: () => null }));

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
    window.history.replaceState(null, "", "/");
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

  it("puts each view in the address, so Back returns to the one before", async () => {
    render(<App />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Goals" }))[0]);
    expect(await screen.findByRole("heading", { level: 1, name: "Goals" })).toBeDefined();
    expect(window.location.search).toBe("?view=goals");

    act(() => {
      window.history.replaceState(null, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeDefined();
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
    window.history.replaceState(null, "", "/");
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

describe("App when one person follows another on the same tab", () => {
  const person = (key: string, name: string, account: string): BootstrapResponse => ({
    ...bootstrap,
    accounts: [{ ...bootstrap.accounts[0], id: `acc-${key}`, name: account }],
    me: {
      user_key: key,
      email: `${key}@example.com`,
      display_name: name,
      role: "OWNER",
      can_edit: true,
      member_id: null,
      needs_welcome: false,
      can_manage_people: false,
      shared_household: true,
    } as BootstrapResponse["me"],
    preferences: { preferences: {}, updated_at: null },
  });
  const alex = person("alex", "Alex", "Alex Chequing");
  const blair = person("blair", "Blair", "Blair Savings");

  const json = (code: number, body: unknown) =>
    new Response(JSON.stringify(body), { status: code, headers: { "Content-Type": "application/json" } });

  /** A small server: who the cookie belongs to, and answers that can be held back. */
  let signedInAs: BootstrapResponse | null;
  let bootstrapGate: Promise<void> | null;
  let logoutFailure: (() => Response) | null;
  let saved: { by: string; body: Record<string, unknown> }[];

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    sessionStorage.clear();
    setHiddenAccounts([]);
    setAvatarPref(null);
    setTableColumns({});
    signedInAs = alex;
    bootstrapGate = null;
    logoutFailure = null;
    saved = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const as = signedInAs;
        const status = { authenticated: !!as, auth_required: true, auth_mode: "master_password", cognito_enabled: false };
        if (url === "/api/auth/status") return json(200, status);
        if (url === "/api/auth/login") {
          signedInAs = blair;
          return json(200, { access_token: "blair-token" });
        }
        if (url === "/api/auth/logout") {
          if (logoutFailure) return logoutFailure();
          signedInAs = null;
          return new Response(null, { status: 204 });
        }
        if (url === "/api/auth/refresh") return json(as ? 200 : 401, {});
        if (url.startsWith("/api/bootstrap")) {
          if (bootstrapGate) await bootstrapGate;
          return as ? json(200, as) : json(401, { detail: "Unauthorized" });
        }
        if (!as) return json(401, { detail: "Unauthorized" });
        if (url === "/api/me/preferences" && init?.method === "PUT") {
          saved.push({ by: as.me!.user_key, body: JSON.parse(String(init.body)) });
          return json(200, { preferences: {}, updated_at: "2026-11-24T00:00:00Z" });
        }
        if (url.startsWith("/api/accounts")) return json(200, as.accounts);
        return json(200, as.analytics);
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    setHiddenAccounts([]);
    setAvatarPref(null);
    setTableColumns({});
  });

  const waitForText = (text: string) =>
    waitFor(() => expect(screen.getAllByText(text).length).toBeGreaterThan(0), { timeout: 5000 });

  /** Alex signs in and makes some choices of their own. */
  const alexAtWork = async () => {
    render(<App />);
    await waitForText("Alex Chequing");
    act(() => {
      setHiddenAccounts(["acc-alex"]);
      setAvatarPref({ style: "glyph", glyph: "Leaf", tint: 2 });
      setTableColumns({ ledger: ["notes"] });
    });
  };

  const expire = async () => {
    signedInAs = null;
    await act(async () => {
      await api.getAccounts().catch(() => {});
    });
    await screen.findByLabelText("Master passphrase");
  };

  const blairSignsIn = async () => {
    fireEvent.change(screen.getByLabelText("Master passphrase"), { target: { value: "a long passphrase" } });
    await act(async () => {
      fireEvent.submit(screen.getByLabelText("Master passphrase").closest("form")!);
    });
  };

  const leave = {
    "the session expires": expire,
    "they sign out": async () => {
      await act(async () => {
        fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]);
      });
      await screen.findByLabelText("Master passphrase");
    },
  };

  it.each(Object.entries(leave))("shows nothing of the first person's after %s", async (_how, go) => {
    await alexAtWork();
    localStorage.setItem("folio:last-email", "alex@example.com");
    localStorage.setItem("folio-theme", "nord");
    await go();

    expect(getSession().me).toBeNull();
    expect(getHiddenAccounts()).toEqual([]);
    expect(getAvatarPref()).toBeNull();
    // Choices that belong to the device stay.
    expect(localStorage.getItem("folio:last-email")).toBe("alex@example.com");
    expect(localStorage.getItem("folio-theme")).toBe("nord");

    let open = () => {};
    bootstrapGate = new Promise((r) => (open = r));
    await blairSignsIn();
    // Until Blair's data arrives: no accounts of Alex's, and no claim that the vault is empty.
    expect(screen.queryByText("Alex Chequing")).toBeNull();
    expect(screen.queryByText("Welcome to Folio")).toBeNull();
    expect(screen.queryByLabelText("Master passphrase")).toBeNull();

    await act(async () => open());
    await waitForText("Blair Savings");
    expect(screen.queryByText("Alex Chequing")).toBeNull();
  });

  it.each([
    ["the server says why", () => json(502, { detail: "Couldn't reach the sign-in service." }), /Couldn't reach the sign-in service/],
    [
      "the network is down",
      () => {
        throw new TypeError("Failed to fetch");
      },
      /./,
    ],
  ])("stays signed in and offers another try when signing out fails: %s", async (_why, failure, message) => {
    localStorage.setItem("folio_token", "alex-token");
    await alexAtWork();
    logoutFailure = failure as () => Response;
    fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]);

    const dialog = await screen.findByRole("dialog", { name: "You're still signed in" });
    expect(within(dialog).getByRole("alert").textContent).toMatch(message);
    expect(screen.queryByLabelText("Master passphrase")).toBeNull();
    expect(getSession().me?.user_key).toBe("alex");
    expect(getHiddenAccounts()).toEqual(["acc-alex"]);

    logoutFailure = null;
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await screen.findByLabelText("Master passphrase");
    expect(getSession().me).toBeNull();

    // The next person doesn't meet the last one's failed attempt.
    await blairSignsIn();
    await waitForText("Blair Savings");
    expect(screen.queryByRole("dialog", { name: "You're still signed in" })).toBeNull();
  });

  it.each(["ingestion", "rules"])("opens the dashboard for a view-only person whose link asks for %s", async (view) => {
    signedInAs = { ...alex, me: { ...alex.me!, role: "VIEWER", can_edit: false } };
    window.history.replaceState(null, "", `/?view=${view}`);
    render(<App />);
    await waitForText("Alex Chequing");
    expect(await screen.findByRole("heading", { level: 1, name: "Dashboard" })).toBeDefined();
    expect(screen.queryByRole("heading", { level: 1, name: /Import statements|Rules/ })).toBeNull();
  });

  it("does not fill the next person's empty profile with the first person's choices", async () => {
    await alexAtWork();
    await expire();
    await blairSignsIn();
    await waitForText("Blair Savings");
    await waitFor(() => expect(saved.some((s) => s.by === "blair")).toBe(true));
    for (const { body } of saved.filter((s) => s.by === "blair")) {
      expect(body.dashboard_hidden_account_ids).toEqual([]);
      expect(body.avatar).toBeUndefined();
      expect(body.table_columns).toBeUndefined();
    }
  });

  it("drops a reply that belongs to the session that ended", async () => {
    await alexAtWork();
    // A reload of Alex's data is under way when the session expires.
    let answerAlex = () => {};
    bootstrapGate = new Promise((r) => (answerAlex = r));
    act(() => emitWriteConflict());
    await expire();

    let answerBlair = () => {};
    bootstrapGate = new Promise((r) => (answerBlair = r));
    await blairSignsIn();
    await act(async () => answerAlex());
    expect(screen.queryByText("Alex Chequing")).toBeNull();
    expect(screen.queryByText("Welcome to Folio")).toBeNull();
    expect(getSession().me).toBeNull();

    await act(async () => answerBlair());
    await waitForText("Blair Savings");
    expect(getSession().me?.user_key).toBe("blair");
  });

  it("clears personal choices left in a browser whose session is already over", async () => {
    setAvatarPref({ style: "candles", seed: "abc123" });
    signedInAs = null;
    render(<App />);
    await screen.findByLabelText("Master passphrase");
    await waitFor(() => expect(getAvatarPref()).toBeNull());
  });
});

describe("Demo data", () => {
  const empty: BootstrapResponse = { ...bootstrap, accounts: [] };
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.spyOn(api.auth, "getStatus").mockResolvedValue({
      authenticated: true,
      auth_required: true,
      auth_mode: "cognito",
      cognito_enabled: true,
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("is offered only when the server says it is available", async () => {
    vi.spyOn(api, "getBootstrap").mockResolvedValue(empty);
    render(<App />);
    expect(await screen.findByText("Welcome to Folio")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Load demo data/ })).toBeNull();
  });

  it("never asks to wipe what is there, and shows a failure", async () => {
    vi.spyOn(api, "getBootstrap").mockResolvedValue({ ...empty, demo_data_available: true });
    const seed = vi.spyOn(api, "seedDemoData").mockRejectedValue(new ApiError("Only a household owner can do this.", 403));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Load demo data/ }));
    expect(await screen.findByText("Only a household owner can do this.")).toBeDefined();
    expect(seed).toHaveBeenCalledWith(false);
  });
});
