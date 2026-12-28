import React, { useEffect, useRef, useState } from "react";
import { useCanEdit } from "../../hooks/useSession";
import { todayIsoDate } from "../../utils/format";
import type { Account, DashboardAnalyticsResponse, FxRates } from "../../types";
import { loneText, pageStack, primaryButton, secondaryButton, sectionTitle } from "../common/ui";
import { AccountFilterBar } from "./AccountFilterBar";
import { AccountsSection } from "./AccountsSection";
import { CashFlowSection } from "./CashFlowSection";
import { DashboardHeader } from "./DashboardHeader";
import { NetWorthHistory } from "./NetWorthHistory";
import { StandingSection } from "./StandingSection";
import { ThisMonth } from "./ThisMonth";
import { TopCategories } from "./TopCategories";
import { MonthSwitcher, type MonthButton } from "./MonthSwitcher";
import { monthName } from "./month";
import { NeedsAttention } from "./NeedsAttention";
import { useAttention } from "./useAttention";
import type { Navigate } from "../../utils/route";

interface DashboardViewProps {
  analytics: DashboardAnalyticsResponse | null;
  accounts: Account[];
  /** Left out of lists and totals, but part of the past. */
  closedAccounts?: Account[];
  /** Household currency per unit of each currency, to draw foreign accounts to scale. */
  fxRates?: FxRates;
  onNavigate: Navigate;
  /** Accounts left out of every figure (persisted as a preference). */
  hiddenAccountIds?: readonly string[];
  onHiddenAccountsChange?: (ids: string[]) => void;
  /** The past month chosen; `undefined` for the current one. */
  month?: string;
  /** The month `analytics` is of, which trails `month` while the new one loads. */
  figuresMonth?: string;
  /** The figures on screen are about to be replaced. */
  updating?: boolean;
  /** Without it there is no month switcher. */
  onMonthChange?: (month: string | undefined) => void;
  /** Why the figures could not be loaded; shown with a Retry button. */
  error?: string | null;
  onRetry?: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  analytics,
  accounts,
  closedAccounts = [],
  fxRates,
  onNavigate,
  hiddenAccountIds = [],
  onHiddenAccountsChange,
  month,
  figuresMonth,
  updating = false,
  onMonthChange,
  error = null,
  onRetry,
}) => {
  const pressed = useRef<MonthButton | null>(null);
  const switcher = onMonthChange && <MonthSwitcher month={month} onChange={onMonthChange} pressedRef={pressed} />;
  useEffect(() => {
    const previous = document.title;
    document.title = "Dashboard · Folio";
    return () => {
      document.title = previous;
    };
  }, []);
  const canEdit = useCanEdit();
  const hidden = new Set(hiddenAccountIds);
  const hiddenCount = accounts.filter((a) => hidden.has(a.id)).length;
  // Links from the figures carry the account along when the filter leaves only one.
  const shownAccounts = accounts.filter((a) => !hidden.has(a.id));
  // A closed account still counts in the months before it closed.
  const countedMonth = figuresMonth || todayIsoDate().slice(0, 7);
  const closedCounted = closedAccounts.some(
    (a) => !hidden.has(a.id) && (!a.closed_on || a.closed_on.slice(0, 7) >= countedMonth),
  );
  const onlyAccount =
    hiddenCount > 0 && !closedCounted && shownAccounts.length === 1 && !shownAccounts[0].redacted ? shownAccounts[0].id : undefined;

  // New figures for the same month and accounts mean the data changed; a change
  // of month or filter doesn't, and what needs attention depends on neither.
  const [dataVersion, setDataVersion] = useState(0);
  const hiddenKey = hiddenAccountIds.join(",");
  const figures = useRef({ analytics, figuresMonth, hiddenKey });
  useEffect(() => {
    const before = figures.current;
    if (analytics === before.analytics) return;
    figures.current = { analytics, figuresMonth, hiddenKey };
    if (before.analytics && analytics && before.figuresMonth === figuresMonth && before.hiddenKey === hiddenKey) {
      setDataVersion((v) => v + 1);
    }
  }, [analytics, figuresMonth, hiddenKey]);
  // Asked for here, while the figures may still be loading, so it is in place when they are.
  const attention = useAttention(dataVersion);

  if (!analytics && error) {
    return (
      <div className={`max-w-[1440px] mx-auto ${pageStack}`}>
        <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main">Dashboard</h1>
        {switcher}
        <div role="alert" className="px-4 py-12 text-center">
          <div className={sectionTitle}>Couldn't load the dashboard</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto break-words">{error}</p>
          {onRetry && (
            <div className="mt-6">
              <button type="button" onClick={onRetry} className={secondaryButton}>
                Retry
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!analytics) {
    return (
      <div className={`max-w-[1440px] mx-auto ${pageStack}`}>
        <h1 className="sr-only">Dashboard</h1>
        {switcher}
        <div role="status" aria-busy="true" className={`flex items-center justify-center h-64 ${loneText}`}>
          <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)] mr-3"></div>
          Loading dashboard
        </div>
      </div>
    );
  }

  // With everything closed there is still a history to show.
  const noAccounts = accounts.length === 0 && closedAccounts.length === 0;
  // Past figures can name an account that has since been closed.
  const namedAccounts = [...accounts, ...closedAccounts];
  const allHidden = accounts.length > 0 && hiddenCount === accounts.length;

  const elsewhere = Boolean(month || figuresMonth);
  const stillShown = `The figures below are still for ${monthName(figuresMonth)}.`;
  const loading = !error && (updating || month !== figuresMonth);
  const notice = onMonthChange && (
    <>
      {error && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-base md:text-sm text-main">
          <span className="min-w-0 break-words">
            {month === figuresMonth
              ? "Couldn't update these figures, so they may be out of date."
              : `Couldn't load ${monthName(month)}. ${stillShown}`}{" "}
            {error}
          </span>
          {onRetry && (
            <button
              type="button"
              onClick={(event) => {
                // The alert goes away: hand the focus to the switcher.
                event.currentTarget
                  .closest("section")
                  ?.querySelector<HTMLButtonElement>('[aria-label="Previous month"]')
                  ?.focus();
                onRetry();
              }}
              className={secondaryButton}
            >
              Retry
            </button>
          )}
        </div>
      )}
      {/* Always present, so a screen reader hears it change. */}
      <p role="status" className="mb-2 min-h-5 text-sm text-sub break-words">
        {loading ? (
          month === figuresMonth ? (
            "Updating these figures…"
          ) : (
            `Loading ${monthName(month)}. ${stillShown}`
          )
        ) : (
          !error && <span className="sr-only">Showing {monthName(month)}</span>
        )}
      </p>
    </>
  );

  return (
    <div className={`max-w-[1440px] mx-auto ${pageStack}`}>
      <DashboardHeader
        analytics={analytics}
        accounts={accounts}
        namedAccounts={namedAccounts}
        hiddenCount={hiddenCount}
        onHiddenAccountsChange={onHiddenAccountsChange}
        elsewhere={elsewhere}
      />

      {onHiddenAccountsChange && (
        <AccountFilterBar
          accounts={accounts}
          closedAccounts={closedAccounts}
          hiddenAccountIds={hiddenAccountIds}
          onHiddenAccountsChange={onHiddenAccountsChange}
        />
      )}

      <NeedsAttention attention={attention} budgetMonth={elsewhere ? monthName() : undefined} />

      {noAccounts && (
        <div className="px-4 py-16 text-center">
          <div className={sectionTitle}>No accounts yet</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto">
            {canEdit
              ? "Add an account or import a statement and your net worth, cash flow and spending will appear here."
              : "Net worth, cash flow and spending will appear here once there are accounts you can see."}
          </p>
          {canEdit && (
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <button type="button" onClick={() => onNavigate("accounts")} className={primaryButton}>
                Add an account
              </button>
              <button type="button" onClick={() => onNavigate("ingestion")} className={secondaryButton}>
                Import statements
              </button>
            </div>
          )}
        </div>
      )}

      {allHidden && (
        <div className="px-4 py-16 text-center">
          <div className={sectionTitle}>Every account is hidden</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto">
            The filter above leaves out all {accounts.length} accounts, so there is nothing to total.
          </p>
          {onHiddenAccountsChange && (
            <div className="mt-6">
              <button type="button" onClick={() => onHiddenAccountsChange([])} className={secondaryButton}>
                Show all accounts
              </button>
            </div>
          )}
        </div>
      )}

      {!noAccounts && !allHidden && (
        <>
          {hiddenCount > 0 && !onlyAccount && (
            <p className="-mb-6 md:-mb-10 text-sm text-sub break-words">
              Links to transactions and reports include the accounts the filter leaves out.
            </p>
          )}
          <ThisMonth
            account={onlyAccount}
            cashFlow={analytics.monthly_cash_flow}
            month={figuresMonth}
            switcher={switcher}
            notice={notice}
            busy={loading}
          />
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-12 lg:gap-16">
            <CashFlowSection
              analytics={analytics}
              month={figuresMonth}
              account={onlyAccount}
              onNavigate={onNavigate}
              className="lg:col-span-2"
            />
            <TopCategories categories={analytics.category_spending} month={figuresMonth} account={onlyAccount} />
          </div>
          <StandingSection
            analytics={analytics}
            accounts={accounts}
            hiddenCount={hiddenCount}
            onNavigate={onNavigate}
            history={<NetWorthHistory analytics={analytics} accounts={namedAccounts} />}
          />
          <AccountsSection
            accounts={accounts}
            hiddenAccountIds={hiddenAccountIds}
            fxRates={fxRates}
            onNavigate={onNavigate}
          />
        </>
      )}
    </div>
  );
};
