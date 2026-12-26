import { useSyncExternalStore } from "react";
import type { AgeGroup, ComparisonRegion, UiPreferences } from "../types";

/**
 * What a person has told Folio about themselves for the dashboard's comparison
 * with typical families, and how they like their accounts shown there.
 *
 * Kept in their profile, for them only: usePreferencesSync applies and saves
 * it, and it is forgotten here at sign-out. localStorage paints the first load.
 */
export const ABOUT_ME_FIELDS = [
  "birth_year",
  "postal_prefix",
  "comparison_region",
  "family_type",
  "pension_not_counted",
  "dashboard_accounts_view",
] as const;

export type AboutMe = Pick<UiPreferences, (typeof ABOUT_ME_FIELDS)[number]>;

const STORAGE_KEY = "folio.about-me";

/** Only the fields above, always in the same order; empty ones are left out. */
export const pickAboutMe = (value: Partial<UiPreferences>): AboutMe =>
  Object.fromEntries(
    ABOUT_ME_FIELDS.filter((f) => value[f] !== undefined && value[f] !== null).map((f) => [f, value[f]])
  );

const load = (): AboutMe => {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? pickAboutMe(parsed as UiPreferences) : {};
  } catch {
    return {};
  }
};

let current: AboutMe = load();
const listeners = new Set<() => void>();

export const getAboutMe = (): AboutMe => current;

/** Replaces everything; a field left out is forgotten. */
export const setAboutMe = (value: Partial<UiPreferences>): void => {
  const next = pickAboutMe(value);
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    /* storage unavailable: the choice lasts for this session only */
  }
  listeners.forEach((l) => l());
};

/** Changes some fields and keeps the rest; undefined clears one. */
export const updateAboutMe = (patch: AboutMe): void => setAboutMe({ ...current, ...patch });

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useAboutMe = (): AboutMe => useSyncExternalStore(subscribe, getAboutMe, getAboutMe);

const AGE_GROUPS: ReadonlyArray<readonly [number, AgeGroup]> = [
  [65, "65_plus"],
  [55, "55_64"],
  [45, "45_54"],
  [35, "35_44"],
  [0, "under_35"],
];

/** The group for the age reached during `year`. */
export const ageGroupFor = (birthYear: number, year: number): AgeGroup =>
  AGE_GROUPS.find(([from]) => year - birthYear >= from)?.[1] ?? "under_35";

const PROVINCE_BY_LETTER: Record<string, ComparisonRegion> = {
  A: "NL", B: "NS", C: "PE", E: "NB", G: "QC", H: "QC", J: "QC",
  K: "ON", L: "ON", M: "ON", N: "ON", P: "ON", R: "MB", S: "SK", T: "AB", V: "BC",
};

/** The region chosen, else the postal code's province, else Canada (the territories aren't surveyed). */
export const regionFor = (about: AboutMe): ComparisonRegion =>
  about.comparison_region ?? PROVINCE_BY_LETTER[about.postal_prefix?.[0] ?? ""] ?? "CA";
