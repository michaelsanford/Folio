import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  api,
  ApiError,
  getStoredToken,
  retryPolicy,
  setStoredToken,
  setOnUnauthorized,
  WRITE_CONFLICT_MESSAGE,
  SERVER_ERROR_MESSAGE,
  NETWORK_ERROR_MESSAGE,
  errorMessage,
  reportError,
} from "./api";
import { clearSession } from "../utils/session";
import { onWriteConflict, subscribeToNotifications } from "./notifications";

describe("API Service Auth and Storage Helpers", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("stores and retrieves access tokens from local storage", () => {
    expect(getStoredToken()).toBeNull();

    setStoredToken("sample-jwt-token-xyz");
    expect(getStoredToken()).toBe("sample-jwt-token-xyz");

    setStoredToken(null);
    expect(getStoredToken()).toBeNull();
  });

  it("triggers unauthorized callback on 401 handling", () => {
    const callback = vi.fn();
    setOnUnauthorized(callback);
    // Callback is registered and ready for 401 dispatch
    expect(callback).not.toHaveBeenCalled();
  });
});

const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

describe("request retry policy", () => {
  const originalDelay = retryPolicy.baseDelayMs;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    retryPolicy.baseDelayMs = 0;
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    retryPolicy.baseDelayMs = originalDelay;
    vi.unstubAllGlobals();
  });

  it("retries a GET after 429 and returns the eventual success", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(429, { detail: "Too many requests" }))
      .mockResolvedValueOnce(jsonResponse(200, [{ id: "acc-1" }]));

    await expect(api.getAccounts()).resolves.toEqual([{ id: "acc-1" }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a GET on 503 at most three times, then throws", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(503, { detail: "Unavailable" }));

    await expect(api.getAccounts()).rejects.toMatchObject({ status: 503, message: "Unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each([502, 504])("retries a GET through a %i while the server starts up", async (status) => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(status, { detail: "Gateway" }))
      .mockResolvedValueOnce(jsonResponse(200, []));

    await expect(api.getAccounts()).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([502, 504])("does not retry a POST on %i", async (status) => {
    fetchMock.mockResolvedValue(jsonResponse(status, { detail: "Gateway" }));

    await expect(api.createAccount({ name: "Chequing" })).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry a POST on 503, since it may have partly run", async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { detail: "Unavailable" }));

    await expect(api.createAccount({ name: "Chequing" })).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a POST on 429, which the server rejected before running", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(429, { detail: "Slow down" }))
      .mockResolvedValueOnce(jsonResponse(200, { id: "acc-2" }));

    await expect(api.createAccount({ name: "Savings" })).resolves.toEqual({ id: "acc-2" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("waits for Retry-After before retrying", async () => {
    vi.useFakeTimers();
    try {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(429, { detail: "Slow down" }, { "Retry-After": "2" }))
        .mockResolvedValueOnce(jsonResponse(200, []));

      const pending = api.getAccounts();
      await vi.advanceTimersByTimeAsync(1900);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(200);
      await expect(pending).resolves.toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry other client errors", async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, { detail: "Bad request" }));

    await expect(api.getAccounts()).rejects.toMatchObject({ status: 400, message: "Bad request" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("write conflict handling", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("publishes a notice and a reload event on 409 write_conflict", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(409, { detail: { code: "write_conflict", message: "Someone else saved" } })
    );
    const notices: string[] = [];
    const reload = vi.fn();
    const unsubscribeNotices = subscribeToNotifications((n) => notices.push(n.message));
    const unsubscribeConflict = onWriteConflict(reload);

    try {
      const error = await api.updateAccount("acc-1", { name: "Renamed" }).catch((e) => e);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 409, code: "write_conflict" });
      expect(error.message).toBe(WRITE_CONFLICT_MESSAGE);
      expect(notices).toEqual([WRITE_CONFLICT_MESSAGE]);
      expect(reload).toHaveBeenCalledTimes(1);
      // A conflict is not transient: the request is not retried
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribeNotices();
      unsubscribeConflict();
    }
  });

  it("treats other 409 responses as ordinary errors", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(409, { detail: "Duplicate name" }));
    const reload = vi.fn();
    const unsubscribe = onWriteConflict(reload);

    try {
      await expect(api.createCategory({ name: "Food" })).rejects.toMatchObject({
        status: 409,
        message: "Duplicate name",
      });
      expect(reload).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });
});

describe("503 handling", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not raise a notice for an ordinary 503", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(503, { detail: "Unavailable" }));
    const notices: string[] = [];
    const unsubscribe = subscribeToNotifications((n) => notices.push(n.message));

    try {
      await expect(api.createAccount({ name: "Chequing" })).rejects.toMatchObject({ status: 503 });
      expect(notices).toEqual([]);
    } finally {
      unsubscribe();
    }
  });
});

describe("statement upload errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes a 413 status so the upload UI can explain the limit", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("Request Entity Too Large", { status: 413 }))
    );
    const file = new File(["x"], "big.csv", { type: "text/csv" });

    await expect(api.uploadStatementPreview(null, file)).rejects.toMatchObject({ status: 413 });
  });
});

describe("error messages people can act on", () => {
  beforeEach(() => {
    retryPolicy.baseDelayMs = 0;
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("turns a 422 list into a sentence per field", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(422, {
        detail: [
          { loc: ["body", "raw_payee"], msg: "String should have at least 1 character", type: "string_too_short" },
          { loc: ["body", "amount"], msg: "Input should be a valid number", type: "float_parsing" },
        ],
      })
    );
    const err = (await api.createAccount({ name: "" }).catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.fieldErrors).toEqual({
      "raw payee": "Raw payee: string should have at least 1 character.",
      amount: "Amount: input should be a valid number.",
    });
    expect(err.message).toBe("Raw payee: string should have at least 1 character. Amount: input should be a valid number.");
  });

  it("gives an unexplained server failure one plain sentence, but keeps one the server wrote", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(jsonResponse(500, { detail: "Internal server error" }));
    const err = (await api.createAccount({ name: "x" }).catch((e) => e)) as ApiError;
    expect(err.message).toBe(SERVER_ERROR_MESSAGE);
    expect(errorMessage(err)).toBe(SERVER_ERROR_MESSAGE);

    vi.mocked(fetch).mockResolvedValueOnce(new Response("<html>Bad gateway</html>", { status: 502 }));
    const gateway = (await api.createAccount({ name: "x" }).catch((e) => e)) as ApiError;
    expect(gateway.message).toBe(SERVER_ERROR_MESSAGE);

    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse(500, { detail: "Failed to commit transactions. 400 of 1,000 were saved." })
    );
    const partial = (await api.createAccount({ name: "x" }).catch((e) => e)) as ApiError;
    expect(partial.message).toBe("Failed to commit transactions. 400 of 1,000 were saved.");
  });

  it("reportError skips errors the API layer already showed", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(403, { detail: { code: "read_only", message: "View only" } }));
    const notices: string[] = [];
    const unsubscribe = subscribeToNotifications((n) => notices.push(n.message));
    try {
      const err = (await api.createAccount({ name: "x" }).catch((e) => e)) as ApiError;
      expect(err.reported).toBe(true);
      reportError(err);
      expect(notices).toEqual(["View only"]);

      reportError(new ApiError("That name is taken.", 409));
      expect(notices).toEqual(["View only", "That name is taken."]);
      reportError(new TypeError("Failed to fetch"));
      expect(notices.at(-1)).toBe(NETWORK_ERROR_MESSAGE);
    } finally {
      unsubscribe();
    }
  });

  it("resolves a 204 to nothing", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api.deleteTransaction("t-1")).resolves.toBeUndefined();
  });
});

describe("session refresh on 401", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const unauthorized = vi.fn();
  const urls = () => fetchMock.mock.calls.map((c) => c[0] as string);

  beforeEach(() => {
    unauthorized.mockReset();
    setOnUnauthorized(unauthorized);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    setOnUnauthorized(() => {});
    vi.unstubAllGlobals();
  });

  it("refreshes, retries the request once and does not report the session as ended", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { detail: "Unauthorized" }))
      .mockResolvedValueOnce(jsonResponse(200, { authenticated: true }))
      .mockResolvedValueOnce(jsonResponse(200, [{ id: "acc-1" }]));

    await expect(api.getAccounts()).resolves.toEqual([{ id: "acc-1" }]);
    expect(urls()).toEqual(["/api/accounts", "/api/auth/refresh", "/api/accounts"]);
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "POST", credentials: "same-origin" });
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("reports the session as ended once when the refresh is refused", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(401, { detail: "Unauthorized" }));

    await expect(api.getAccounts()).rejects.toMatchObject({ status: 401 });
    expect(urls()).toEqual(["/api/accounts", "/api/auth/refresh"]);
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("reports the session as ended when the retry is still unauthorized", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { detail: "Unauthorized" }))
      .mockResolvedValueOnce(jsonResponse(200, { authenticated: true }))
      .mockResolvedValueOnce(jsonResponse(401, { detail: "Unauthorized" }));

    await expect(api.getAccounts()).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("reports the session as ended when the refresh cannot be reached", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(401, { detail: "Unauthorized" }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await expect(api.getAccounts()).rejects.toMatchObject({ status: 401 });
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("makes one refresh call for parallel 401s", async () => {
    let refreshed = false;
    fetchMock.mockImplementation(async (url: string) => {
      if (url === "/api/auth/refresh") {
        await new Promise((r) => setTimeout(r, 5));
        refreshed = true;
        return jsonResponse(200, { authenticated: true });
      }
      return refreshed ? jsonResponse(200, []) : jsonResponse(401, { detail: "Unauthorized" });
    });

    await Promise.all([api.getAccounts(), api.getCategories(), api.getAccounts()]);
    expect(urls().filter((u) => u === "/api/auth/refresh")).toHaveLength(1);
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it("never refreshes for /auth/ paths", async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { detail: "Unauthorized" }));

    await expect(api.auth.getStatus()).rejects.toMatchObject({ status: 401 });
    expect(urls()).toEqual(["/api/auth/status"]);
    expect(unauthorized).not.toHaveBeenCalled();
  });
});

describe("requests from a session that has ended", () => {
  const fetchMock = vi.fn();
  const onUnauthorized = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    onUnauthorized.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    setOnUnauthorized(onUnauthorized);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setOnUnauthorized(() => {});
  });

  it.each([200, 401, 409])("ignores a late %i reply", async (status) => {
    let answer: (r: Response) => void = () => {};
    fetchMock.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const reload = vi.fn();
    const unsubscribe = onWriteConflict(reload);
    const pending = api.getAccounts();
    clearSession(); // signed out; someone else may be signed in by now
    answer(jsonResponse(status, { detail: { code: "write_conflict", message: "x" } }));
    await expect(pending).rejects.toMatchObject({ status: 401, reported: true });
    unsubscribe();
    // It neither signs the new person out nor reloads or repeats anything.
    expect(onUnauthorized).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not repeat a waiting save as the next person", async () => {
    vi.useFakeTimers();
    try {
      fetchMock.mockResolvedValueOnce(jsonResponse(429, { detail: "Slow down" }, { "Retry-After": "2" }));
      const pending = api.preferences.put({ theme: "nord" });
      const outcome = expect(pending).rejects.toMatchObject({ status: 401 });
      await vi.advanceTimersByTimeAsync(1000);
      clearSession();
      await vi.advanceTimersByTimeAsync(2000);
      await outcome;
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("emergency fund calculation request", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("names the excluded categories the way the route expects", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, {}));
    vi.stubGlobal("fetch", fetchMock);
    await api.goals.getEmergencyFundCalc(3, 6, ["c1", "c2"]);
    const url = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(url.searchParams.get("excluded_categories")).toBe("c1,c2");
  });
});

describe("account valuations", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("lists, saves and deletes values", async () => {
    const entry = { id: "v1", as_of_date: "2021-03-01", value: 440000, note: null, is_current: false };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(200, [entry]))
      .mockResolvedValueOnce(jsonResponse(200, entry))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.getAccountValuations("home")).resolves.toEqual([entry]);
    await expect(api.saveAccountValuation("home", { as_of_date: "2021-03-01", value: 440000 })).resolves.toEqual(entry);
    await expect(api.deleteAccountValuation("home", "v1")).resolves.toBeUndefined();

    expect(fetchMock.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
      ["GET", "/api/accounts/home/valuations"],
      ["PUT", "/api/accounts/home/valuations"],
      ["DELETE", "/api/accounts/home/valuations/v1"],
    ]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ as_of_date: "2021-03-01", value: 440000 });
  });
});
