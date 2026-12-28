import React, { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Figures } from "../common/Figures";
import { formatMoney, formatPercent } from "../../utils/format";
import { useFormatPrefs } from "../../hooks/useFormatPrefs";
import type { PreviousCashFlow } from "../../types";
import { changeBetween, periodLabel } from "./cashFlowChange";

interface ChangeLineProps {
  /** What moved, for screen readers: "Income". */
  label: string;
  current: number;
  previous: number;
  period: PreviousCashFlow;
  /** The name of the past month the figure is of; `undefined` for the current one. */
  month?: string;
  /** The direction that is good news; it picks the colour, never the arrow. */
  goodWhen: "up" | "down";
  /** Off for net savings: a percentage misleads near or below zero. */
  showPercentage?: boolean;
}

/**
 * How a figure compares with the month before (the same days of it, or all of
 * it), like a stock quote: ▲ $420 (8.2%) vs Nov 1–25. Pressing it shows both amounts.
 */
export const ChangeLine: React.FC<ChangeLineProps> = ({
  label,
  current,
  previous,
  period,
  month,
  goodWhen,
  showPercentage = true,
}) => {
  useFormatPrefs();
  const [open, setOpen] = useState(false);
  const detailsId = useId();

  if (!period.has_records) return <p className="min-h-11 md:min-h-8 flex items-center text-sm text-sub">{month ? "Nothing to compare" : "Nothing to compare yet"}</p>;

  const { direction, amount, percentage } = changeBetween(current, previous);
  const versus = periodLabel(period);
  const good = direction === goodWhen;

  return (
    <div className="w-full flex flex-col items-end">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={detailsId}
        onClick={() => setOpen((o) => !o)}
        className="group min-h-11 md:min-h-8 -mr-1 pr-1 pl-2 inline-flex items-center gap-1 rounded-md text-sm text-sub text-right hover:text-main bg-surface-hover transition-colors cursor-pointer"
      >
        <span className="flex flex-wrap items-baseline justify-end gap-x-1.5">
          {direction === "none" ? (
            <span>
              <span className="sr-only">{label}: </span>No change
            </span>
          ) : (
            <span className={`font-semibold tabular-nums ${good ? "text-positive" : "text-negative"}`}>
              <span className="sr-only">
                {label} {direction}{" "}
              </span>
              <span aria-hidden="true">{direction === "up" ? "▲" : "▼"} </span>
              {formatMoney(amount, { cents: false })}
              {showPercentage && percentage !== null ? ` (${formatPercent(percentage)})` : ""}
            </span>
          )}{" "}
          <span>vs {versus}</span>
          {direction !== "none" && <span className="sr-only">, {good ? "better" : "worse"}</span>}
        </span>
        <ChevronDown
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          className={`shrink-0 motion-safe:transition-transform ${open ? "rotate-180" : ""}`}
        />
      </button>
      <div id={detailsId} hidden={!open} className="w-full max-w-72 pt-1 pb-2">
        <Figures
          items={[
            { label: month ?? "This month so far", value: current, strong: true },
            { label: versus, value: previous },
          ]}
        />
      </div>
    </div>
  );
};
