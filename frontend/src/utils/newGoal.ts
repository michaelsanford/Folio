import type { GoalType } from "../types";

let pending: GoalType | null = null;

/** Asks the Goals page to start a goal of this type when it opens next. */
export const requestNewGoal = (type: GoalType): void => {
  pending = type;
};

/** The type asked for, once. */
export const takeNewGoal = (): GoalType | null => {
  const type = pending;
  pending = null;
  return type;
};
