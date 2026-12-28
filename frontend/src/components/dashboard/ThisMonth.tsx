import React from "react";
import { Stat, Stats } from "../common/Stat";
import { formatPercent } from "../../utils/format";
import type { CashFlowSummary } from "../../types";
import { section, sectionHeader, sectionTitle } from "../common/ui";
import { ChangeLine } from "./ChangeLine";
import { monthName } from "./month";
import { RouteLink } from "../common/RouteLink";
import { monthParams, reportParams } from "./links";

const tile = "flex flex-col items-end gap-1";
const tileLink =
  "min-h-11 md:min-h-8 inline-flex items-center text-right text-sm text-accent-subtle underline underline-offset-4 break-words";

interface ThisMonthProps {
  cashFlow: CashFlowSummary;
  /** The past month the figures are of; `undefined` for the current one. */
  month?: string;
  /** The one account the figures are of, when the filter leaves only one. */
  account?: string;
  /** The month switcher, beside the heading. */
  switcher?: React.ReactNode;
  /** What is being loaded or went wrong, above the figures. */
  notice?: React.ReactNode;
  busy?: boolean;
}

/**
 * Income, expenses and net savings for one month. The current month is compared
 * with the same days of the month before, a past one with all of it.
 */
export const ThisMonth: React.FC<ThisMonthProps> = ({
  cashFlow,
  month,
  account,
  switcher,
  notice,
  busy = false,
}) => {
  const pastName = month ? monthName(month) : undefined;
  // Absent on a server that doesn't work out the earlier period.
  const previous = cashFlow.previous ?? null;
  return (
    <section className={section} aria-labelledby="this-month">
      <div className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 ${sectionHeader}`}>
        <h2 id="this-month" className={sectionTitle}>
          {pastName ?? "This month"}
        </h2>
        {switcher}
      </div>
      {notice}
      <div aria-busy={busy}>
        <Stats className="text-main">
          <div className={tile}>
            <Stat label="Income" value={cashFlow.total_income} caption="Everything that came in" />
            {previous && (
              <ChangeLine
                label="Income"
                current={cashFlow.total_income}
                previous={previous.total_income}
                period={previous}
                month={pastName}
                goodWhen="up"
              />
            )}
            <RouteLink view="reports" params={reportParams("income", month, account)} className={tileLink}>
              See income by category
            </RouteLink>
          </div>
          <div className={tile}>
            <Stat label="Expenses" value={cashFlow.total_expenses} caption="Fixed and variable" />
            {previous && (
              <ChangeLine
                label="Expenses"
                current={cashFlow.total_expenses}
                previous={previous.total_expenses}
                period={previous}
                month={pastName}
                goodWhen="down"
              />
            )}
            <RouteLink view="reports" params={reportParams("expense", month, account)} className={tileLink}>
              See expenses by category
            </RouteLink>
          </div>
          <div className={tile}>
            <Stat
              label="Net savings"
              value={cashFlow.net_savings}
              signed
              caption={<span className="tabular-nums">{formatPercent(cashFlow.savings_rate)} of income</span>}
            />
            {previous && (
              <ChangeLine
                label="Net savings"
                current={cashFlow.net_savings}
                previous={previous.net_savings}
                period={previous}
                month={pastName}
                goodWhen="up"
                showPercentage={false}
              />
            )}
            <RouteLink view="ledger" params={monthParams(month, account)} className={tileLink}>
              See the month's transactions
            </RouteLink>
          </div>
        </Stats>
      </div>
    </section>
  );
};
