import React from "react";
import type { ComparisonRow } from "../../types";
import { formatPercent } from "../../utils/format";
import { Money } from "../common/Money";

const LABELS: Record<ComparisonRow["key"], string> = {
  net_worth: "Net worth",
  home: "Home",
  mortgage: "Mortgage",
  rrsp: "RRSP",
  tfsa: "TFSA",
  cash: "Cash",
};

const barSwatch = <span aria-hidden="true" className="inline-block w-4 h-2 rounded-r-sm bg-accent-main" />;
const markerSwatch = <span aria-hidden="true" className="inline-block w-[3px] h-4 bg-[var(--text-primary)]" />;

/** Your amount as a bar, the typical one as a marker. The amounts beside it say the same, so it is decoration to a screen reader. */
const Bar: React.FC<{ yours: number; typical: number }> = ({ yours, typical }) => {
  // A little room past the larger one, so its end is not the edge of the track.
  const max = Math.max(yours, typical) * 1.05;
  const at = (value: number) => (max > 0 ? `${Math.max(0, (value / max) * 100)}%` : "0%");
  return (
    <div aria-hidden="true" data-testid="comparison-bar" className="relative h-3 rounded-r-sm bg-surface-subtle">
      <div
        className="h-full rounded-r-sm bg-accent-main transition-[width] duration-500 motion-reduce:transition-none"
        style={{ width: at(yours) }}
      />
      <div
        className="absolute -inset-y-1 w-[3px] bg-[var(--text-primary)] shadow-[0_0_0_2px_var(--bg-canvas)]"
        style={{ left: at(typical) }}
      />
    </div>
  );
};

/** A figure with its word; the word gives way to the column heading where there is one. */
const Amount: React.FC<{ word: string; children: React.ReactNode }> = ({ word, children }) => (
  <span className="min-w-0 text-base text-main @2xl:text-right">
    <span className="text-sm text-sub @2xl:sr-only">{word} </span>
    {children}
  </span>
);

const COLUMNS =
  "@2xl:grid @2xl:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_7.5rem_7.5rem] @2xl:items-center @2xl:gap-x-6";

/** One row per figure: yours next to the typical one. Neutral on purpose: more is not always better. */
export const ComparisonRows: React.FC<{ rows: ComparisonRow[]; pensionNotCounted: boolean }> = ({
  rows,
  pensionNotCounted,
}) => (
  <div className="@container">
    {/* The key; where there is room it also heads the two columns of amounts. */}
    <div aria-hidden="true" className={`flex flex-wrap gap-x-6 gap-y-1 mb-4 text-sm text-sub ${COLUMNS}`}>
      <span className="inline-flex items-center gap-2 @2xl:col-start-3 @2xl:justify-self-end">{barSwatch} You</span>
      <span className="inline-flex items-center gap-2 @2xl:justify-self-end">{markerSwatch} Typical</span>
      <span className="@2xl:row-start-1 @2xl:col-start-2">Each row has its own scale</span>
    </div>
    <ul aria-label="You next to typical families" className="flex flex-col gap-6 @2xl:gap-5">
      {rows.map((row) => {
        const notes = [
          row.key === "net_worth" && pensionNotCounted
            ? "Your pension isn't counted, so your real figure is higher."
            : null,
          row.key !== "net_worth" && row.holders_percentage !== null
            ? `${formatPercent(row.holders_percentage, { digits: 0 })} of these families have one.`
            : null,
          row.key === "rrsp" ? "RRIFs, LIRAs and LIFs count here too." : null,
          row.less_reliable ? "Less reliable: the survey says to use this typical figure with caution." : null,
          row.typical === null ? "The survey has no typical figure for this group." : null,
        ].filter(Boolean);
        return (
          <li key={row.key} className={`flex flex-col gap-2 ${COLUMNS}`}>
            <span className="text-base font-semibold text-main break-words">{LABELS[row.key]}</span>
            {row.typical === null ? <span className="hidden @2xl:block" /> : <Bar yours={row.yours} typical={row.typical} />}
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 @2xl:contents">
              <Amount word="You">
                {/* A negative figure keeps its sign without turning red. */}
                <Money value={row.yours} cents={false} tone={row.yours < 0 ? "neutral" : "plain"} />
              </Amount>
              <Amount word="Typical">
                {row.typical === null ? (
                  <span className="text-sm text-sub">not published</span>
                ) : (
                  <Money value={row.typical} cents={false} tone={row.typical < 0 ? "neutral" : "plain"} />
                )}
              </Amount>
            </div>
            {notes.length > 0 && (
              <p className="text-sm text-sub break-words @2xl:col-start-2 @2xl:col-span-3">{notes.join(" ")}</p>
            )}
          </li>
        );
      })}
    </ul>
  </div>
);
