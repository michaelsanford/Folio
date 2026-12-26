import React from "react";
import { Figures } from "../common/Figures";
import { Money } from "../common/Money";
import { getDateLocale, joinNaturally } from "../../utils/format";
import type { DashboardAnalyticsResponse } from "../../types";

interface DashboardHeaderProps {
  analytics: DashboardAnalyticsResponse;
  accountCount: number;
  hiddenCount: number;
  onHiddenAccountsChange?: (ids: string[]) => void;
}

/** The month, and where net worth stands today. */
export const DashboardHeader: React.FC<DashboardHeaderProps> = ({
  analytics,
  accountCount,
  hiddenCount,
  onHiddenAccountsChange,
}) => {
  const unconverted = analytics.unconverted_currencies ?? [];
  const monthTitle = new Date().toLocaleDateString(getDateLocale(), { month: "long", year: "numeric" });
  const history = analytics.net_worth_history;
  const thisMonth = history[history.length - 1]?.net_worth ?? null;
  const lastMonth = history[history.length - 2]?.net_worth ?? null;
  const monthChange = thisMonth !== null && lastMonth !== null ? thisMonth - lastMonth : null;

  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main">Dashboard</h1>
        <p className="mt-1 text-sm text-sub">
          {monthTitle}
          {" · "}
          {hiddenCount === 0 ? (
            "Household overview"
          ) : (
            <>
              <span className="tabular-nums">
                {accountCount - hiddenCount} of {accountCount}
              </span>{" "}
              accounts
              {onHiddenAccountsChange && (
                <>
                  {" · "}
                  <button
                    type="button"
                    onClick={() => onHiddenAccountsChange([])}
                    className="text-accent-subtle hover:underline underline-offset-4 cursor-pointer"
                  >
                    Show all
                  </button>
                </>
              )}
            </>
          )}
        </p>
      </div>
      <div className="min-w-0 text-main">
        <div className="text-sm text-sub">Net worth</div>
        <Money value={analytics.current_net_worth} size="hero" className="block mt-1" />
        {monthChange !== null && (
          <div className="mt-2 text-sm text-sub">
            <Money value={monthChange} signed cents={false} /> vs last month
          </div>
        )}
        <Figures
          className="mt-2"
          cents={false}
          items={[
            { label: "Assets", value: analytics.total_assets },
            { label: "Debt", value: analytics.total_liabilities, tone: "plain" },
          ]}
        />
        {unconverted.length > 0 && (
          <p className="mt-2 text-sm text-sub break-words">
            Not included: balances in {joinNaturally(unconverted)} (no exchange rate yet).
          </p>
        )}
      </div>
    </header>
  );
};
