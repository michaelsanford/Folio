import React from "react";
import { CalendarDays, CalendarRange, type LucideIcon } from "lucide-react";
import { moneyParts, type MoneyFormatOptions } from "../../utils/format";
import { useFormatPrefs } from "../../hooks/useFormatPrefs";

/**
 * auto: negative figures in fin-negative, signed gains in fin-positive, the
 * rest plain. plain: text colour, and a negative shows without its sign (a
 * debt balance whose label already names it as debt).
 */
export type MoneyTone = "auto" | "plain" | "pos" | "neg" | "warn" | "neutral";

/** The only suffixes: rate icons with a spoken label and a tooltip. */
export type MoneySuffix = "per-day" | "per-month" | { icon: LucideIcon; label: string };

const SUFFIXES: Record<"per-day" | "per-month", { icon: LucideIcon; label: string }> = {
  "per-day": { icon: CalendarDays, label: "Per day" },
  "per-month": { icon: CalendarRange, label: "Per month" },
};

const TONE_CLASS: Record<Exclude<MoneyTone, "auto" | "plain">, string> = {
  pos: "text-positive",
  neg: "text-negative",
  warn: "text-warning",
  neutral: "text-neutral",
};

const SIZE_CLASS = { row: "money-row", l: "money-l", hero: "money-hero" } as const;

export interface MoneyProps extends MoneyFormatOptions {
  /** Dollars (the API sends major units). */
  value: number;
  size?: keyof typeof SIZE_CLASS;
  tone?: MoneyTone;
  suffix?: MoneySuffix;
  className?: string;
}

/** Resolves `auto` the way Money does, for callers that colour a label to match. */
export function resolveTone(value: number, tone: MoneyTone = "auto", signed = false): Exclude<MoneyTone, "auto"> {
  if (tone !== "auto") return tone;
  if (value < 0) return "neg";
  return signed && value > 0 ? "pos" : "plain";
}

/**
 * Every amount in Folio: tabular, lining figures with the cents the same size
 * as the dollars. Plain figures fade the cents to 75% of their colour;
 * coloured figures keep the colour and set the dollars semibold. A rate suffix
 * hangs past the right edge inside a `money-stack`, so decimals stay aligned.
 */
export const Money: React.FC<MoneyProps> = ({ value, size, tone = "auto", suffix, className, ...opts }) => {
  const prefs = useFormatPrefs();
  const plainNegative = tone === "plain" && value < 0;
  const parts = moneyParts(plainNegative ? Math.abs(value) : value, opts, prefs);
  const resolved = parts.negative || parts.positive || tone !== "auto" ? resolveTone(value, tone, opts.signed) : "plain";
  const toned = resolved !== "plain";
  const rate = suffix ? (typeof suffix === "string" ? SUFFIXES[suffix] : suffix) : null;
  const RateIcon = rate?.icon;

  return (
    <span
      className={["money", size ? SIZE_CLASS[size] : "", toned ? TONE_CLASS[resolved] : "", className ?? ""]
        .filter(Boolean)
        .join(" ")}
      data-tone={resolved}
      data-toned={toned ? "" : undefined}
    >
      {parts.lead}
      <span className="money-whole">{parts.whole}</span>
      {parts.fraction ? <span className="money-cents">{parts.fraction}</span> : null}
      {parts.trail}
      {parts.bracketed && !parts.negative ? (
        <span className="money-pad" aria-hidden="true">
          )
        </span>
      ) : null}
      {rate && RateIcon ? (
        <span className="money-suffix" title={rate.label}>
          <RateIcon size={16} strokeWidth={1.75} aria-hidden="true" />
          <span className="sr-only">{rate.label.toLowerCase()}</span>
        </span>
      ) : null}
    </span>
  );
};
