import React from "react";
import type { ReportResponse } from "../../types";
import { formatNumber } from "../../utils/format";
import { Money } from "../common/Money";
import { Stat, Stats } from "../common/Stat";
import { ChangeText } from "./ChangeText";
import { dateRange, kindNoun, reportChange } from "./reportText";

/** The dates in words, the total, and how it moved. */
export const ReportSummary: React.FC<{ report: ReportResponse }> = ({ report }) => {
  const { kind, currency, total, previous_total: previous, previous_start: from, previous_end: to } = report;
  const compared = from !== null && to !== null;
  const nothingEarlier = compared && report.previous_has_records === false;
  const count = report.transaction_count;
  const change = compared && !nothingEarlier && previous !== null ? reportChange(total, previous, kind, currency) : null;

  return (
    <section aria-labelledby="report-total" className="min-w-0 space-y-3">
      <h2 id="report-total" className="sr-only">
        Totals
      </h2>
      <p className="text-sm text-sub break-words">
        Showing {dateRange(report.start, report.end)}.
        {compared && !nothingEarlier && ` Compared with ${dateRange(from, to)}.`}
      </p>
      <Stats className="text-main">
        <Stat
          label={`Total ${kindNoun(kind)}`}
          caption={`${formatNumber(count)} ${count === 1 ? "transaction" : "transactions"}`}
        >
          <Money value={total} currency={currency} size="l" />
        </Stat>
        {change && (
          <>
            <Stat label="Compared dates">
              <Money value={previous!} currency={currency} size="l" />
            </Stat>
            <Stat label="Change">
              <span className="text-lg">
                <ChangeText change={change} />
              </span>
            </Stat>
          </>
        )}
      </Stats>
      {total < 0 && (
        <p className="text-sm text-sub break-words">
          {kind === "expense"
            ? "Refunds were more than spending, so the total is below zero."
            : "Money taken back was more than income, so the total is below zero."}
        </p>
      )}
      {nothingEarlier && <p className="text-sm text-sub break-words">Nothing recorded from {dateRange(from, to)}.</p>}
    </section>
  );
};
