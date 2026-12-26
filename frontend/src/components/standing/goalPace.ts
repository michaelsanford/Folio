import type { Goal } from "../../types";

/** Months left to save in, counting a started month as one; 0 once the date has passed. */
export function monthsUntil(target: string, today: string): number {
  if (target < today) return 0;
  const [ty, tm, td] = target.slice(0, 10).split("-").map(Number);
  const [y, m, d] = today.slice(0, 10).split("-").map(Number);
  return Math.max(1, (ty - y) * 12 + (tm - m) + (td > d ? 1 : 0));
}

export type GoalPace =
  | { state: "reached" | "no-date" | "date-passed" | "unknown" }
  | { state: "on-the-way"; perMonth: number };

/** What it takes each month to reach a goal by its date. */
export function goalPace(goal: Goal, today: string): GoalPace {
  // The linked balance isn't counted, so what is left is unknown.
  if (goal.unconverted_currency) return { state: "unknown" };
  const left = goal.target_amount - (goal.effective_current_amount ?? 0);
  if (left <= 0) return { state: "reached" };
  if (!goal.target_date) return { state: "no-date" };
  const months = monthsUntil(goal.target_date, today);
  return months === 0 ? { state: "date-passed" } : { state: "on-the-way", perMonth: left / months };
}
