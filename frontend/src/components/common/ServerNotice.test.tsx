import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { NotificationRegion } from "./NotificationRegion";
import { SLOW_MESSAGE, ServerNotice } from "./ServerNotice";
import { WAKING_MESSAGE } from "./StartupSplash";
import { api } from "../../services/api";
import { QUIET_SPELL_MS, SLOW_REQUEST_MS } from "../../services/serverActivity";
import { useWakeOnReturn } from "../../hooks/useWakeOnReturn";

const ok = () => new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

const Shell = () => {
  useWakeOnReturn();
  return (
    <NotificationRegion>
      <ServerNotice />
    </NotificationRegion>
  );
};

describe("a slow or sleeping server", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  /** Leaves the next request waiting; call the result to answer it. */
  const holdNext = () => {
    let answer!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));
    return (r: Response = ok()) => act(async () => answer(r));
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    fetchMock = vi.fn(async () => ok());
    vi.stubGlobal("fetch", fetchMock);
    // The server has just answered.
    await api.getAccounts();
    fetchMock.mockClear();
    render(<Shell />);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("says nothing about a quick request", async () => {
    const answer = holdNext();
    void api.getAccounts();
    await advance(SLOW_REQUEST_MS - 1);
    await answer();
    await advance(SLOW_REQUEST_MS);
    expect(screen.queryByText(SLOW_MESSAGE)).toBeNull();
  });

  it("only calls a request slow when the server answered recently, until it ends", async () => {
    const answer = holdNext();
    void api.getAccounts();
    await advance(SLOW_REQUEST_MS);
    expect(screen.getByRole("status").textContent).toBe(SLOW_MESSAGE);
    await answer();
    expect(screen.queryByText(SLOW_MESSAGE)).toBeNull();
  });

  it("says it is waking up after a quiet spell", async () => {
    await advance(QUIET_SPELL_MS);
    const answer = holdNext();
    void api.getAccounts();
    await advance(SLOW_REQUEST_MS);
    expect(screen.getByText(WAKING_MESSAGE)).toBeDefined();
    await answer();
    expect(screen.queryByText(WAKING_MESSAGE)).toBeNull();
  });

  it("clears the notice when the request fails", async () => {
    let fail!: (e: Error) => void;
    fetchMock.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const failed = api.getAccounts().catch(() => "failed");
    await advance(SLOW_REQUEST_MS);
    expect(screen.getByText(SLOW_MESSAGE)).toBeDefined();
    await act(async () => fail(new TypeError("Failed to fetch")));
    expect(await failed).toBe("failed");
    expect(screen.queryByText(SLOW_MESSAGE)).toBeNull();
  });

  it("wakes the server once on coming back after a quiet spell", async () => {
    await advance(QUIET_SPELL_MS);
    const answer = holdNext();
    // A tab switch fires both events.
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/\/health$/);
    await answer();
    window.dispatchEvent(new Event("focus"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("sends nothing after a short absence, or while hidden or offline", async () => {
    await advance(QUIET_SPELL_MS - 1);
    window.dispatchEvent(new Event("focus"));
    await advance(1);
    const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visible.mockRestore();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    window.dispatchEvent(new Event("focus"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("doesn't count a gateway error as the server being awake", async () => {
    await advance(QUIET_SPELL_MS);
    fetchMock.mockImplementation(async () => new Response("", { status: 503 }));
    window.dispatchEvent(new Event("focus"));
    await advance(20_000);
    const tries = fetchMock.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    expect(fetchMock.mock.calls.length).toBe(tries + 1);
    await advance(20_000);
  });
});
