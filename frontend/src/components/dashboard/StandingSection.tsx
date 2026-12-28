import React, { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { api } from "../../services/api";
import { AGE_GROUP_PHRASES, REGION_LABELS } from "../../constants/comparison";
import type { Account, ComparisonResponse, DashboardAnalyticsResponse } from "../../types";
import { ageGroupFor, regionFor, useAboutMe } from "../../utils/aboutMe";
import { openProfile } from "../../utils/profileDialog";
import { secondaryButton, section, sectionHeader, sectionSub, sectionTitle } from "../common/ui";
import { Comparison } from "../standing/Comparison";
import { StandingGoals } from "../standing/StandingGoals";
import { textButton } from "../standing/styles";
import { useFresh } from "../standing/useFresh";
import type { Navigate } from "../../utils/route";

export interface StandingSectionProps {
  analytics: DashboardAnalyticsResponse;
  accounts: Account[];
  /** How many accounts the dashboard's filter leaves out; the comparison pauses unless 0. */
  hiddenCount: number;
  onNavigate: Navigate;
  /** The net worth line chart, behind "Show history". */
  history: React.ReactNode;
}

/** "families aged 35 to 44 in Ontario": who the figures shown are of. */
const groupText = ({ age_group, region, family_type }: ComparisonResponse) =>
  `${family_type === "person" ? "people on their own" : "families"} ${AGE_GROUP_PHRASES[age_group]} in ${REGION_LABELS[region]}`;

/** "Where you stand": the household next to typical Canadian families, and its goals. */
export const StandingSection: React.FC<StandingSectionProps> = ({ analytics, hiddenCount, onNavigate, history }) => {
  const uid = useId();
  const about = useAboutMe();
  const [showHistory, setShowHistory] = useState(false);
  const { birth_year: birthYear } = about;
  const paused = hiddenCount > 0;

  // The age group is asked for, never the birth year.
  const group =
    birthYear === undefined
      ? null
      : {
          age_group: ageGroupFor(birthYear, new Date().getFullYear()),
          region: regionFor(about),
          family_type: about.family_type ?? ("family" as const),
        };
  const key = group ? `${group.age_group}|${group.region}|${group.family_type}` : "";
  const {
    data: comparison,
    key: shownKey,
    error,
    loading,
    retry,
  } = useFresh(group && !paused ? () => api.getComparison(group) : null, key, analytics);
  const shown = group && !paused ? comparison : null;

  return (
    <section aria-labelledby={`${uid}-title`} className={section}>
      <div className={sectionHeader}>
        <h2 id={`${uid}-title`} className={sectionTitle}>
          Where you stand
        </h2>
        {shown && <p className={`${sectionSub} break-words`}>Compared with {groupText(shown)}</p>}
        {group && !paused && (
          <button type="button" onClick={() => openProfile("about")} className={`${textButton} md:mt-1`}>
            Change who you're compared with
          </button>
        )}
      </div>

      <div className="flex flex-col gap-12">
        {birthYear === undefined ? (
          <div>
            <p className="text-base text-main break-words">
              Add your birth year to see how your savings, home and debts compare with typical Canadian families your age.
              Only you can see it.
            </p>
            <button type="button" onClick={() => openProfile("about")} className={`${secondaryButton} mt-2 -ml-4`}>
              Add your birth year
            </button>
          </div>
        ) : paused ? (
          <p role="status" className="text-base text-main break-words">
            The comparison is paused because {hiddenCount === 1 ? "1 account is" : `${hiddenCount} accounts are`} left out
            of the dashboard, and part of your money next to a family's whole would mislead. Choose Show all at the top of
            the dashboard to bring it back.
          </p>
        ) : (
          <div>
            {error && (
              <div role="alert" className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-base md:text-sm text-main">
                <span className="min-w-0 break-words">
                  {shown ? "Couldn't update the comparison, so it may be out of date." : "Couldn't load the comparison."}{" "}
                  {error}
                </span>
                <button type="button" onClick={retry} className={secondaryButton}>
                  Retry
                </button>
              </div>
            )}
            {shown ? (
              <div
                aria-busy={loading}
                className={`transition-opacity motion-reduce:transition-none ${loading && shownKey !== key ? "opacity-60" : ""}`}
              >
                <Comparison
                  comparison={shown}
                  about={{ ...about, birth_year: birthYear }}
                  onNavigate={onNavigate}
                />
              </div>
            ) : (
              !error && (
                <p role="status" className="min-h-96 text-base text-sub">
                  Loading the comparison…
                </p>
              )
            )}
          </div>
        )}

        <StandingGoals analytics={analytics} cashMonths={shown?.cash_months ?? null} onNavigate={onNavigate} />

        <div>
          <button
            type="button"
            aria-expanded={showHistory}
            aria-controls={showHistory ? `${uid}-history` : undefined}
            onClick={() => setShowHistory((open) => !open)}
            className={`${secondaryButton} -ml-4`}
          >
            {showHistory ? "Hide history" : "Show history"}
            <ChevronDown
              className={`w-4 h-4 transition-transform motion-reduce:transition-none ${showHistory ? "rotate-180" : ""}`}
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </button>
          {showHistory && (
            <div id={`${uid}-history`} className="mt-4 min-w-0">
              {history}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
