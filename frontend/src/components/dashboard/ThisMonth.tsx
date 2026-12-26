import React from "react";
import { Stat, Stats } from "../common/Stat";
import { formatPercent } from "../../utils/format";
import type { CashFlowSummary } from "../../types";
import { section, sectionHeader, sectionTitle } from "../common/ui";
import { ChangeLine } from "./ChangeLine";

const tile = "flex flex-col items-end gap-1";

/** Income, expenses and net savings this month, each next to the same days last month. */
export const ThisMonth: React.FC<{ cashFlow: CashFlowSummary }> = ({ cashFlow }) => {
  // Absent on a server that doesn't work out the earlier period.
  const previous = cashFlow.previous ?? null;
  return (
    <section className={section} aria-labelledby="this-month">
      <h2 id="this-month" className={`${sectionTitle} ${sectionHeader}`}>
        This month
      </h2>
      <Stats className="text-main">
        <div className={tile}>
          <Stat label="Income" value={cashFlow.total_income} caption="Everything that came in" />
          {previous && (
            <ChangeLine
              label="Income"
              current={cashFlow.total_income}
              previous={previous.total_income}
              period={previous}
              goodWhen="up"
            />
          )}
        </div>
        <div className={tile}>
          <Stat label="Expenses" value={cashFlow.total_expenses} caption="Fixed and variable" />
          {previous && (
            <ChangeLine
              label="Expenses"
              current={cashFlow.total_expenses}
              previous={previous.total_expenses}
              period={previous}
              goodWhen="down"
            />
          )}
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
              goodWhen="up"
              showPercentage={false}
            />
          )}
        </div>
      </Stats>
    </section>
  );
};
