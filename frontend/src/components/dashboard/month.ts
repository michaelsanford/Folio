import { getDateLocale, localIsoDate } from "../../utils/format";

/** The dashboard's months are "YYYY-MM" in local time; `undefined` stands for the current one. */
export const EARLIEST_MONTH = "2000-01";

export const currentMonth = (now: Date = new Date()): string => localIsoDate(now).slice(0, 7);

/** The past month an address asks for; anything else (current, future, too old, invalid) is `undefined`. */
export function pastMonth(value: string | undefined, now: Date = new Date()): string | undefined {
  if (!value || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return undefined;
  return value >= EARLIEST_MONTH && value < currentMonth(now) ? value : undefined;
}

export function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split("-").map(Number);
  return currentMonth(new Date(year, number - 1 + by, 1));
}

/** "November 2026", in the person's language. */
export function monthName(month: string = currentMonth()): string {
  const [year, number] = month.split("-").map(Number);
  return new Date(year, number - 1, 1).toLocaleDateString(getDateLocale(), { month: "long", year: "numeric" });
}
