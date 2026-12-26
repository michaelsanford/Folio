import React from "react";
import type { ComparisonMeasure, ComparisonResponse } from "../../types";
import { formatPercent } from "../../utils/format";
import { SourceLink } from "./SourceLink";

const Measure: React.FC<{
  label: string;
  measure: ComparisonMeasure;
  /** Whose the published figure is. */
  against: string;
  /** Said instead of a figure when there is none. */
  missing: string;
  note: string;
}> = ({ label, measure, against, missing, note }) => (
  <div className="min-w-0">
    <h3 className="text-sm text-sub break-words">{label}</h3>
    {measure.yours === null ? (
      <p className="mt-1 text-base text-main break-words">{missing}</p>
    ) : (
      <p className="mt-1 text-3xl font-semibold text-main">
        <span className="sr-only">You: </span>
        {formatPercent(measure.yours, { digits: 0 })}
      </p>
    )}
    <p className="mt-1 text-base md:text-sm text-main break-words">
      {against}: {formatPercent(measure.typical)}
    </p>
    <p className="mt-1 text-sm text-sub break-words">
      {note} <SourceLink source={measure.source} />
    </p>
  </div>
);

/** Two shares next to published ones: debt against what is owned, and saving. */
export const Measures: React.FC<{ comparison: ComparisonResponse }> = ({ comparison }) => {
  const months = comparison.saving_rate_months;
  const period = months === 1 ? "your last full month" : `your last ${months} full months`;
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-16 gap-y-8">
      <Measure
        label="Debt as a share of what you own"
        measure={comparison.debt_share}
        against="Your age group across Canada"
        missing="Nothing to work it out from yet"
        note="Everything you owe today, divided by everything you own."
      />
      <Measure
        label="Saving rate"
        measure={comparison.saving_rate}
        against="All households in Canada"
        missing="Needs a full month of income and spending"
        note={
          months > 0
            ? `Over ${period}. Mortgage principal counts as saving here.`
            : "Mortgage principal counts as saving here."
        }
      />
    </div>
  );
};
