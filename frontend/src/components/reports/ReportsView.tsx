import React, { useEffect } from "react";
import type { Account, Category, HouseholdMember } from "../../types";
import { joinNaturally } from "../../utils/format";
import { setRouteParams, useRoute } from "../../utils/route";
import { loneText, pageStack, secondaryButton } from "../common/ui";
import { useTags } from "../tags/useTags";
import { ReportControls } from "./ReportControls";
import { ReportGroups } from "./ReportGroups";
import { NO_REPORT_FILTERS, readReport, toQuery, type Known, type RangeId } from "./reportParams";
import { ReportSummary } from "./ReportSummary";
import { dateRange, kindNoun } from "./reportText";
import { ReportTrend } from "./ReportTrend";
import { useReport } from "./useReport";

export interface ReportsViewProps {
  /** Every account the person can see, closed ones included. */
  accounts: Account[];
  categories: Category[];
  householdMembers?: HouseholdMember[];
}

/** Other dates to try when there is nothing in these. */
const OTHER_DATES: { range: RangeId; label: string }[] = [
  { range: "last-year", label: "Show last year" },
  { range: "last-12-months", label: "Show last 12 months" },
];

export const ReportsView: React.FC<ReportsViewProps> = ({ accounts, categories, householdMembers = [] }) => {
  const { params } = useRoute();
  const { tags, error: tagsError } = useTags();
  const known: Known = { accounts, categories, householdMembers, tags };
  const view = readReport(params, known);
  // A tag in the address can't be checked until the list is in.
  const waiting = Boolean(params.tag) && tags === null && !tagsError;
  const query = toQuery(view);
  const { report, answered, error, loading, retry } = useReport(waiting ? null : query);

  useEffect(() => {
    const previous = document.title;
    document.title = "Reports · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const filtered = Boolean(view.account || view.category || view.person || view.tag);
  const empty = report !== null && report.transaction_count === 0 && report.groups.length === 0 && !report.other;

  return (
    <div className={pageStack}>
      <header className="min-w-0 space-y-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-semibold text-main">Reports</h1>
          <p className="text-sm text-sub mt-1 break-words">
            See where money went or came from, and how that compares with another time.
          </p>
        </div>
        <ReportControls view={view} known={known} />
      </header>

      {!query && (
        <p role="status" className="text-base text-negative break-words">
          The From date is after the To date, so there is nothing to show.
        </p>
      )}

      {error && (
        <div
          role="alert"
          className="px-4 py-3 rounded-lg bg-negative-subtle text-base text-negative flex flex-wrap items-center justify-between gap-3"
        >
          <span className="min-w-0 break-words">Couldn't load the report. {error}</span>
          <button type="button" onClick={retry} className={secondaryButton}>
            Retry
          </button>
        </div>
      )}

      {/* Always present, so screen readers hear it change. */}
      <p role="status" className={report || !(loading || waiting) ? "sr-only" : `${loneText} text-center`}>
        {loading || waiting ? (report ? "Updating the report…" : "Loading the report…") : report ? "Report ready." : ""}
      </p>

      {report && answered && (
        <div aria-busy={loading} className={`${pageStack} ${loading ? "opacity-60" : ""}`}>
          {empty ? (
            <div className="text-center space-y-3 break-words">
              <p className={loneText}>
                No {kindNoun(report.kind)} recorded from {dateRange(report.start, report.end)}.
              </p>
              <p className="text-sm text-sub">Try other dates{filtered ? " or clear the filters" : ""}.</p>
              <div className="flex flex-wrap justify-center gap-2">
                {OTHER_DATES.filter((d) => d.range !== view.range).map((d) => (
                  <button
                    key={d.range}
                    type="button"
                    onClick={() => setRouteParams({ range: d.range, from: "", to: "" })}
                    className={secondaryButton}
                  >
                    {d.label}
                  </button>
                ))}
                {filtered && (
                  <button type="button" onClick={() => setRouteParams(NO_REPORT_FILTERS)} className={secondaryButton}>
                    Clear filters
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              <ReportSummary report={report} />
              <ReportTrend report={report} />
              <ReportGroups
                key={JSON.stringify(answered)}
                report={report}
                query={answered}
                householdMembers={householdMembers}
              />
            </>
          )}
          <footer className="space-y-1 text-sm text-sub break-words">
            {report.unconverted_currencies.length > 0 && (
              <p>Not included: {joinNaturally(report.unconverted_currencies)} (no exchange rate yet).</p>
            )}
            <p>Covers accounts you can see in detail. Transfers between accounts are left out.</p>
          </footer>
        </div>
      )}
    </div>
  );
};
