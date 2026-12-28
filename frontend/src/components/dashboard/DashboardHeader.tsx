import React from "react";
import { Figures } from "../common/Figures";
import { Money } from "../common/Money";
import { formatDate, joinNaturally, todayIsoDate } from "../../utils/format";
import { monthName } from "./month";
import { NetWorthChangeLine } from "./NetWorthChangeLine";
import type { Account, DashboardAnalyticsResponse } from "../../types";

interface DashboardHeaderProps {
  analytics: DashboardAnalyticsResponse;
  accounts: Account[];
  /** Includes closed ones, to name them in the change line. */
  namedAccounts?: Account[];
  hiddenCount: number;
  onHiddenAccountsChange?: (ids: string[]) => void;
  /** Another month's figures are on the page: everything here is still today's. */
  elsewhere?: boolean;
}

/** The month (or today's date), and where net worth stands today. */
export const DashboardHeader: React.FC<DashboardHeaderProps> = ({
  analytics,
  accounts,
  namedAccounts = accounts,
  hiddenCount,
  onHiddenAccountsChange,
  elsewhere = false,
}) => {
  const unconverted = analytics.unconverted_currencies ?? [];
  // A month here would read as the one the figures below are of, so give the day instead.
  const dateTitle = elsewhere ? `Today is ${formatDate(todayIsoDate(), "long")}` : monthName();

  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main">Dashboard</h1>
        <p className="mt-1 text-sm text-sub">
          {dateTitle}
          {" · "}
          {hiddenCount === 0 ? (
            "Household overview"
          ) : (
            <>
              <span className="tabular-nums">
                {accounts.length - hiddenCount} of {accounts.length}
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
        <div className="text-sm text-sub">{elsewhere ? "Net worth today" : "Net worth"}</div>
        <Money value={analytics.current_net_worth} size="hero" className="block mt-1" />
        {analytics.net_worth_change && (
          <NetWorthChangeLine change={analytics.net_worth_change} accounts={namedAccounts} elsewhere={elsewhere} />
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
