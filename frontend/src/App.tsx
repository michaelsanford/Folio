import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ThemeProvider } from "./context/ThemeContext";
import { AppLayout } from "./components/layout/AppLayout";
import { ErrorBoundary } from "./components/common/ErrorBoundary";
import { NotificationRegion } from "./components/common/NotificationRegion";
import { ServerNotice } from "./components/common/ServerNotice";
import type { LedgerRefreshScope } from "./components/ledger/LedgerWorkspace";
import type {
  Account,
  BootstrapResponse,
  Category,
  DashboardAnalyticsResponse,
  FxRates,
  HouseholdMember,
  PreferencesResponse,
  ServerLimits,
} from "./types";
import { api, ApiError, errorMessage, reportError, setOnUnauthorized } from "./services/api";
import { onWriteConflict } from "./services/notifications";
import { ArrowRight } from "lucide-react";
import { usePwaUpdate } from "./hooks/usePwaUpdate";
import { useWakeOnReturn } from "./hooks/useWakeOnReturn";
import { usePreferencesSync } from "./hooks/usePreferencesSync";
import { useHiddenAccounts } from "./hooks/useHiddenAccounts";
import { setHiddenAccounts } from "./utils/dashboardFilter";
import {
  forgetTyped,
  navigate,
  parseRoute,
  resetRoute,
  setRouteParams,
  useRoute,
  type NavTab,
} from "./utils/route";
import { pastMonth } from "./components/dashboard/month";
import { clearPersonalPrefs } from "./utils/personalPrefs";
import { clearSession, sessionEpoch, setSession } from "./utils/session";
import { useCanEdit, useSession } from "./hooks/useSession";
import { Dialog } from "./components/common/Dialog";
import { WelcomeDialog } from "./components/household/WelcomeDialog";
import { ShellLoading, StartupSplash, RETURNING_SPLASH_DELAY_MS } from "./components/common/StartupSplash";
import { parsePreviewSplashMs } from "./utils/splashTrendline";
import { loneText, primaryButton, secondaryButton, sectionSub, sectionTitle } from "./components/common/ui";
import { isOpenAccount } from "./utils/accounts";
import { clearSessionHint, readSessionHint, writeSessionHint } from "./utils/sessionHint";

// Each view is its own chunk, so the first paint only downloads the shell and
// the view the user is looking at.
const DashboardView = lazy(() =>
  import("./components/dashboard/DashboardView").then((m) => ({ default: m.DashboardView }))
);
const IngestionWorkspace = lazy(() =>
  import("./components/ingestion/IngestionWorkspace").then((m) => ({ default: m.IngestionWorkspace }))
);
const LedgerWorkspace = lazy(() =>
  import("./components/ledger/LedgerWorkspace").then((m) => ({ default: m.LedgerWorkspace }))
);
const LoanAmortizationView = lazy(() =>
  import("./components/loans/LoanAmortizationView").then((m) => ({ default: m.LoanAmortizationView }))
);
const InvestmentsView = lazy(() =>
  import("./components/investments/InvestmentsView").then((m) => ({ default: m.InvestmentsView }))
);
const BudgetingView = lazy(() =>
  import("./components/budgeting/BudgetingView").then((m) => ({ default: m.BudgetingView }))
);
const GoalsView = lazy(() =>
  import("./components/goals/GoalsView").then((m) => ({ default: m.GoalsView }))
);
const RulesManagerView = lazy(() =>
  import("./components/rules/RulesManagerView").then((m) => ({ default: m.RulesManagerView }))
);
const AccountsManagerView = lazy(() =>
  import("./components/accounts/AccountsManagerView").then((m) => ({ default: m.AccountsManagerView }))
);
const ReportsView = lazy(() =>
  import("./components/reports/ReportsView").then((m) => ({ default: m.ReportsView }))
);
const ReconcileView = lazy(() =>
  import("./components/reconcile/ReconcileView").then((m) => ({ default: m.ReconcileView }))
);
const HouseholdModal = lazy(() =>
  import("./components/household/HouseholdModal").then((m) => ({ default: m.HouseholdModal }))
);
const LockScreen = lazy(() =>
  import("./components/auth/LockScreen").then((m) => ({ default: m.LockScreen }))
);
const OAuthConsentView = lazy(() =>
  import("./components/auth/OAuthConsentView").then((m) => ({ default: m.OAuthConsentView }))
);

/** Used when the server does not report a limit (matches the backend default). */
const DEFAULT_LIMITS: ServerLimits = { max_upload_mb: 25 };

const Spinner: React.FC = () => (
  <div className="animate-spin rounded-full h-6 w-6 shrink-0 border-2 border-[var(--border-default)] border-t-[var(--accent-primary)]"></div>
);

const ViewFallback: React.FC = () => (
  // Tall enough that the view replacing it does not push the page around.
  <div role="status" className={`min-h-[60vh] py-16 px-4 flex items-center justify-center gap-4 text-center ${loneText}`}>
    <Spinner />
    Loading…
  </div>
);

/** Views left out for people who can only look. */
const EDITOR_TABS: ReadonlySet<NavTab> = new Set<NavTab>(["ingestion", "rules"]);
const WELCOME_SKIPPED_KEY = "folio:welcome-skipped";

/**
 * How long the first session check keeps trying before saying the server isn't
 * responding. A server starting after a quiet spell takes a few seconds; the
 * deadline matches the server's own request timeout.
 */
export const startupPolicy = { deadlineMs: 30_000, maxDelayMs: 5_000, baseDelayMs: 1_000 };

const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

type AuthMode = "cognito" | "master_password" | "unconfigured";

interface AuthState {
  authenticated: boolean;
  auth_required: boolean;
  auth_mode: AuthMode;
  /** No answer yet and nothing to draw (no hint from last time). */
  is_loading: boolean;
  /** The server has answered on this load (until then a hint may stand in). */
  confirmed: boolean;
  /** The server could not be reached before the deadline. */
  unreachable: boolean;
}

/** Signed in last time: draw the app now and let the check confirm it. */
function initialAuthState(): AuthState {
  const hint = readSessionHint();
  return hint
    ? {
        authenticated: true,
        auth_required: true,
        auth_mode: hint.auth_mode,
        is_loading: false,
        confirmed: false,
        unreachable: false,
      }
    : {
        authenticated: false,
        auth_required: false,
        auth_mode: "master_password",
        is_loading: true,
        confirmed: false,
        unreachable: false,
      };
}

function AppContent() {
  const [previewSplashMs] = useState<number | null>(() =>
    typeof window === "undefined" ? null : parsePreviewSplashMs(window.location.search)
  );
  const [previewDone, setPreviewDone] = useState(false);
  const [hadInitialHint] = useState(() => readSessionHint() !== null);
  const [splashExited, setSplashExited] = useState(false);

  const { view: chosenTab, params: routeParams } = useRoute();
  // Every account the server returns, including others' "totals only" ones
  // (redacted). Views that pick or open accounts get only the full ones.
  const [allAccounts, setAccounts] = useState<Account[]>([]);
  const accounts = useMemo(() => allAccounts.filter((a) => !a.redacted), [allAccounts]);
  // Pickers and totals use the open ones; the closed ones are only for naming
  // what already points at them.
  const openAccounts = useMemo(() => accounts.filter(isOpenAccount), [accounts]);
  const closedAccounts = useMemo(() => accounts.filter((a) => !isOpenAccount(a)), [accounts]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [householdMembers, setHouseholdMembers] = useState<HouseholdMember[]>([]);
  // The dashboard's figures, with the month they are of (undefined: the current one).
  const [analytics, setAnalytics] = useState<{ data: DashboardAnalyticsResponse; month?: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  // The profile's appearance settings from bootstrap: undefined until it has
  // answered, null when the server did not include them (then they are fetched).
  const [profilePrefs, setProfilePrefs] = useState<PreferencesResponse | null | undefined>(undefined);
  const [isHouseholdModalOpen, setIsHouseholdModalOpen] = useState(false);
  const { me } = useSession();
  const [welcomeSkipped, setWelcomeSkipped] = useState(() => {
    try {
      return sessionStorage.getItem(WELCOME_SKIPPED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [limits, setLimits] = useState<ServerLimits>(DEFAULT_LIMITS);
  const [fxRates, setFxRates] = useState<FxRates | undefined>(undefined);
  const [demoDataAvailable, setDemoDataAvailable] = useState(false);
  // Set after edits that change analytics; the dashboard refetches when next shown.
  const [isAnalyticsStale, setIsAnalyticsStale] = useState(false);
  const [analyticsAttempt, setAnalyticsAttempt] = useState(0);
  // Accounts the dashboard leaves out; read through a ref so loaders stay stable.
  const hiddenAccounts = useHiddenAccounts();
  const hiddenRef = useRef(hiddenAccounts);
  hiddenRef.current = hiddenAccounts;

  // Authentication State
  const [authStatus, setAuthStatus] = useState<AuthState>(initialAuthState);

  const { updateReady, updating, applyUpdate } = usePwaUpdate();
  const [lockBusy, setLockBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const canEdit = useCanEdit();
  // A link can still ask for a view that only editors have.
  const activeTab: NavTab = canEdit || !EDITOR_TABS.has(chosenTab) ? chosenTab : "dashboard";
  // Checking an account against a statement, which only editors can do.
  const reconciling = activeTab === "ledger" && routeParams.section === "reconcile" && canEdit;
  // The past month the dashboard is asked to show, if any.
  const month = activeTab === "dashboard" ? pastMonth(routeParams.month) : undefined;
  // Appearance settings follow the signed-in user (stored in their profile).
  usePreferencesSync(authStatus.confirmed && authStatus.authenticated && profilePrefs !== undefined, profilePrefs);
  const isLocked = !authStatus.is_loading && authStatus.auth_required && !authStatus.authenticated;

  useEffect(() => {
    if (previewSplashMs === null) return;
    const timer = window.setTimeout(() => setPreviewDone(true), previewSplashMs);
    return () => window.clearTimeout(timer);
  }, [previewSplashMs]);

  useEffect(() => {
    if (authStatus.unreachable) setSplashExited(false);
  }, [authStatus.unreachable]);

  // On the lock screen there is nothing to lose, so take a waiting update at
  // once: nobody signs in to an outdated build.
  // Not mid sign-in, though: a reload would drop it.
  useEffect(() => {
    if (updateReady && isLocked && !lockBusy) applyUpdate();
  }, [updateReady, isLocked, lockBusy, applyUpdate]);

  /**
   * Asks the server who is signed in. Only an answer decides that: an error
   * (the server starting up, a dropped connection) is retried with backoff
   * until the deadline, then reported as "not responding", never as signed out.
   */
  const checkAuth = async () => {
    setAuthStatus((prev) => (prev.unreachable ? { ...prev, unreachable: false } : prev));
    const deadline = Date.now() + startupPolicy.deadlineMs;
    // With a hint from last time, ask for the data directly: a 200 proves the
    // session as well as status would, saving a round trip. Only a refusal
    // (401, or any other answer from the server) sends us to the status check.
    let direct = readSessionHint() !== null;
    for (let attempt = 0; ; attempt++) {
      try {
        if (direct) {
          const hint = readSessionHint();
          if (hint) {
            try {
              const data = await api.getBootstrap(hiddenRef.current);
              applyBootstrap(data);
              setIsLoading(false);
              setAuthStatus({
                authenticated: true,
                auth_required: true,
                auth_mode: hint.auth_mode,
                is_loading: false,
                confirmed: true,
                unreachable: false,
              });
              return;
            } catch (err) {
              if (!(err instanceof ApiError)) throw err;
              direct = false;
            }
          } else {
            direct = false;
          }
        }
        const status = await api.auth.getStatus();
        const mode = status.auth_mode || "master_password";
        if (status.authenticated) writeSessionHint({ auth_mode: mode });
        else {
          clearSessionHint();
          if (status.auth_required) clearPersonalPrefs();
        }
        setAuthStatus({
          authenticated: status.authenticated,
          auth_required: status.auth_required,
          auth_mode: mode,
          is_loading: false,
          confirmed: true,
          unreachable: false,
        });
        if (status.authenticated || !status.auth_required) {
          loadAllData();
        }
        return;
      } catch {
        const delay = Math.min(startupPolicy.maxDelayMs, startupPolicy.baseDelayMs * 2 ** attempt);
        if (Date.now() + delay > deadline) {
          setAuthStatus((prev) => ({ ...prev, unreachable: true }));
          return;
        }
        await pause(delay);
      }
    }
  };

  const applyBootstrap = useCallback((data: BootstrapResponse) => {
    setAccounts(data.accounts);
    setCategories(data.categories);
    // The bootstrap figures are the current month's. When the address asks for
    // another one, leave what is on screen and fetch that month again instead.
    const address = parseRoute(window.location.search);
    const elsewhere = address.view === "dashboard" && pastMonth(address.params.month) !== undefined;
    if (!elsewhere) setAnalytics({ data: data.analytics });
    setHouseholdMembers(data.household_members);
    setLimits({ ...DEFAULT_LIMITS, ...data.limits });
    setFxRates(data.fx_rates);
    setDemoDataAvailable(data.demo_data_available ?? false);
    setSession(data.me, data.people, data.closed_through_year ?? null, !!data.mcp_enabled);
    setProfilePrefs((prev) => (prev === undefined ? (data.preferences ?? null) : prev));
    setIsAnalyticsStale(elsewhere);
    // A reply already on its way may predate this data: ask again.
    if (elsewhere) setAnalyticsAttempt((n) => n + 1);
    setLoadFailed(false);
  }, []);

  const loadAllData = useCallback(async () => {
    const epoch = sessionEpoch();
    try {
      applyBootstrap(await api.getBootstrap(hiddenRef.current));
    } catch (err) {
      console.error("Data load error:", err);
      // A 401 has already switched to the sign-in screen; anything else is worth saying.
      if (!(err instanceof ApiError && err.status === 401)) setLoadFailed(true);
    } finally {
      // If the session ended meanwhile, the next one is still loading.
      if (epoch === sessionEpoch()) setIsLoading(false);
    }
  }, [applyBootstrap]);

  /**
   * After a ledger edit only balances (accounts) change for the views that are
   * on screen. Categories and members are untouched, and analytics are fetched
   * lazily the next time the dashboard is shown.
   */
  const refreshAfterLedgerEdit = useCallback(
    async (scope: LedgerRefreshScope = "transactions") => {
      if (scope === "all") {
        await loadAllData();
        return;
      }
      setIsAnalyticsStale(true);
      try {
        setAccounts(await api.getAccounts());
      } catch (err) {
        console.error("Balance refresh error:", err);
      }
    },
    [loadAllData]
  );

  // A changed selection makes the figures stale; a short pause lets quick
  // chip taps settle into one request.
  const hiddenKey = hiddenAccounts.join(",");
  const [analyticsKey, setAnalyticsKey] = useState(hiddenKey);
  useEffect(() => {
    if (hiddenKey === analyticsKey) return;
    const timer = window.setTimeout(() => {
      setAnalyticsKey(hiddenKey);
      setIsAnalyticsStale(true);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [hiddenKey, analyticsKey]);

  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const analyticsOutdated = isAnalyticsStale || (analytics ? analytics.month !== month : month !== undefined);
  useEffect(() => {
    setAnalyticsError(null);
    if (activeTab !== "dashboard" || isLoading || !analyticsOutdated) return;
    let cancelled = false;
    const request = month
      ? api.getDashboardAnalytics(hiddenRef.current, month)
      : api.getDashboardAnalytics(hiddenRef.current);
    request
      .then((data) => {
        if (cancelled) return;
        setAnalytics({ data, month });
        setIsAnalyticsStale(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setAnalyticsError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
    // month and analyticsKey: a newer choice restarts the fetch and drops the older reply;
    // analyticsAttempt: Retry, or newer data, runs it again.
  }, [activeTab, isLoading, month, analyticsOutdated, analyticsKey, analyticsAttempt]);

  /**
   * The session is over, whether it expired or the person signed out: forget
   * everything of theirs, since someone else may sign in on this tab next. The
   * data counts as loading until the next person's has arrived.
   */
  const endSession = useCallback(() => {
    clearSession();
    clearSessionHint();
    setAuthStatus((prev) => ({
      ...prev,
      authenticated: false,
      auth_required: true,
      is_loading: false,
      confirmed: true,
    }));
    setAccounts([]);
    setCategories([]);
    setHouseholdMembers([]);
    setAnalytics(null);
    setFxRates(undefined);
    setDemoDataAvailable(false);
    setAnalyticsError(null);
    setIsAnalyticsStale(false);
    setProfilePrefs(undefined);
    setIsLoading(true);
    setLoadFailed(false);
    setIsHouseholdModalOpen(false);
    setSignOutError(null);
    setWelcomeSkipped(false);
    try {
      sessionStorage.removeItem(WELCOME_SKIPPED_KEY);
    } catch {
      // Private mode: nothing was stored.
    }
    clearPersonalPrefs();
    forgetTyped();
  }, []);

  useEffect(() => {
    setOnUnauthorized(endSession);
    void checkAuth();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- mount-only startup auth check; checkAuth is re-run explicitly via retry/unlock
  }, []);

  useWakeOnReturn();

  // A save lost a race with another session; bring every dataset up to date.
  useEffect(() => onWriteConflict(() => void loadAllData()), [loadAllData]);

  // Quick starter seeder for initial Canadian user demo with complete ledger history
  const handleSeedDemoData = async () => {
    try {
      setIsLoading(true);
      // Never force: that would first wipe whatever is already there.
      await api.seedDemoData(false);
      await loadAllData();
    } catch (err) {
      reportError(err, "Couldn't load the demo data. Try again in a moment.");
    } finally {
      setIsLoading(false);
    }
  };

  const handleSignOut = async () => {
    setSigningOut(true);
    try {
      await api.auth.logout();
      endSession();
      resetRoute();
    } catch (err) {
      // The session is still good, so never look signed out: say so and offer another try.
      // (A 401 means it had already ended, and has switched to the sign-in screen.)
      if (!(err instanceof ApiError && err.status === 401)) setSignOutError(errorMessage(err));
    } finally {
      setSigningOut(false);
    }
  };

  const showStartupSplash = !splashExited || authStatus.unreachable;
  const bootReady =
    !authStatus.unreachable &&
    (previewSplashMs === null || previewDone) &&
    !authStatus.is_loading &&
    authStatus.confirmed &&
    (isLocked || !isLoading);
  const splashDelayMs =
    authStatus.unreachable || previewSplashMs !== null || !hadInitialHint ? 0 : RETURNING_SPLASH_DELAY_MS;

  const [isOAuthAuthorize, setIsOAuthAuthorize] = useState(
    () => typeof window !== "undefined" && window.location.pathname === "/oauth/authorize"
  );

  let mainView: React.ReactNode = null;
  if (!authStatus.unreachable && !authStatus.is_loading) {
    if (authStatus.auth_required && !authStatus.authenticated) {
      mainView = (
        <Suspense
          fallback={
            <div className={`min-h-screen bg-canvas px-4 flex items-center justify-center gap-4 text-center ${loneText}`}>
              <Spinner />
              Loading…
            </div>
          }
        >
          <LockScreen onUnlocked={checkAuth} authMode={authStatus.auth_mode} onBusyChange={setLockBusy} />
        </Suspense>
      );
    } else if (isOAuthAuthorize) {
      mainView = (
        <Suspense
          fallback={
            <div className={`min-h-screen bg-canvas px-4 flex items-center justify-center gap-4 text-center ${loneText}`}>
              <Spinner />
              Loading…
            </div>
          }
        >
          <OAuthConsentView
            search={typeof window !== "undefined" ? window.location.search : ""}
            onCancelToApp={() => {
              navigate("dashboard", {}, { replace: true });
              setIsOAuthAuthorize(false);
            }}
          />
        </Suspense>
      );
    } else {
      mainView = (
        <AppLayout
          activeTab={activeTab}
          onTabChange={navigate}
          accounts={allAccounts.filter(isOpenAccount)}
          fxRates={fxRates}
          householdMembers={householdMembers}
          onManageHousehold={() => setIsHouseholdModalOpen(true)}
          onSignOut={authStatus.auth_required ? handleSignOut : undefined}
          updateReady={updateReady}
          updating={updating}
          onApplyUpdate={applyUpdate}
        >
          {loadFailed && !isLoading && (
            <div
              role="alert"
              className="mb-8 px-4 py-3 rounded-lg bg-warning-subtle text-base text-main flex flex-wrap items-center justify-between gap-3"
            >
              <span>Folio isn&rsquo;t responding. Some figures may be missing.</span>
              <button
                type="button"
                onClick={() => {
                  setIsLoading(true);
                  void loadAllData();
                }}
                className={secondaryButton}
              >
                Try again
              </button>
            </div>
          )}

          {!canEdit && (
            <div role="status" className="mb-8 px-4 py-3 rounded-lg bg-surface-subtle text-base text-sub">
              You have view-only access to this household. Ask an owner if you need to make changes.
            </div>
          )}

          {/* Empty State Banner if no accounts configured */}
          {accounts.length === 0 && !isLoading && !loadFailed && canEdit && activeTab !== "ingestion" && (
            <div className="mb-12 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5">
              <div>
                <div className={sectionTitle}>Welcome to Folio</div>
                <div className={sectionSub}>
                  {demoDataAvailable
                    ? "Import a bank statement to create accounts automatically, add accounts manually, or load sample Canadian data"
                    : "Import a bank statement to create accounts automatically, or add accounts manually"}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                <button
                  onClick={() => navigate("ingestion")}
                  className={`flex-1 sm:flex-none ${secondaryButton}`}
                >
                  Import statement
                </button>
                <button
                  onClick={() => navigate("accounts")}
                  className={`flex-1 sm:flex-none ${secondaryButton}`}
                >
                  Add account
                </button>
                {demoDataAvailable && (
                  <button
                    onClick={handleSeedDemoData}
                    className={`flex-1 sm:flex-none ${primaryButton}`}
                  >
                    <span>Load demo data</span>
                    <ArrowRight className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Dynamic Tab Views */}
          <ErrorBoundary key={activeTab} fallbackTitle={`Error loading ${activeTab} view`}>
            <Suspense fallback={<ViewFallback />}>
              {isLoading && !showStartupSplash && <ShellLoading />}
              {!isLoading && activeTab === "dashboard" && (
                <DashboardView
                  analytics={analytics?.data ?? null}
                  month={month}
                  figuresMonth={analytics ? analytics.month : month}
                  updating={analytics !== null && analyticsOutdated && !analyticsError}
                  onMonthChange={(next) => setRouteParams({ month: next })}
                  error={analyticsError}
                  onRetry={() => {
                    setIsAnalyticsStale(true);
                    setAnalyticsAttempt((n) => n + 1);
                  }}
                  accounts={allAccounts.filter(isOpenAccount)}
                  closedAccounts={closedAccounts}
                  fxRates={fxRates}
                  onNavigate={navigate}
                  hiddenAccountIds={hiddenAccounts}
                  onHiddenAccountsChange={setHiddenAccounts}
                />
              )}

              {!isLoading && reconciling && <ReconcileView accounts={openAccounts} onDataModified={refreshAfterLedgerEdit} />}

              {!isLoading && activeTab === "ledger" && !reconciling && (
                <LedgerWorkspace
                  accounts={openAccounts}
                  closedAccounts={closedAccounts}
                  categories={categories}
                  householdMembers={householdMembers}
                  onDataModified={refreshAfterLedgerEdit}
                  demoDataAvailable={demoDataAvailable}
                  maxUploadMb={limits.max_upload_mb}
                  readsPhotos={limits.reads_photos}
                />
              )}

              {!isLoading && activeTab === "ingestion" && (
                <IngestionWorkspace
                  accounts={openAccounts}
                  categories={categories}
                  onCommitSuccess={loadAllData}
                  maxUploadMb={limits.max_upload_mb}
                />
              )}

              {!isLoading && activeTab === "budgeting" && (
                <BudgetingView categories={categories} onCategoriesModified={loadAllData} />
              )}

              {!isLoading && activeTab === "reports" && (
                <ReportsView accounts={allAccounts} categories={categories} householdMembers={householdMembers} />
              )}

              {!isLoading && activeTab === "goals" && (
                <GoalsView
                  accounts={openAccounts}
                  closedAccounts={closedAccounts}
                  categories={categories}
                  householdMembers={householdMembers}
                  onDataModified={loadAllData}
                  onManageHousehold={() => setIsHouseholdModalOpen(true)}
                />
              )}

              {!isLoading && activeTab === "investments" && (
                <InvestmentsView
                  accounts={openAccounts}
                  onDataModified={loadAllData}
                  onImportHoldings={() => navigate("ingestion")}
                />
              )}

              {!isLoading && activeTab === "loans" && (
                <LoanAmortizationView accounts={openAccounts} onDataModified={loadAllData} />
              )}

              {!isLoading && activeTab === "rules" && (
                <RulesManagerView
                  categories={categories}
                  accounts={openAccounts}
                  closedAccounts={closedAccounts}
                  onDataModified={loadAllData}
                />
              )}

              {!isLoading && activeTab === "accounts" && (
                <AccountsManagerView
                  accounts={allAccounts}
                  fxRates={fxRates}
                  householdMembers={householdMembers}
                  onAccountsModified={loadAllData}
                  onManageHousehold={() => setIsHouseholdModalOpen(true)}
                />
              )}
            </Suspense>
          </ErrorBoundary>

          {signOutError && (
            <Dialog
              title="You're still signed in"
              description="Signing out didn't work, so this device can still open Folio."
              size="sm"
              onClose={() => setSignOutError(null)}
              footer={
                <>
                  <button type="button" onClick={() => setSignOutError(null)} className={secondaryButton}>
                    Stay signed in
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSignOut()}
                    disabled={signingOut}
                    className={`${primaryButton} disabled:opacity-60`}
                  >
                    {signingOut ? "Signing out…" : "Try again"}
                  </button>
                </>
              }
            >
              <p role="alert" className="text-base md:text-sm text-negative break-words">
                {signOutError}
              </p>
            </Dialog>
          )}

          {/* First sign-in: who are you? Asked again next session if skipped. */}
          {me?.needs_welcome && !welcomeSkipped && (
            <WelcomeDialog
              me={me}
              onSaved={() => void loadAllData()}
              onSkip={() => {
                try {
                  sessionStorage.setItem(WELCOME_SKIPPED_KEY, "1");
                } catch {
                  // Private mode: it just asks again next time.
                }
                setWelcomeSkipped(true);
              }}
            />
          )}

          {/* Household Management Modal: mounted only while open so its chunk loads on demand */}
          {isHouseholdModalOpen && (
            <Suspense fallback={null}>
              <HouseholdModal
                isOpen={isHouseholdModalOpen}
                onClose={() => setIsHouseholdModalOpen(false)}
                members={householdMembers}
                onMembersModified={loadAllData}
              />
            </Suspense>
          )}

          {/* While the first data loads, the splash and ShellLoading already say so. */}
          <NotificationRegion>{!isLoading && !showStartupSplash && <ServerNotice />}</NotificationRegion>
        </AppLayout>
      );
    }
  }

  return (
    <>
      {mainView}
      {showStartupSplash && (
        <StartupSplash
          ready={bootReady}
          unreachable={authStatus.unreachable}
          delayShowMs={splashDelayMs}
          onRetry={() => void checkAuth()}
          onExited={() => setSplashExited(true)}
        />
      )}
    </>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <AppContent />
    </ThemeProvider>
  );
}

export default App;
