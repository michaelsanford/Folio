import type { AgeGroup, ComparisonRegion } from "../types";

/** "…families aged 35 to 44". */
export const AGE_GROUP_PHRASES: Record<AgeGroup, string> = {
  under_35: "under 35",
  "35_44": "aged 35 to 44",
  "45_54": "aged 45 to 54",
  "55_64": "aged 55 to 64",
  "65_plus": "aged 65 and over",
};

export const REGION_LABELS: Record<ComparisonRegion, string> = {
  CA: "Canada",
  NL: "Newfoundland and Labrador",
  PE: "Prince Edward Island",
  NS: "Nova Scotia",
  NB: "New Brunswick",
  QC: "Quebec",
  ON: "Ontario",
  MB: "Manitoba",
  SK: "Saskatchewan",
  AB: "Alberta",
  BC: "British Columbia",
  QUEBEC_CITY: "Québec City",
  MONTREAL: "Montréal",
  OTTAWA_GATINEAU: "Ottawa–Gatineau",
  TORONTO: "Toronto",
  WINNIPEG: "Winnipeg",
  CALGARY: "Calgary",
  EDMONTON: "Edmonton",
  VANCOUVER: "Vancouver",
};

/** Every province, east to west. */
export const PROVINCES: readonly ComparisonRegion[] = ["NL", "PE", "NS", "NB", "QC", "ON", "MB", "SK", "AB", "BC"];

/** The cities the survey lists on their own. */
export const CITIES_BY_PROVINCE: Partial<Record<ComparisonRegion, readonly ComparisonRegion[]>> = {
  QC: ["MONTREAL", "QUEBEC_CITY", "OTTAWA_GATINEAU"],
  ON: ["TORONTO", "OTTAWA_GATINEAU"],
  MB: ["WINNIPEG"],
  AB: ["CALGARY", "EDMONTON"],
  BC: ["VANCOUVER"],
};
