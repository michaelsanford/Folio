import { formatPercent } from "../../utils/format";

export type BudgetLineStatus = "OVER" | "WARNING" | "ON_TRACK" | "ON_TARGET" | "NO_TARGET" | "UNSPENT";

export const BUDGET_STATUS_LABEL: Record<BudgetLineStatus, string> = {
  OVER: "Over limit",
  WARNING: "Near limit",
  ON_TRACK: "On track",
  ON_TARGET: "On target",
  NO_TARGET: "No target",
  UNSPENT: "Unspent",
};

export interface BudgetLineState {
  status: BudgetLineStatus;
  /** Spending past a target. Spending with no target is not over one. */
  isOver: boolean;
  /** Share of the target spent, for bars and sorting (capped by the caller); 100 when there is no target but some spending. */
  percentUsed: number;
  /** What to show for the share spent: a percentage, or "No target". */
  usedLabel: string;
}

/** Where one budget line stands. `elapsed` is the share of the month gone, 0 to 1. */
export function budgetLineState(planned: number, actual: number, elapsed: number): BudgetLineState {
  // Cents, so that float sums can't miss an exact match.
  const plannedCents = Math.round(planned * 100);
  const actualCents = Math.round(actual * 100);
  const hasTarget = plannedCents > 0;
  const percentUsed = hasTarget ? Math.round((actualCents / plannedCents) * 100) : actualCents > 0 ? 100 : 0;
  const status = lineStatus(plannedCents, actualCents, percentUsed, elapsed);
  return {
    status,
    isOver: status === "OVER",
    percentUsed,
    usedLabel: hasTarget ? formatPercent(percentUsed) : "No target",
  };
}

function lineStatus(planned: number, actual: number, percentUsed: number, elapsed: number): BudgetLineStatus {
  if (actual === 0) return "UNSPENT";
  if (planned <= 0) return actual > 0 ? "NO_TARGET" : "ON_TRACK";
  if (actual > planned) return "OVER";
  if (actual === planned) return "ON_TARGET";
  // Near the limit only if spending is also running ahead of the month.
  return percentUsed >= 80 && actual / planned > elapsed ? "WARNING" : "ON_TRACK";
}

export interface MonthProgress {
  phase: "past" | "current" | "future";
  /** Days of the month reached: 0 before it starts, all of them once it is over. */
  day: number;
  daysInMonth: number;
  /** day / daysInMonth. */
  share: number;
}

/** How far through `year`/`month` (1-12) the date `today` is. */
export function monthProgress(year: number, month: number, today: Date): MonthProgress {
  const daysInMonth = new Date(year, month, 0).getDate();
  const ahead = (year - today.getFullYear()) * 12 + (month - 1 - today.getMonth());
  const phase = ahead < 0 ? "past" : ahead > 0 ? "future" : "current";
  const day = phase === "past" ? daysInMonth : phase === "future" ? 0 : today.getDate();
  return { phase, day, daysInMonth, share: day / daysInMonth };
}
