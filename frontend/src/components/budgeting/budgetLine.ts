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
  /** Share of what is available spent, for bars and sorting (capped by the caller); 100 when there is no target but some spending. */
  percentUsed: number;
  /** What to show for the share spent: a percentage, "No target", or "None left" when overspending used it all up. */
  usedLabel: string;
}

export interface BudgetLineAmounts {
  planned: number;
  actual: number;
  /** The target plus what rolled over (below zero after overspending); the target alone when absent. */
  available?: number;
}

/**
 * Where one budget line stands. `elapsed` is the share of the month gone, 0 to 1.
 * The limit is what is available, so money rolled over counts before a line is over.
 */
export function budgetLineState({ planned, actual, available }: BudgetLineAmounts, elapsed: number): BudgetLineState {
  // Cents, so that float sums can't miss an exact match.
  const limitCents = Math.round((available ?? planned) * 100);
  const actualCents = Math.round(actual * 100);
  const hasTarget = planned > 0 || limitCents !== 0;
  const percentUsed = limitCents > 0 ? Math.round((actualCents / limitCents) * 100) : actualCents > 0 ? 100 : 0;
  const status = lineStatus(hasTarget, limitCents, actualCents, percentUsed, elapsed);
  return {
    status,
    isOver: status === "OVER",
    percentUsed,
    usedLabel: !hasTarget ? "No target" : limitCents > 0 ? formatPercent(percentUsed) : "None left",
  };
}

function lineStatus(
  hasTarget: boolean,
  limit: number,
  actual: number,
  percentUsed: number,
  elapsed: number
): BudgetLineStatus {
  if (actual === 0) return "UNSPENT";
  // Refunds outweighed spending: nothing was used.
  if (actual < 0) return "ON_TRACK";
  if (!hasTarget) return "NO_TARGET";
  if (actual > limit) return "OVER";
  if (actual === limit) return "ON_TARGET";
  // Near the limit only if spending is also running ahead of the month.
  return percentUsed >= 80 && actual / limit > elapsed ? "WARNING" : "ON_TRACK";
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
