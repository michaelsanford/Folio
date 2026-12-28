import React, { useLayoutEffect, useRef } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { iconButton, secondaryButton } from "../common/ui";
import { EARLIEST_MONTH, currentMonth, monthName, pastMonth, shiftMonth } from "./month";

export type MonthButton = "previous" | "next";

interface MonthSwitcherProps {
  /** The past month chosen; `undefined` for the current one. */
  month: string | undefined;
  onChange: (month: string | undefined) => void;
  /** The button last pressed, so focus survives the switcher being drawn afresh. */
  pressedRef: React.RefObject<MonthButton | null>;
}

// aria-disabled, not disabled: a button that goes unavailable keeps the focus.
const stepButton = `${iconButton} aria-disabled:opacity-50 aria-disabled:cursor-default`;

export const MonthSwitcher: React.FC<MonthSwitcherProps> = ({ month, onChange, pressedRef }) => {
  const previousRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const shown = month ?? currentMonth();
  const atStart = shown <= EARLIEST_MONTH;

  // With the redraw itself, so there is no moment without focus.
  useLayoutEffect(() => {
    if (!pressedRef.current || document.activeElement !== document.body) return;
    (pressedRef.current === "next" ? nextRef : previousRef).current?.focus();
  }, [pressedRef]);

  const step = (button: MonthButton, by: number) => {
    pressedRef.current = button;
    onChange(pastMonth(shiftMonth(shown, by)));
  };

  return (
    <div role="group" aria-label="Month shown" className="flex flex-wrap items-center gap-1">
      <button
        ref={previousRef}
        type="button"
        onClick={() => !atStart && step("previous", -1)}
        aria-disabled={atStart}
        className={stepButton}
        aria-label="Previous month"
        title="Previous month"
      >
        <ChevronLeft className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
      </button>
      <span className="min-w-[148px] px-2 text-center text-base font-semibold text-main break-words">
        {monthName(shown)}
      </span>
      <button
        ref={nextRef}
        type="button"
        onClick={() => month && step("next", 1)}
        aria-disabled={!month}
        className={stepButton}
        aria-label="Next month"
        title="Next month"
      >
        <ChevronRight className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
      </button>
      {month && (
        <button
          type="button"
          onClick={() => {
            // This button goes away: hand the focus to one that stays.
            pressedRef.current = "previous";
            previousRef.current?.focus();
            onChange(undefined);
          }}
          className={secondaryButton}
        >
          This month
        </button>
      )}
    </div>
  );
};
