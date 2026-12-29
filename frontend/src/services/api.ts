import type {
  Account,
  AccountValuation,
  AccountValuationInput,
  Category,
  CategoryMergePreview,
  CategoryUsage,
  Transaction,
  Tag,
  BackupReceipt,
  Receipt,
  ReceiptSuggestion,
  TransactionCreateInput,
  TransactionListResponse,
  CategorizationRule,
  Budget,
  IngestionPreviewResponse,
  IngestionAccountResolution,
  IngestionCommitResponse,
  HoldingsCashLine,
  HoldingsCommitPosition,
  HoldingsCommitResponse,
  HoldingsComparison,
  QuoteSession,
  QuoteSource,
  AmortizationScheduleResponse,
  LoanPrepayment,
  LoanPrepaymentInput,
  LoanRenewalDraft,
  LoanSplitSuggestion,
  LoanTerm,
  LoanTermInput,
  LoanCompounding,
  PaymentFrequency,
  DashboardAnalyticsResponse,
  HoldingValuation,
  InvestmentActivity,
  InvestmentActivityChanges,
  PerformanceResponse,
  ReturnHistoryResponse,
  QuoteRefreshResponse,
  SymbolLookupResponse,
  PriceQuote,
  AuthStatusResponse,
  CognitoConfigResponse,
  CognitoChallengeType,
  CognitoAuthResponse,
  CognitoPasskeyBeginResponse,
  PasskeyListResponse,
  PasskeyRegisterBeginResponse,
  AgeGroup,
  ComparisonRegion,
  ComparisonResponse,
  FamilyType,
  HouseholdMember,
  Goal,
  EmergencyFundCalcResponse,
  CraSummaryResponse,
  MyContributionRoom,
  RoomPlan,
  RoomPlanName,
  CashFlowForecastResponse,
  ReportParams,
  ReconcileInput,
  ReconcileSheet,
  ReconcileSummary,
  AttentionResponse,
  ForecastPreferences,
  ReportResponse,
  Bill,
  BillDecision,
  BillInput,
  BillsResponse,
  ClassificationResult,
  ClassificationStatus,
  AutoClassifyResult,
  BootstrapResponse,
  Me,
  Person,
  PersonAdd,
  PersonAddResponse,
  PersonRole,
  Relationship,
  PeopleListResponse,
  PeriodsResponse,
  YearClosure,
  PreferencesResponse,
  UiPreferences,
  OAuthAuthorizeContext,
  OAuthAuthorizeDecisionPayload,
  McpAccessResponse,
  McpTokenCreateResponse,
} from "../types";
import { emitWriteConflict, notify } from "./notifications";
import { recordServerAnswer, trackRequest } from "./serverActivity";
import { sessionEpoch } from "../utils/session";

/** What a loan's payment would be, as the schedule computes it. */
export interface LoanPaymentEstimateQuery {
  principal: number;
  interest_rate: number;
  compounding: LoanCompounding;
  payment_frequency: PaymentFrequency;
  /** Leave out for the first period's interest alone. */
  amortization_months?: number | null;
}

export interface LoanPaymentEstimate {
  /** Principal + interest per payment; null without an amortization. */
  payment: number | null;
  first_period_interest: number;
  payments_per_year: number;
}

const API_BASE = "/api";

let onUnauthorizedCallback: (() => void) | null = null;
let inMemoryToken: string | null = null;

export function setOnUnauthorized(callback: () => void) {
  onUnauthorizedCallback = callback;
}

export function getStoredToken(): string | null {
  return inMemoryToken;
}

export function setStoredToken(token: string | null) {
  inMemoryToken = token;
}

/** An HTTP error from the API, with the status and (when the server sent one) a machine-readable code. */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  /** For a 422: a sentence per field the server rejected, keyed by field name. */
  readonly fieldErrors: Record<string, string>;
  /** True when the API layer already showed this error to the person (a write
   * conflict, a read-only refusal): views shouldn't show it again. */
  reported = false;
  /** The server's whole ``detail`` object, for errors that carry more than a message. */
  detail?: Record<string, unknown>;

  constructor(message: string, status: number, code?: string, fieldErrors: Record<string, string> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

/** Shown for any server failure (5xx): its details mean nothing to the person. */
export const SERVER_ERROR_MESSAGE = "Something went wrong on our side. Try again in a moment.";

/** Shown when the request never reached the server. */
export const NETWORK_ERROR_MESSAGE = "Couldn't reach Folio. Check your connection and try again.";

/** A sentence for any error a request can throw, for an inline message or a notice. */
export function errorMessage(err: unknown, fallback = SERVER_ERROR_MESSAGE): string {
  if (err instanceof ApiError) return err.message || fallback;
  if (err instanceof DOMException && err.name === "AbortError") return "";
  if (err instanceof TypeError) return NETWORK_ERROR_MESSAGE; // fetch's network failure
  return fallback;
}

/**
 * Show an error from a request as a notice, unless the API layer already did.
 * Views use this (or an inline ``role="alert"`` message with ``errorMessage``)
 * instead of ``alert()``.
 */
export function reportError(err: unknown, fallback?: string): void {
  if (err instanceof ApiError && err.reported) return;
  const message = errorMessage(err, fallback);
  if (message) notify(message, "error");
}

/** "account_id" or ["body", "splits", 0, "amount"] as words: "splits amount". */
function fieldName(loc: unknown): string {
  const parts = Array.isArray(loc) ? loc : [loc];
  return parts
    .filter((p) => typeof p === "string" && p !== "body" && p !== "query" && p !== "path")
    .map((p) => String(p).replace(/_/g, " "))
    .join(" ");
}

/** FastAPI's 422 list (``[{loc, msg, type}]``) as one sentence per field. */
function validationErrors(detail: unknown[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const item of detail) {
    if (!item || typeof item !== "object") continue;
    const { loc, msg } = item as { loc?: unknown; msg?: unknown };
    const field = fieldName(loc) || "request";
    if (out[field]) continue;
    const text = typeof msg === "string" ? msg.replace(/^Value error, /, "") : "is not valid";
    out[field] = `${field.charAt(0).toUpperCase()}${field.slice(1)}: ${text.charAt(0).toLowerCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
  }
  return out;
}

export const WRITE_CONFLICT_MESSAGE =
  "Someone else saved at the same moment, so your change wasn't saved. The latest data has been loaded — please try again.";

/**
 * Retry policy for transient responses. 429 means the request was rejected
 * before it ran, so any method may be retried. 502, 503 and 504 (a server
 * starting up, or busy) may arrive after a mutating request partly ran, so
 * only idempotent methods retry on them.
 * Exported so tests can shrink the delays.
 */
export const retryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 400,
  maxDelayMs: 8000,
};

const IDEMPOTENT_METHODS = new Set(["GET", "HEAD"]);
const TRANSIENT_STATUSES = new Set([502, 503, 504]);

function isRetryable(status: number, method: string): boolean {
  if (status === 429) return true;
  if (TRANSIENT_STATUSES.has(status)) return IDEMPOTENT_METHODS.has(method);
  return false;
}

/** Retry-After is either delta-seconds or an HTTP date. */
function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return null;
}

function retryDelayMs(attempt: number, retryAfter: string | null): number {
  const serverDelay = parseRetryAfter(retryAfter);
  if (serverDelay !== null) return Math.min(serverDelay, retryPolicy.maxDelayMs);
  // Full jitter: a random point in [0, base * 2^(attempt-1)], so clients that
  // were throttled together do not retry together.
  const ceiling = Math.min(retryPolicy.maxDelayMs, retryPolicy.baseDelayMs * 2 ** (attempt - 1));
  return Math.random() * ceiling;
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function toApiError(res: Response): Promise<ApiError> {
  let message = `HTTP ${res.status} ${res.statusText}`.trim();
  let code: string | undefined;
  let fieldErrors: Record<string, string> = {};
  let extra: Record<string, unknown> | undefined;
  // A sentence the server wrote for people ("detail" text or "message").
  let written = false;
  try {
    const text = await res.text();
    try {
      const body = JSON.parse(text);
      const detail = body?.detail;
      if (typeof detail === "string") {
        message = detail;
        written = detail !== "Internal server error";
      } else if (detail && typeof detail === "object" && !Array.isArray(detail)) {
        extra = detail;
        code = typeof detail.code === "string" ? detail.code : undefined;
        written = typeof detail.message === "string";
        message =
          typeof detail.message === "string" ? detail.message : JSON.stringify(detail);
      } else if (Array.isArray(detail)) {
        fieldErrors = validationErrors(detail);
        message = Object.values(fieldErrors).join(" ") || "Some of the details aren't valid. Check them and try again.";
      } else if (detail !== undefined) {
        message = JSON.stringify(detail);
      } else {
        message = JSON.stringify(body);
      }
    } catch {
      message = text || message;
    }
  } catch {
    // Keep the status line
  }
  if (code === "write_conflict") {
    message = WRITE_CONFLICT_MESSAGE;
  } else if (res.status >= 500 && !written) {
    // An unhandled error, a gateway page or raw text: nothing to act on.
    message = SERVER_ERROR_MESSAGE;
  }
  const error = new ApiError(message, res.status, code, fieldErrors);
  error.detail = extra;
  return error;
}

// One refresh serves every request that hits a 401 at the same moment.
let refreshInFlight: Promise<boolean> | null = null;

/** Renews the session from the refresh cookie. True when the server accepted it. */
function refreshSession(signal?: AbortSignal | null): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      credentials: "same-origin",
      // Shared by callers, so one caller's abort must not cancel it for the rest.
    })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => {
        refreshInFlight = null;
      });
  }
  if (!signal) return refreshInFlight;
  // Honour the caller's own abort without cancelling the shared request.
  const shared = refreshInFlight;
  return new Promise<boolean>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    shared.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Stops a request whose session has ended: its reply belongs to the person who
 * left, and sending it again would act as whoever signed in since.
 */
function assertSameSession(epoch: number): void {
  if (epoch === sessionEpoch()) return;
  const error = new ApiError("You have been signed out.", 401);
  error.reported = true;
  throw error;
}

/**
 * Sends a request with auth, the retry policy, and the app-wide handling of 401,
 * 409 write conflicts and 403 role errors. Resolves with the successful
 * Response; throws ApiError for any other non-2xx status.
 */
async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const finished = trackRequest();
  try {
    return await sendTracked(path, init);
  } finally {
    finished();
  }
}

async function sendTracked(path: string, init: RequestInit): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const epoch = sessionEpoch();

  // Headers are built per call so a retry after a refresh reads the current token.
  const attemptRequest = async (): Promise<Response> => {
    const token = getStoredToken();
    const headers: Record<string, string> = {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(init.headers as Record<string, string> | undefined),
    };
    let r: Response;
    for (let attempt = 1; ; attempt++) {
      r = await fetch(`${API_BASE}${path}`, {
        credentials: "same-origin",
        ...init,
        method,
        headers,
      });
      if (!TRANSIENT_STATUSES.has(r.status)) recordServerAnswer();
      assertSameSession(epoch);
      if (attempt >= retryPolicy.maxAttempts || !isRetryable(r.status, method)) break;
      await sleep(retryDelayMs(attempt, r.headers.get("Retry-After")), init.signal);
      assertSameSession(epoch);
    }
    return r;
  };

  let res = await attemptRequest();

  const canRefresh = !path.startsWith("/auth/");
  // The access token lives an hour; the refresh cookie far longer. Renew quietly
  // and retry once before sending the person to the lock screen.
  if (res.status === 401 && canRefresh) {
    const renewed = await refreshSession(init.signal);
    assertSameSession(epoch);
    if (renewed) res = await attemptRequest();
  }

  if (res.status === 401 && canRefresh) {
    setStoredToken(null);
    if (onUnauthorizedCallback) {
      onUnauthorizedCallback();
    }
  }

  if (!res.ok) {
    const error = await toApiError(res);
    if (error.status === 409 && error.code === "write_conflict") {
      // The server already retried; it lost every time. Reload and let the person retry.
      notify(WRITE_CONFLICT_MESSAGE, "warning");
      error.reported = true;
      emitWriteConflict();
    } else if (error.status === 403 && (error.code === "read_only" || error.code === "account_disabled")) {
      // Views hide what a viewer cannot do; this covers anything that slips through.
      notify(error.message, error.code === "read_only" ? "warning" : "error");
      error.reported = true;
    }
    throw error;
  }

  return res;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const epoch = sessionEpoch();
  const res = await send(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options?.headers as Record<string, string> | undefined),
    },
  });

  if (res.status === 204) {
    // No body: callers of such endpoints are typed ``void``.
    return undefined as T;
  }

  const body: T = await res.json();
  assertSameSession(epoch);
  return body;
}

/** `?exclude_account_id=a&exclude_account_id=b`, or "" when nothing is excluded. */
function excludeQuery(ids: readonly string[]): string {
  if (ids.length === 0) return "";
  const q = new URLSearchParams();
  ids.forEach((id) => q.append("exclude_account_id", id));
  return `?${q.toString()}`;
}

export const api = {
  /** Accounts, categories, dashboard analytics, household members and server limits in one request. */
  getBootstrap: (excludeAccountIds: readonly string[] = []) =>
    request<BootstrapResponse>(`/bootstrap${excludeQuery(excludeAccountIds)}`),

  /** Asks for nothing: it only gets the server and its database running. */
  wake: async (): Promise<void> => {
    await send("/health", { cache: "no-store" });
  },

  /** Appearance settings stored with the signed-in user's profile. */
  preferences: {
    get: () => request<PreferencesResponse>("/me/preferences"),
    put: (preferences: UiPreferences) =>
      request<PreferencesResponse>("/me/preferences", {
        method: "PUT",
        body: JSON.stringify(preferences),
      }),
  },

  // Authentication
  auth: {
    getStatus: () =>
      request<AuthStatusResponse>("/auth/status"),
    getCognitoConfig: () =>
      request<CognitoConfigResponse>("/auth/config/cognito"),
    setToken: (token: string | null) => {
      setStoredToken(token);
    },
    login: async (password: string) => {
      const res = await request<{ access_token: string }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      setStoredToken(res.access_token);
      return res;
    },
    cognitoLogin: (email: string, password: string) =>
      request<CognitoAuthResponse>("/auth/cognito/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      }),
    cognitoPasskeyBegin: (email: string) =>
      request<CognitoPasskeyBeginResponse>("/auth/cognito/passkey/begin", {
        method: "POST",
        body: JSON.stringify({ email }),
      }),
    cognitoPasskeyComplete: (payload: {
      username: string;
      email?: string;
      session: string;
      credential: Record<string, unknown>;
    }) =>
      request<CognitoAuthResponse>("/auth/cognito/passkey/complete", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    cognitoChallenge: (payload: {
      challenge: CognitoChallengeType;
      username: string;
      session: string;
      new_password?: string;
      totp_code?: string;
    }) =>
      request<CognitoAuthResponse>("/auth/cognito/challenge", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    cognitoRefresh: () =>
      request<{ authenticated: boolean }>("/auth/cognito/refresh", {
        method: "POST",
      }),
    /** Rejects when the server couldn't end the session: the person is still signed in. */
    logout: async () => {
      await request<void>("/auth/logout", { method: "POST" });
      setStoredToken(null);
    },
    setup: (password: string) =>
      request<{ message: string }>("/auth/setup", {
        method: "POST",
        body: JSON.stringify({ password }),
      }),
  },

  passkeys: {
    list: () => request<PasskeyListResponse>("/me/passkeys"),
    beginRegistration: () =>
      request<PasskeyRegisterBeginResponse>("/me/passkeys/register/begin", {
        method: "POST",
      }),
    completeRegistration: (credential: Record<string, unknown>) =>
      request<{ registered: boolean }>("/me/passkeys/register/complete", {
        method: "POST",
        body: JSON.stringify({ credential }),
      }),
    remove: (credentialId: string) =>
      request<void>(`/me/passkeys/${encodeURIComponent(credentialId)}`, {
        method: "DELETE",
      }),
  },

  // Household & Multi-User Collaboration
  periods: {
    list: () => request<PeriodsResponse>("/periods"),
    close: (year: number) => request<YearClosure>(`/periods/${year}/close`, { method: "POST" }),
    reopen: (year: number) => request<YearClosure>(`/periods/${year}/reopen`, { method: "POST" }),
    /** The archive file (zstd-compressed SQLite). */
    downloadArchive: async (year: number): Promise<Blob> => (await send(`/periods/${year}/archive`)).blob(),
  },
  people: {
    list: () => request<PeopleListResponse>("/people"),
    me: () => request<Me>("/people/me"),
    updateMe: (body: { display_name?: string | null; member_id?: string | null }) =>
      request<Me>("/people/me", { method: "PATCH", body: JSON.stringify(body) }),
    invite: (body: { email: string; role: PersonRole; member_id?: string | null; display_name?: string | null }) =>
      request<Person>("/people", { method: "POST", body: JSON.stringify(body) }),
    add: (body: PersonAdd) =>
      request<PersonAddResponse>("/people/add", { method: "POST", body: JSON.stringify(body) }),
    welcome: (body: { name: string; relationship?: Relationship | null }) =>
      request<Me>("/people/me/welcome", { method: "POST", body: JSON.stringify(body) }),
    update: (
      userKey: string,
      body: { role?: PersonRole; status?: "ACTIVE" | "DISABLED"; member_id?: string | null; display_name?: string | null }
    ) =>
      request<Person>(`/people/${encodeURIComponent(userKey)}`, { method: "PATCH", body: JSON.stringify(body) }),
    resend: (userKey: string) =>
      request<void>(`/people/${encodeURIComponent(userKey)}/resend`, { method: "POST" }),
    remove: (userKey: string) =>
      request<void>(`/people/${encodeURIComponent(userKey)}`, { method: "DELETE" }),
  },
  household: {
    getMembers: () =>
      request<HouseholdMember[]>("/household/members"),
    createMember: (member: Partial<HouseholdMember>) =>
      request<HouseholdMember>("/household/members", {
        method: "POST",
        body: JSON.stringify(member),
      }),
    updateMember: (id: string, member: Partial<HouseholdMember>) =>
      request<HouseholdMember>(`/household/members/${id}`, {
        method: "PUT",
        body: JSON.stringify(member),
      }),
    deleteMember: (id: string) =>
      request<void>(`/household/members/${id}`, { method: "DELETE" }),
  },

  // Goals & CRA Tracking
  goals: {
    getGoals: (type?: string, ownerMemberId?: string) => {
      const q = new URLSearchParams();
      if (type) q.append("type", type);
      if (ownerMemberId) q.append("owner_member_id", ownerMemberId);
      const qs = q.toString() ? `?${q.toString()}` : "";
      return request<Goal[]>(`/goals${qs}`);
    },
    createGoal: (goal: Partial<Goal>) =>
      request<Goal>("/goals", {
        method: "POST",
        body: JSON.stringify(goal),
      }),
    updateGoal: (id: string, goal: Partial<Goal>) =>
      request<Goal>(`/goals/${id}`, {
        method: "PUT",
        body: JSON.stringify(goal),
      }),
    deleteGoal: (id: string) =>
      request<void>(`/goals/${id}`, { method: "DELETE" }),
    getEmergencyFundCalc: (
      months = 3,
      lookbackMonths = 6,
      excludedCategoryIds: string[] = []
    ) => {
      const q = new URLSearchParams({
        months: months.toString(),
        lookback_months: lookbackMonths.toString(),
      });
      if (excludedCategoryIds.length > 0) {
        q.append("excluded_categories", excludedCategoryIds.join(","));
      }
      return request<EmergencyFundCalcResponse>(`/goals/emergency-fund-calc?${q.toString()}`);
    },
    getCraLimits: (memberId?: string) => {
      const q = memberId ? `?member_id=${memberId}` : "";
      return request<CraSummaryResponse>(`/goals/cra-limits${q}`);
    },
  },

  /** Your own room from your CRA notice; the server never takes a member id. */
  myRoom: {
    get: (year?: number) =>
      request<MyContributionRoom>(`/me/contribution-room${year ? `?year=${year}` : ""}`),
    save: (plan: RoomPlanName, year: number, room: number) =>
      request<RoomPlan>(`/me/contribution-room/${plan}/${year}`, { method: "PUT", body: JSON.stringify({ room }) }),
    remove: (plan: RoomPlanName, year: number) =>
      request<void>(`/me/contribution-room/${plan}/${year}`, { method: "DELETE" }),
  },

  // Accounts
  getAccounts: (isActive?: boolean, ownerMemberId?: string) => {
    const q = new URLSearchParams();
    if (isActive !== undefined) q.append("is_active", isActive.toString());
    if (ownerMemberId) q.append("owner_member_id", ownerMemberId);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return request<Account[]>(`/accounts${qs}`);
  },
  createAccount: (account: Partial<Omit<Account, "current_term">> & { current_term?: LoanTermInput | null; balance_as_of_date?: string }) =>
    request<Account>("/accounts", {
      method: "POST",
      body: JSON.stringify(account),
    }),
  updateAccount: (id: string, account: Partial<Omit<Account, "current_term">> & { current_term?: LoanTermInput | null; balance_as_of_date?: string }) =>
    request<Account>(`/accounts/${id}`, {
      method: "PUT",
      body: JSON.stringify(account),
    }),
  deleteAccount: (id: string) =>
    request<void>(`/accounts/${id}`, { method: "DELETE" }),
  closeAccount: (id: string, closedOn: string) =>
    request<Account>(`/accounts/${id}/close`, { method: "POST", body: JSON.stringify({ closed_on: closedOn }) }),
  reopenAccount: (id: string) => request<Account>(`/accounts/${id}/reopen`, { method: "POST" }),
  /** What a home, vehicle or other asset was worth over time, oldest first. */
  getAccountValuations: (accountId: string) =>
    request<AccountValuation[]>(`/accounts/${accountId}/valuations`),
  /** Adds a value, or replaces the one entered for the same date. */
  saveAccountValuation: (accountId: string, valuation: AccountValuationInput) =>
    request<AccountValuation>(`/accounts/${accountId}/valuations`, {
      method: "PUT",
      body: JSON.stringify(valuation),
    }),
  deleteAccountValuation: (accountId: string, valuationId: string) =>
    request<void>(`/accounts/${accountId}/valuations/${valuationId}`, { method: "DELETE" }),
  getAmortizationSchedule: (id: string) =>
    request<AmortizationScheduleResponse>(`/accounts/${id}/amortization`),
  getLoanSplitSuggestion: (id: string, paymentAmount?: number) => {
    const query = paymentAmount ? `?payment_amount=${paymentAmount}` : "";
    return request<LoanSplitSuggestion>(
      `/accounts/${id}/suggest-split${query}`
    );
  },
  getLoanPaymentEstimate: (query: LoanPaymentEstimateQuery, signal?: AbortSignal) => {
    const q = new URLSearchParams({
      principal: String(query.principal),
      interest_rate: String(query.interest_rate),
      compounding: query.compounding,
      payment_frequency: query.payment_frequency,
    });
    if (query.amortization_months) q.set("amortization_months", String(query.amortization_months));
    return request<LoanPaymentEstimate>(`/accounts/loans/payment-estimate?${q.toString()}`, { signal });
  },
  getLoanTerms: (accountId: string) =>
    request<LoanTerm[]>(`/accounts/${accountId}/terms`),
  getLoanRenewalDraft: (accountId: string) =>
    request<LoanRenewalDraft>(`/accounts/${accountId}/terms/renewal-draft`),
  createLoanTerm: (accountId: string, term: LoanTermInput) =>
    request<LoanTerm>(`/accounts/${accountId}/terms`, {
      method: "POST",
      body: JSON.stringify(term),
    }),
  updateLoanTerm: (accountId: string, termId: string, term: Partial<LoanTermInput>) =>
    request<LoanTerm>(`/accounts/${accountId}/terms/${termId}`, {
      method: "PUT",
      body: JSON.stringify(term),
    }),
  deleteLoanTerm: (accountId: string, termId: string) =>
    request<void>(`/accounts/${accountId}/terms/${termId}`, { method: "DELETE" }),
  getLoanPrepayments: (accountId: string) =>
    request<LoanPrepayment[]>(`/accounts/${accountId}/prepayments`),
  createLoanPrepayment: (accountId: string, prep: LoanPrepaymentInput) =>
    request<LoanPrepayment>(`/accounts/${accountId}/prepayments`, {
      method: "POST",
      body: JSON.stringify(prep),
    }),
  updateLoanPrepayment: (accountId: string, prepaymentId: string, prep: Partial<LoanPrepaymentInput>) =>
    request<LoanPrepayment>(`/accounts/${accountId}/prepayments/${prepaymentId}`, {
      method: "PUT",
      body: JSON.stringify(prep),
    }),
  deleteLoanPrepayment: (accountId: string, prepaymentId: string) =>
    request<void>(`/accounts/${accountId}/prepayments/${prepaymentId}`, { method: "DELETE" }),

  // Categories
  getCategories: () => request<Category[]>("/categories"),
  createCategory: (category: Partial<Category>) =>
    request<Category>("/categories", {
      method: "POST",
      body: JSON.stringify(category),
    }),
  updateCategory: (id: string, category: Partial<Category>) =>
    request<Category>(`/categories/${id}`, {
      method: "PUT",
      body: JSON.stringify(category),
    }),
  deleteCategory: (id: string) =>
    request<void>(`/categories/${id}`, { method: "DELETE" }),
  getCategoryUsage: (id: string) => request<CategoryUsage>(`/categories/${id}/usage`),
  previewCategoryMerge: (id: string, targetId: string) =>
    request<CategoryMergePreview>(`/categories/${id}/merge-preview?target_id=${encodeURIComponent(targetId)}`),
  mergeCategory: (id: string, targetId: string) =>
    request<Category>(`/categories/${id}/merge`, {
      method: "POST",
      body: JSON.stringify({ target_id: targetId }),
    }),

  // Transactions & Splits
  getTransactions: (params?: {
    page?: number;
    page_size?: number;
    account_id?: string;
    category_id?: string;
    assigned_member_id?: string;
    search?: string;
    start_date?: string;
    end_date?: string;
    is_uncategorized?: boolean;
    min_amount?: number;
    max_amount?: number;
    /** Amount range by size, whichever the sign. */
    min_size?: number;
    max_size?: number;
    tag_id?: string;
    sort_by?: string;
    sort_order?: string;
    /** Cancels the request; used to drop stale searches. */
    signal?: AbortSignal;
  }) => {
    const query = new URLSearchParams();
    if (params?.page) query.append("page", params.page.toString());
    if (params?.page_size) query.append("page_size", params.page_size.toString());
    if (params?.account_id) query.append("account_id", params.account_id);
    if (params?.category_id) query.append("category_id", params.category_id);
    if (params?.assigned_member_id) query.append("assigned_member_id", params.assigned_member_id);
    if (params?.search) query.append("search", params.search);
    if (params?.start_date) query.append("start_date", params.start_date);
    if (params?.end_date) query.append("end_date", params.end_date);
    if (params?.is_uncategorized !== undefined)
      query.append("is_uncategorized", params.is_uncategorized.toString());
    if (params?.min_amount !== undefined)
      query.append("min_amount", params.min_amount.toString());
    if (params?.max_amount !== undefined)
      query.append("max_amount", params.max_amount.toString());
    if (params?.min_size !== undefined) query.append("min_size", params.min_size.toString());
    if (params?.max_size !== undefined) query.append("max_size", params.max_size.toString());
    if (params?.tag_id) query.append("tag_id", params.tag_id);
    if (params?.sort_by) query.append("sort_by", params.sort_by);
    if (params?.sort_order) query.append("sort_order", params.sort_order);

    const queryString = query.toString() ? `?${query.toString()}` : "";
    return request<TransactionListResponse>(`/transactions${queryString}`, {
      signal: params?.signal,
    });
  },
  createTransaction: (txn: TransactionCreateInput) =>
    request<Transaction>("/transactions", {
      method: "POST",
      body: JSON.stringify(txn),
    }),
  /**
   * Changing the amount, date or account of a reconciled transaction answers 409
   * `reconciled` unless `confirm_reconciled` is sent; it is then no longer reconciled.
   */
  updateTransaction: (
    id: string,
    update: Partial<Transaction> & { tag_ids?: string[]; confirm_reconciled?: boolean },
  ) =>
    request<Transaction>(`/transactions/${id}`, {
      method: "PUT",
      body: JSON.stringify(update),
    }),
  /** Every transaction the filters match, as a spreadsheet file. Takes the list's filters and order. */
  exportTransactions: async (params: Record<string, string | number | boolean | undefined> = {}): Promise<Blob> => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== "") query.set(key, String(value));
    return (await send(`/transactions/export?${query}`)).blob();
  },
  /** The whole household's records in one file; owners only. */
  downloadBackup: async (): Promise<Blob> => (await send("/maintenance/backup")).blob(),

  getReconcileSheet: (accountId: string, statementDate: string, since?: string) => {
    const query = new URLSearchParams({ statement_date: statementDate });
    if (since) query.set("since", since);
    return request<ReconcileSheet>(`/accounts/${accountId}/reconciliation?${query}`);
  },
  finishReconcile: (accountId: string, body: ReconcileInput) =>
    request<ReconcileSummary>(`/accounts/${accountId}/reconciliation`, { method: "POST", body: JSON.stringify(body) }),
  deleteTransaction: (id: string) =>
    request<void>(`/transactions/${id}`, { method: "DELETE" }),
  updateSplits: (
    transactionId: string,
    splits: { category_id: string; amount: number; memo?: string }[]
  ) =>
    request<Transaction>(`/transactions/${transactionId}`, {
      method: "PUT",
      body: JSON.stringify({ splits }),
    }),
  batchCategorize: (req: {
    transaction_ids: string[];
    category_id?: string;
    add_tag_ids?: string[];
    remove_tag_ids?: string[];
    normalized_payee?: string;
    create_rule?: boolean;
    rule_pattern?: string;
  }) =>
    request<{ updated_count: number }>("/transactions/batch-categorize", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  linkTransfer: (req: { source_transaction_id: string; target_transaction_id: string }) =>
    request<Transaction>("/transactions/link-transfer", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  unlinkTransfer: (id: string) =>
    request<Transaction>(`/transactions/${id}/transfer-link`, { method: "DELETE" }),
  getTransferCandidates: (id: string, signal?: AbortSignal) =>
    request<Transaction[]>(`/transactions/${id}/transfer-candidates`, { signal }),

  // Tags
  getTags: () => request<Tag[]>("/tags"),
  createTag: (tag: { name: string; color?: string | null }) =>
    request<Tag>("/tags", { method: "POST", body: JSON.stringify(tag) }),
  updateTag: (id: string, tag: { name?: string; color?: string | null }) =>
    request<Tag>(`/tags/${id}`, { method: "PUT", body: JSON.stringify(tag) }),
  deleteTag: (id: string) => request<void>(`/tags/${id}`, { method: "DELETE" }),

  // Receipts
  getReceipts: (transactionId: string) => request<Receipt[]>(`/transactions/${transactionId}/receipts`),
  /** 201, or 200 with the receipt already there when the file is a duplicate. */
  uploadReceipt: async (transactionId: string, file: File): Promise<Receipt> => {
    const formData = new FormData();
    formData.append("file", file);
    const res = await send(`/transactions/${transactionId}/receipts`, { method: "POST", body: formData });
    return res.json() as Promise<Receipt>;
  },
  /** Fetched rather than linked: the request needs the auth header. */
  getReceiptFile: async (id: string): Promise<Blob> => (await send(`/receipts/${id}/file`)).blob(),
  /** Makes a saved receipt searchable; `read_status` says whether it worked. */
  readReceipt: (id: string) => request<Receipt>(`/receipts/${id}/read`, { method: "POST" }),
  /** For a transaction without a category; null when nothing clear is found. */
  getReceiptSuggestion: (transactionId: string) =>
    request<ReceiptSuggestion | null>(`/transactions/${transactionId}/receipt-suggestion`),
  getBackupReceipts: () => request<BackupReceipt[]>("/maintenance/backup/receipts"),
  deleteReceipt: (id: string) => request<void>(`/receipts/${id}`, { method: "DELETE" }),

  // Categorization Rules
  getRules: () =>
    request<CategorizationRule[]>("/rules"),
  createRule: (rule: Partial<CategorizationRule>) =>
    request<CategorizationRule>("/rules", {
      method: "POST",
      body: JSON.stringify(rule),
    }),
  updateRule: (id: string, rule: Partial<CategorizationRule>) =>
    request<CategorizationRule>(`/rules/${id}`, {
      method: "PUT",
      body: JSON.stringify(rule),
    }),
  deleteRule: (id: string) =>
    request<void>(`/rules/${id}`, { method: "DELETE" }),
  testRule: (params: { raw_payee: string; amount?: number; account_id?: string }) =>
    request<{
      matched: boolean;
      rule_id?: string;
      category_id?: string;
      category_name?: string;
      category_color?: string;
      normalized_payee?: string;
    }>("/rules/test", {
      method: "POST",
      body: JSON.stringify(params),
    }),
  applyRulesBatch: () =>
    request<{ applied_count: number }>("/rules/apply-batch", {
      method: "POST",
    }),
  applyRulesToTransactions: () =>
    request<{ matched_count: number; updated_count: number }>("/rules/apply", {
      method: "POST",
    }),

  // Auto-Classification Engine
  classification: {
    evaluate: (payload: {
      raw_payee: string;
      amount?: number;
      account_id?: string;
      enable_bedrock?: boolean;
    }) =>
      request<ClassificationResult>("/classification/evaluate", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    batchEvaluate: async (
      items: Array<{ raw_payee: string; amount?: number; account_id?: string }>
    ): Promise<ClassificationResult[]> => {
      const res = await request<{ results?: ClassificationResult[] } | ClassificationResult[]>(
        "/classification/batch-evaluate",
        {
          method: "POST",
          body: JSON.stringify({ transactions: items, items }),
        }
      );
      return Array.isArray(res) ? res : res.results || [];
    },
    autoClassifyUncategorized: async (payload: {
      min_confidence?: number;
      enable_bedrock?: boolean;
      dry_run?: boolean;
    }): Promise<AutoClassifyResult> => {
      const body = {
        threshold: payload.min_confidence ?? 0.75,
        min_confidence: payload.min_confidence ?? 0.75,
        enable_bedrock: payload.enable_bedrock ?? false,
        dry_run: payload.dry_run ?? false,
      };
      const res = await request<{
        total_uncategorized?: number;
        classified_count: number;
        remaining_count?: number;
        tier_counts?: Record<string, number>;
        dry_run?: boolean;
      }>("/classification/auto-classify-uncategorized", {
        method: "POST",
        body: JSON.stringify(body),
      });
      return {
        classified_count: res.classified_count,
        remaining_count:
          res.remaining_count ??
          (res.total_uncategorized !== undefined
            ? Math.max(0, res.total_uncategorized - res.classified_count)
            : 0),
        total_uncategorized: res.total_uncategorized,
        dry_run: res.dry_run,
      };
    },
    getStatus: async (): Promise<ClassificationStatus> => {
      const res = await request<any>("/classification/status");
      return {
        bedrock_enabled: Boolean(res.bedrock_enabled),
        bedrock_model_id: res.bedrock_model_id || "amazon.nova-micro-v1:0",
        bedrock_region: res.bedrock_region || "ca-central-1",
        confidence_threshold: res.confidence_threshold ?? res.threshold ?? 0.75,
        rules_count: res.rules_count ?? res.total_rules ?? 0,
        historical_matches_available:
          res.historical_matches_available ??
          ((res.historical_learned_count ?? 0) >= 0),
      };
    },
  },

  // Statement Ingestion
  uploadStatementPreview: async (accountId: string | null, file: File, signal?: AbortSignal) => {
    const formData = new FormData();
    formData.append("file", file);
    if (accountId && accountId.trim()) {
      formData.append("account_id", accountId.trim());
    }

    // No Content-Type header: the browser sets the multipart boundary.
    const res = await send("/ingestion/upload-preview", {
      method: "POST",
      body: formData,
      signal,
    });
    return res.json() as Promise<IngestionPreviewResponse>;
  },
  commitIngestionBatch: (req: {
    account_id?: string | null;
    statement_file_id?: string;
    accounts?: IngestionAccountResolution[];
    auto_detect_transfers?: boolean;
    items: any[];
  }) =>
    request<IngestionCommitResponse>("/ingestion/commit", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  compareHoldingsImport: (req: {
    account_id?: string | null;
    currency: string;
    positions: HoldingsCommitPosition[];
    cash: HoldingsCashLine[];
    file_total?: number | null;
  }) =>
    request<HoldingsComparison>("/ingestion/holdings/compare", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  commitHoldingsImport: (req: {
    statement_file_id?: string | null;
    account: IngestionAccountResolution;
    as_of_date: string;
    positions: HoldingsCommitPosition[];
    cash_total: number;
    /** The preview's cash lines, for the file's own exchange rates. */
    cash: HoldingsCashLine[];
    remove_holding_ids: string[];
  }) =>
    request<HoldingsCommitResponse>("/ingestion/holdings/commit", {
      method: "POST",
      body: JSON.stringify(req),
    }),
  uploadStatement: async (accountId: string, file: File) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("account_id", accountId);

    const res = await send("/ingestion/upload", {
      method: "POST",
      body: formData,
    });
    return res.json() as Promise<IngestionPreviewResponse>;
  },
  commitTransactions: (payload: {
    account_id: string;
    file_id?: string | null;
    items: any[];
  }) =>
    request<{ committed_count: number; ignored_duplicates: number }>(
      "/ingestion/commit",
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  previewExistingStatement: (fileId: string) =>
    request<IngestionPreviewResponse>(`/ingestion/statement-files/${fileId}/preview`, {
      method: "POST",
    }),
  deleteStatementFile: (id: string) =>
    request<void>(`/ingestion/statement-files/${id}`, { method: "DELETE" }),
  getStatementFiles: (accountId?: string) => {
    const query = accountId ? `?account_id=${accountId}` : "";
    return request<any[]>(`/ingestion/statement-files${query}`);
  },

  // Budgets & Forecasting
  getCurrentBudget: () =>
    request<Budget>("/budgets/current"),
  getBudget: (year: number, month: number) =>
    request<Budget>(`/budgets/${year}/${month}`),
  createBudget: (budget: Partial<Budget>) =>
    request<Budget>("/budgets", {
      method: "POST",
      body: JSON.stringify(budget),
    }),
  updateBudget: (budgetId: string, budget: Partial<Budget>) =>
    request<Budget>(`/budgets/${budgetId}`, {
      method: "PUT",
      body: JSON.stringify(budget),
    }),
  upsertBudgetItem: (
    year: number,
    month: number,
    item: { category_id: string; planned_amount: number }
  ) =>
    request<Budget>(`/budgets/${year}/${month}/items`, {
      method: "POST",
      body: JSON.stringify(item),
    }),
  deleteBudgetItem: (budgetId: string, categoryId: string) =>
    request<Budget>(`/budgets/${budgetId}/items/${categoryId}`, {
      method: "DELETE",
    }),
  getCashFlowForecast: (params?: {
    days?: number;
    pay_cycle?: "BI_WEEKLY" | "SEMI_MONTHLY" | "MONTHLY" | "NONE";
    next_pay_date?: string;
    pay_amount?: number;
  }) => {
    const q = new URLSearchParams();
    if (params?.days) q.append("days", params.days.toString());
    if (params?.pay_cycle) q.append("pay_cycle", params.pay_cycle);
    if (params?.next_pay_date) q.append("next_pay_date", params.next_pay_date);
    if (params?.pay_amount) q.append("pay_amount", params.pay_amount.toString());
    const qs = q.toString() ? `?${q.toString()}` : "";
    return request<CashFlowForecastResponse>(`/budgets/forecast/cash-flow${qs}`);
  },

  // Bills
  getBills: () => request<BillsResponse>("/bills"),
  /** Confirm or dismiss a bill found in the history. */
  decideBill: (decision: BillDecision) =>
    request<Bill>("/bills/decisions", { method: "POST", body: JSON.stringify(decision) }),
  createBill: (bill: BillInput) =>
    request<Bill>("/bills", { method: "POST", body: JSON.stringify(bill) }),
  /** Amount and next date can be changed only on a bill entered by hand. */
  updateBill: (id: string, changes: Partial<Omit<BillInput, "account_id">>) =>
    request<Bill>(`/bills/${id}`, { method: "PUT", body: JSON.stringify(changes) }),
  /** Deletes one entered by hand; a found one goes back to undecided. */
  deleteBill: (id: string) => request<void>(`/bills/${id}`, { method: "DELETE" }),

  // Analytics & Dashboard
  /** The household next to typical families. Takes the age group, never the birth year. */
  getComparison: (group: { age_group: AgeGroup; region: ComparisonRegion; family_type: FamilyType }) =>
    request<ComparisonResponse>(`/analytics/comparison?${new URLSearchParams(group)}`),

  /** `month` is "YYYY-MM"; without one, the current month. */
  getDashboardAnalytics: (excludeAccountIds: readonly string[] = [], month?: string) => {
    const query = new URLSearchParams(excludeQuery(excludeAccountIds));
    if (month) {
      query.set("year", String(Number(month.slice(0, 4))));
      query.set("month", String(Number(month.slice(5, 7))));
    }
    const qs = query.toString();
    return request<DashboardAnalyticsResponse>(`/analytics/dashboard${qs ? `?${qs}` : ""}`);
  },

  /** What needs a look: takes the person's forecast choices, so it agrees with their forecast. */
  getAttention: (forecast: ForecastPreferences = {}) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(forecast)) if (value !== undefined) query.set(key, String(value));
    const qs = query.toString();
    return request<AttentionResponse>(`/analytics/attention${qs ? `?${qs}` : ""}`);
  },

  /** Income or spending over a date range, by group and by month. */
  getReport: (params: ReportParams) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
    return request<ReportResponse>(`/analytics/report?${query}`);
  },

  // Investments
  getHoldings: (accountId?: string, asOf?: string) => {
    const q = new URLSearchParams();
    if (accountId) q.append("account_id", accountId);
    if (asOf) q.append("as_of", asOf);
    const qs = q.toString() ? `?${q.toString()}` : "";
    return request<HoldingValuation[]>(`/investments/holdings${qs}`);
  },
  createHolding: (payload: {
    account_id: string;
    symbol: string;
    name?: string;
    asset_class?: string;
    lots: { trade_date: string; quantity: string; cost_basis: string; fee?: string }[];
    /** Today's price, saved with the holding: MANUAL when typed, else the lookup's source. */
    price?: string;
    price_source?: QuoteSource;
    price_session?: QuoteSession | null;
    /** The price's currency; the account's when left out. */
    price_currency?: string;
    /** Paid with the account's cash: records the purchase and takes the money out. */
    pay_from_cash?: boolean;
  }) =>
    request<HoldingValuation>("/investments/holdings", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  deleteHolding: (id: string) =>
    request<void>(`/investments/holdings/${id}`, { method: "DELETE" }),
  getPerformance: (accountId: string, asOf?: string) => {
    const q = new URLSearchParams({ account_id: accountId });
    if (asOf) q.append("as_of", asOf);
    return request<PerformanceResponse>(`/investments/performance?${q.toString()}`);
  },

  getReturnHistory: (accountId: string) =>
    request<ReturnHistoryResponse>(
      `/investments/return-history?${new URLSearchParams({ account_id: accountId }).toString()}`
    ),
  upsertPrices: (quotes: { symbol: string; as_of_date: string; price: string; currency?: string }[]) =>
    request<PriceQuote[]>("/investments/prices/bulk", {
      method: "POST",
      body: JSON.stringify({ quotes }),
    }),
  getPrices: (symbol?: string) =>
    request<PriceQuote[]>(`/investments/prices${symbol ? `?symbol=${symbol}` : ""}`),
  getInvestmentActivities: (accountId: string) =>
    request<InvestmentActivity[]>(
      `/investments/activities?${new URLSearchParams({ account_id: accountId }).toString()}`
    ),
  updateInvestmentActivity: (id: string, changes: InvestmentActivityChanges) =>
    request<InvestmentActivity>(`/investments/activities/${id}`, {
      method: "PUT",
      body: JSON.stringify(changes),
    }),
  deleteInvestmentActivity: (id: string) =>
    request<void>(`/investments/activities/${id}`, { method: "DELETE" }),
  createInvestmentActivity: (payload: {
    account_id: string;
    type: string;
    trade_date: string;
    symbol?: string;
    quantity?: string;
    amount: string;
    fee?: string;
    notes?: string;
    affects_cash?: boolean;
  }) =>
    request<InvestmentActivity>("/investments/activities", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  revalueInvestments: () =>
    request<{ accounts_revalued: number; unpriced_holdings: string[] }>(
      "/investments/revalue",
      { method: "POST" }
    ),
  /** Refresh delayed quotes for every held security, or only `symbols`. */
  fetchAutomatedQuotes: (symbols?: string[]) =>
    request<QuoteRefreshResponse>("/investments/quotes/fetch-automated", {
      method: "POST",
      // No body means every security; an empty list used to mean none.
      ...(symbols && symbols.length ? { body: JSON.stringify({ symbols }) } : {}),
    }),
  lookupSymbol: (q: string, currency = "CAD") =>
    request<SymbolLookupResponse>(
      `/investments/symbol-lookup?${new URLSearchParams({ q, currency }).toString()}`
    ),
  getFxRate: (pair = "USDCAD") =>
    request<{ pair: string; rate: number | null; source?: string; as_of_date?: string }>(
      `/investments/fx-rate?pair=${pair}`
    ),

  // Maintenance / backfill for existing installations
  backfillSnapshots: (months = 24) =>
    request<{ snapshots_written: number; months: number }>(
      `/maintenance/backfill-snapshots?months=${months}`,
      { method: "POST" }
    ),
  detectTransfers: (windowDays = 3) =>
    request<{ pairs_linked: number; transactions_scanned: number }>(
      `/maintenance/detect-transfers?window_days=${windowDays}`,
      { method: "POST" }
    ),
  seedDemoData: (force = false) =>
    request<{
      message: string;
      accounts_count: number;
      transactions_count: number;
      categories_count: number;
      rules_count: number;
      goals_count: number;
      household_members_count: number;
      snapshots_count: number;
    }>(`/maintenance/seed-demo-data?force=${force}`, { method: "POST" }),

  oauth: {
    getAuthorizeContext: (search: string) =>
      request<OAuthAuthorizeContext>(`/oauth/authorize/context${search}`),
    submitDecision: (payload: OAuthAuthorizeDecisionPayload) =>
      request<{ redirect_to: string }>("/oauth/authorize/decision", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
  },

  mcp: {
    getAccess: () => request<McpAccessResponse>("/mcp/access"),
    createToken: (payload: {
      label: string;
      scopes: string[];
      expires_in_days?: number | null;
      expires_at?: string | null;
    }) =>
      request<McpTokenCreateResponse>("/mcp/tokens", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    revokeToken: (tokenId: string) =>
      request<void>(`/mcp/tokens/${encodeURIComponent(tokenId)}`, { method: "DELETE" }),
    revokeGrant: (familyId: string) =>
      request<void>(`/mcp/grants/${encodeURIComponent(familyId)}`, { method: "DELETE" }),
  },
};
