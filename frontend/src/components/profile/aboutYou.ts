import { CITIES_BY_PROVINCE, PROVINCES, REGION_LABELS } from "../../constants/comparison";
import type { ComparisonRegion, FamilyType } from "../../types";
import { regionFor, type AboutMe } from "../../utils/aboutMe";

/** The form as typed: nothing is kept until it is saved. */
export interface AboutDraft {
  birthYear: string;
  postalCode: string;
  /** "" is the default: the postal code's province. */
  region: ComparisonRegion | "";
  familyType: FamilyType;
  pension: boolean;
}

export const EMPTY_ABOUT: AboutDraft = {
  birthYear: "",
  postalCode: "",
  region: "",
  familyType: "family",
  pension: false,
};

export const draftFrom = (about: AboutMe): AboutDraft => ({
  birthYear: about.birth_year?.toString() ?? "",
  postalCode: about.postal_prefix ?? "",
  region: about.comparison_region ?? "",
  familyType: about.family_type ?? "family",
  pension: about.pension_not_counted ?? false,
});

const OLDEST_YEAR = 1900;
const YOUNGEST_AGE = 15;

/** The year typed, null when left empty, or undefined when it can't be a birth year. */
export function parseBirthYear(text: string, thisYear: number): number | null | undefined {
  const typed = text.trim();
  if (!typed) return null;
  if (!/^\d{4}$/.test(typed)) return undefined;
  const year = Number(typed);
  return year >= OLDEST_YEAR && year <= thisYear - YOUNGEST_AGE ? year : undefined;
}

export const birthYearError = (thisYear: number) =>
  `Enter a year from ${OLDEST_YEAR} to ${thisYear - YOUNGEST_AGE}, such as ${thisYear - 40}`;

export const POSTAL_ERROR = "Enter a Canadian postal code, or its first three characters, such as K1A";

const POSTAL = /^([ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z])(\d[ABCEGHJ-NPRSTV-Z]\d)?$/;

/** The first three characters of a postal code, null when left empty, or undefined when it isn't one. */
export function postalPrefix(text: string): string | null | undefined {
  const typed = text.toUpperCase().replace(/[\s-]/g, "");
  if (!typed) return null;
  return POSTAL.exec(typed)?.[1];
}

/** What can be compared with: a known province, its cities and Canada, or else any province. */
export function regionChoices(prefix: string | null | undefined): {
  defaultLabel: string;
  regions: readonly ComparisonRegion[];
} {
  const home = regionFor({ postal_prefix: prefix ?? undefined });
  if (home === "CA") {
    return { defaultLabel: prefix ? "Canada" : "Canada, until you add a postal code", regions: PROVINCES };
  }
  return { defaultLabel: `${REGION_LABELS[home]}, from your postal code`, regions: [...(CITIES_BY_PROVINCE[home] ?? []), "CA"] };
}

/** The chosen region, or the default when the postal code no longer offers it. */
export const effectiveRegion = (draft: AboutDraft): ComparisonRegion | "" =>
  draft.region && regionChoices(postalPrefix(draft.postalCode)).regions.includes(draft.region) ? draft.region : "";

export type AboutErrors = Partial<Record<"birthYear" | "postalCode", string>>;

/** Checks the form. Fields left empty come back undefined, which clears them. */
export function readDraft(draft: AboutDraft, thisYear: number): { errors: AboutErrors; value: AboutMe } {
  const year = parseBirthYear(draft.birthYear, thisYear);
  const prefix = postalPrefix(draft.postalCode);
  return {
    errors: {
      ...(year === undefined ? { birthYear: birthYearError(thisYear) } : {}),
      ...(prefix === undefined ? { postalCode: POSTAL_ERROR } : {}),
    },
    value: {
      birth_year: year ?? undefined,
      postal_prefix: prefix ?? undefined,
      comparison_region: effectiveRegion(draft) || undefined,
      // A family is what an unset one means.
      family_type: draft.familyType === "person" ? "person" : undefined,
      pension_not_counted: draft.pension || undefined,
    },
  };
}
