import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import React from "react";
import { ThemeProvider, useTheme } from "../context/ThemeContext";
import { getFormatPrefs, setFormatPrefs, DEFAULT_FORMAT_PREFS } from "../utils/format";
import { getHiddenAccounts, setHiddenAccounts } from "../utils/dashboardFilter";
import { getAvatarPref, setAvatarPref } from "../utils/avatarPref";
import { getAboutMe, setAboutMe, updateAboutMe } from "../utils/aboutMe";
import { getForecastPrefs, setForecastPrefs, updateForecastPrefs } from "../utils/forecastPrefs";
import { getNavOrder, setNavOrder } from "../utils/navPrefs";
import { clearPersonalPrefs } from "../utils/personalPrefs";
import { PREFERENCES_SAVE_DELAY_MS, usePreferencesSync } from "./usePreferencesSync";

const { get, put } = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("../services/api", () => ({ api: { preferences: { get, put } } }));

const wrapper = ({ children }: { children: React.ReactNode }) => <ThemeProvider>{children}</ThemeProvider>;

const renderSync = (enabled = true) =>
  renderHook(
    ({ on }) => {
      usePreferencesSync(on);
      return useTheme();
    },
    { wrapper, initialProps: { on: enabled } }
  );

/** Let the mocked GET resolve and React apply what it returns. */
const flush = () => act(async () => {});

describe("usePreferencesSync", () => {
  beforeEach(() => {
    localStorage.clear();
    setFormatPrefs(DEFAULT_FORMAT_PREFS);
    setHiddenAccounts([]);
    setAvatarPref(null);
    setAboutMe({});
    setForecastPrefs({});
    setNavOrder(null);
    get.mockReset();
    put.mockReset();
    put.mockResolvedValue({ preferences: {}, updated_at: "2026-11-24T00:00:00Z" });
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("applies the profile's settings after sign-in and caches them locally", async () => {
    get.mockResolvedValue({
      preferences: {
        theme: "nord",
        color_mode: "light",
        type_style: "terminal",
        sidebar_collapsed: true,
        number_format: {
          preset: "fr-CA",
          negative_style: "minus",
          group_separator: " ",
          decimal_separator: ",",
          symbol_position: "after",
          symbol_space: true,
        },
      },
      updated_at: "2026-11-24T00:00:00Z",
    });
    const { result } = renderSync();
    await flush();

    expect(result.current.theme).toBe("nord");
    expect(result.current.mode).toBe("light");
    expect(result.current.typeStyle).toBe("terminal");
    expect(result.current.sidebarCollapsed).toBe(true);
    expect(getFormatPrefs().preset).toBe("fr-CA");
    expect(localStorage.getItem("folio-theme")).toBe("nord");
    expect(localStorage.getItem("folio-sidebar-collapsed")).toBe("true");

    // Applying the profile is not a change of its own.
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS * 2));
    expect(put).not.toHaveBeenCalled();
  });

  it("applies the dashboard's hidden accounts from the profile", async () => {
    get.mockResolvedValue({
      preferences: { theme: "nord", dashboard_hidden_account_ids: ["b", "a"] },
      updated_at: "2026-11-24T00:00:00Z",
    });
    renderSync();
    await flush();
    expect(getHiddenAccounts()).toEqual(["a", "b"]);
    expect(JSON.parse(localStorage.getItem("folio.dashboard.hidden")!)).toEqual(["a", "b"]);
  });

  it("saves a change to the hidden accounts", async () => {
    get.mockResolvedValue({ preferences: { theme: "nord" }, updated_at: "2026-11-24T00:00:00Z" });
    renderSync();
    await flush();
    put.mockClear();
    act(() => setHiddenAccounts(["acc-1"]));
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS + 10));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].dashboard_hidden_account_ids).toEqual(["acc-1"]);
  });

  it("applies the avatar from the profile and saves a new choice", async () => {
    get.mockResolvedValue({
      preferences: { theme: "nord", avatar: { style: "glyph", glyph: "Leaf", tint: 2 } },
      updated_at: "2026-11-24T00:00:00Z",
    });
    renderSync();
    await flush();
    expect(getAvatarPref()).toEqual({ style: "glyph", glyph: "Leaf", tint: 2 });
    put.mockClear();
    act(() => setAvatarPref({ style: "candles", seed: "abc123" }));
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS + 10));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].avatar).toEqual({ style: "candles", seed: "abc123" });
  });

  it("uploads this device's settings when the profile has none", async () => {
    localStorage.setItem("folio-theme", "gruvbox");
    get.mockResolvedValue({ preferences: {}, updated_at: null });
    renderSync();
    await flush();

    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0]).toMatchObject({ theme: "gruvbox", color_mode: "system", type_style: "broadsheet" });
  });

  it("saves a burst of changes as one debounced request", async () => {
    get.mockResolvedValue({ preferences: { theme: "folio-emerald" }, updated_at: "2026-11-24T00:00:00Z" });
    const { result } = renderSync();
    await flush();
    put.mockClear();

    act(() => result.current.setTheme("dracula"));
    act(() => result.current.setTheme("nord"));
    act(() => result.current.setTypeStyle("friendly"));
    expect(put).not.toHaveBeenCalled();

    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0]).toMatchObject({ theme: "nord", type_style: "friendly" });
  });

  it("saves a change to number format", async () => {
    get.mockResolvedValue({ preferences: { theme: "folio-emerald" }, updated_at: "2026-11-24T00:00:00Z" });
    renderSync();
    await flush();
    put.mockClear();

    act(() =>
      setFormatPrefs({
        preset: "accounting",
        negativeStyle: "parentheses",
        groupSeparator: ",",
        decimalSeparator: ".",
        symbolPosition: "before",
        symbolSpace: false,
      })
    );
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS + 10));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].number_format).toEqual({
      preset: "accounting",
      negative_style: "parentheses",
      group_separator: ",",
      decimal_separator: ".",
      symbol_position: "before",
      symbol_space: false,
    });
  });

  it("keeps the local setting when a save fails, and retries on the next change", async () => {
    get.mockResolvedValue({ preferences: { theme: "folio-emerald" }, updated_at: "2026-11-24T00:00:00Z" });
    const { result } = renderSync();
    await flush();
    put.mockClear();
    put.mockRejectedValueOnce(new Error("offline"));

    act(() => result.current.setTheme("dracula"));
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS));
    expect(result.current.theme).toBe("dracula");
    expect(localStorage.getItem("folio-theme")).toBe("dracula");

    act(() => result.current.setMode("dark"));
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS));
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1][0]).toMatchObject({ theme: "dracula", color_mode: "dark" });
  });

  it("does not let a late profile response overwrite a newer local choice", async () => {
    let resolveGet!: (v: unknown) => void;
    get.mockReturnValue(new Promise((r) => (resolveGet = r)));
    const { result } = renderSync();

    act(() => result.current.setTheme("dracula"));
    await act(async () => resolveGet({ preferences: { theme: "nord" }, updated_at: "2026-11-24T00:00:00Z" }));

    expect(result.current.theme).toBe("dracula");
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0]).toMatchObject({ theme: "dracula" });
  });

  it("applies what the profile says about the person, without saving it back", async () => {
    get.mockResolvedValue({
      // Complete, and in the server's own field order.
      preferences: {
        theme: "nord",
        color_mode: "light",
        type_style: "friendly",
        number_format: {
          preset: "en-CA",
          negative_style: "minus",
          group_separator: ",",
          decimal_separator: ".",
          symbol_position: "before",
          symbol_space: false,
        },
        sidebar_collapsed: true,
        dashboard_hidden_account_ids: [],
        dashboard_accounts_view: "list",
        birth_year: 1971,
        postal_prefix: "K1A",
      },
      updated_at: "2026-11-24T00:00:00Z",
    });
    renderSync();
    await flush();
    expect(getAboutMe()).toEqual({ dashboard_accounts_view: "list", birth_year: 1971, postal_prefix: "K1A" });
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS * 2));
    expect(put).not.toHaveBeenCalled();
  });

  it("clears a field on the server by leaving it out of the save", async () => {
    get.mockResolvedValue({
      preferences: { theme: "nord", birth_year: 1971, postal_prefix: "K1A" },
      updated_at: "2026-11-24T00:00:00Z",
    });
    renderSync();
    await flush();
    put.mockClear();
    act(() => updateAboutMe({ birth_year: undefined }));
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS + 10));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0]).not.toHaveProperty("birth_year");
    expect(put.mock.calls[0][0].postal_prefix).toBe("K1A");
  });

  it("does not bring back a field the profile no longer has from this browser's copy", async () => {
    setAboutMe({ birth_year: 1971, postal_prefix: "K1A" });
    get.mockResolvedValue({ preferences: { theme: "nord" }, updated_at: "2026-11-24T00:00:00Z" });
    const { result } = renderSync();
    await flush();
    expect(getAboutMe()).toEqual({});
    expect(localStorage.getItem("folio.about-me")).toBe("{}");
    act(() => result.current.setTheme("dracula"));
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS * 2));
    expect(put).toHaveBeenCalled();
    put.mock.calls.forEach(([prefs]) => {
      expect(prefs).not.toHaveProperty("birth_year");
      expect(prefs).not.toHaveProperty("postal_prefix");
    });
  });

  it("applies the forecast choices from the profile without saving them back", async () => {
    get.mockResolvedValue({ preferences: {}, updated_at: null });
    const first = renderSync();
    await flush();
    // What this device would save is exactly what the profile then holds.
    const complete = put.mock.calls.at(-1)![0];
    first.unmount();
    put.mockClear();

    const forecast = { days: 90, pay_cycle: "MONTHLY", pay_amount: 2400, next_pay_date: "2026-12-04" };
    get.mockResolvedValue({ preferences: { ...complete, forecast }, updated_at: "2026-11-24T00:00:00Z" });
    renderSync();
    await flush();
    expect(getForecastPrefs()).toEqual(forecast);
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS * 2));
    expect(put).not.toHaveBeenCalled();
  });

  it("saves a forecast choice, and leaves a cleared amount out", async () => {
    get.mockResolvedValue({
      preferences: { theme: "nord", forecast: { days: 30, pay_amount: 2400 } },
      updated_at: "2026-11-24T00:00:00Z",
    });
    renderSync();
    await flush();
    put.mockClear();
    act(() => updateForecastPrefs({ pay_amount: undefined }));
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS + 10));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].forecast).toEqual({ days: 30 });
  });

  it("never gives the next person the last one's forecast choices", async () => {
    setForecastPrefs({ pay_amount: 2400 });
    clearPersonalPrefs();
    get.mockResolvedValue({ preferences: {}, updated_at: null });
    renderSync();
    await flush();
    expect(getForecastPrefs()).toEqual({});
    expect(put.mock.calls[0][0]).not.toHaveProperty("forecast");
  });

  it("drops a forecast copy the profile no longer has, and ignores invalid values", async () => {
    setForecastPrefs({ pay_amount: 2400 });
    get.mockResolvedValue({ preferences: { theme: "nord" }, updated_at: "2026-11-24T00:00:00Z" });
    const first = renderSync();
    await flush();
    expect(getForecastPrefs()).toEqual({});
    first.unmount();

    get.mockResolvedValue({
      preferences: { theme: "nord", forecast: { days: 45, pay_amount: "lots", pay_cycle: "NONE" } },
      updated_at: "2026-11-24T00:00:00Z",
    });
    renderSync();
    await flush();
    expect(getForecastPrefs()).toEqual({ pay_cycle: "NONE" });
  });

  it("applies, saves, clears, and resets nav_order with the profile", async () => {
    const customOrder = [
      "ledger",
      "dashboard",
      "reports",
      "budgeting",
      "investments",
      "accounts",
      "goals",
      "loans",
      "ingestion",
      "rules",
    ];
    get.mockResolvedValue({ preferences: {}, updated_at: null });
    const first = renderSync();
    await flush();
    const complete = put.mock.calls.at(-1)![0];
    first.unmount();
    put.mockClear();

    get.mockResolvedValue({
      preferences: { ...complete, nav_order: customOrder },
      updated_at: "2026-11-24T00:00:00Z",
    });
    const second = renderSync();
    await flush();
    expect(getNavOrder()).toEqual(customOrder);
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS * 2));
    expect(put).not.toHaveBeenCalled();

    act(() => setNavOrder(["reports", "ledger"]));
    await act(async () => vi.advanceTimersByTime(PREFERENCES_SAVE_DELAY_MS + 10));
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].nav_order.slice(0, 2)).toEqual(["reports", "ledger"]);
    second.unmount();
    put.mockClear();

    // Omitted in profile means reset to default on another device.
    get.mockResolvedValue({ preferences: { theme: "nord" }, updated_at: "2026-11-24T00:00:00Z" });
    renderSync();
    await flush();
    expect(getNavOrder()).toBeNull();

    // Sign-out clears nav order from this browser.
    setNavOrder(["reports", "ledger"]);
    clearPersonalPrefs();
    expect(getNavOrder()).toBeNull();
  });

  it("does nothing while signed out", async () => {
    renderSync(false);
    await flush();
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});

describe("usePreferencesSync with the profile from bootstrap", () => {
  beforeEach(() => {
    localStorage.clear();
    get.mockReset();
    put.mockReset();
    put.mockResolvedValue({ preferences: {}, updated_at: "2026-11-24T00:00:00Z" });
  });

  it("applies the given profile without fetching it again", async () => {
    const { result } = renderHook(
      () => {
        usePreferencesSync(true, { preferences: { theme: "campbell" }, updated_at: "2026-11-24T00:00:00Z" });
        return useTheme();
      },
      { wrapper }
    );
    await flush();
    expect(result.current.theme).toBe("campbell");
    expect(get).not.toHaveBeenCalled();
  });
});
