import type { RulePatternType } from "../../types";

export const PATTERN_TYPE_LABELS: Record<RulePatternType, string> = {
  CONTAINS: "Contains",
  EXACT: "Exact",
  STARTS_WITH: "Starts with",
  REGEX: "Regex",
};
