import React from "react";
import {
  AlertTriangle,
  ArrowRight,
  ChevronRight,
  CircleHelp,
  Landmark,
  PiggyBank,
  UploadCloud,
} from "lucide-react";
import { RouteLink } from "../common/RouteLink";
import { rowLink } from "./links";
import type { AttentionGlyph, AttentionLine, AttentionTone } from "./attentionText";

const GLYPH_TONE_CLASS: Record<AttentionTone, string> = {
  negative: "bg-negative-subtle text-negative",
  warning: "bg-warning-subtle text-warning",
  positive: "bg-positive-subtle text-positive",
};

const TEXT_TONE_CLASS: Record<AttentionTone, string> = {
  negative: "text-negative",
  warning: "text-warning",
  positive: "text-positive",
};

const BADGE_TONE_CLASS: Record<AttentionTone, string> = {
  negative: "bg-negative-subtle text-negative",
  warning: "bg-warning-subtle text-warning",
  positive: "bg-positive-subtle text-positive",
};

const glyphIcon = (glyph: AttentionGlyph) => {
  switch (glyph) {
    case "shortfall":
      return <AlertTriangle size={16} strokeWidth={1.75} />;
    case "loan":
      return <Landmark size={16} strokeWidth={1.75} />;
    case "budget":
      return <PiggyBank size={16} strokeWidth={1.75} />;
    case "ticker_up":
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <polygon points="6,2 11,10 1,10" />
        </svg>
      );
    case "ticker_down":
      return (
        <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
          <polygon points="6,10 11,2 1,2" />
        </svg>
      );
    case "import":
      return <UploadCloud size={16} strokeWidth={1.75} />;
    case "uncategorized":
      return <CircleHelp size={16} strokeWidth={1.75} />;
  }
};

const AttentionGlyphMark: React.FC<{ glyph: AttentionGlyph; tone: AttentionTone }> = ({ glyph, tone }) => {
  const isUncategorized = glyph === "uncategorized";
  const toneClass = isUncategorized
    ? "border border-dashed border-warning text-warning"
    : GLYPH_TONE_CLASS[tone];
  return (
    <span
      aria-hidden="true"
      data-glyph={glyph}
      {...(isUncategorized ? { "data-uncategorized": "" } : {})}
      className={`attention-glyph w-8 h-8 rounded-lg shrink-0 inline-flex items-center justify-center ${toneClass}`}
    >
      {glyphIcon(glyph)}
    </span>
  );
};

interface AttentionRowProps {
  line: AttentionLine;
}

/** One graphical row in the Dashboard's "Needs attention" list. */
export const AttentionRow: React.FC<AttentionRowProps> = ({ line }) => (
  <RouteLink
    view={line.view}
    params={line.params}
    aria-label={line.ariaLabel}
    className={`flex items-center gap-3 min-h-14 py-2.5 px-2 -mx-2 ${rowLink}`}
  >
    <AttentionGlyphMark glyph={line.glyph} tone={line.tone} />
    <div className="flex-1 min-w-0 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="min-w-0 flex-1 basis-44">
        <div className="text-base font-medium text-main break-words">{line.title}</div>
        {line.priceTransition ? (
          <div className="flex flex-wrap items-center gap-1.5 text-sm tabular-nums text-sub">
            <span>{line.priceTransition.from}</span>
            <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            <span className="font-medium text-main">{line.priceTransition.to}</span>
          </div>
        ) : line.budgetBar ? (
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-sub">
            <span className="tabular-nums">{line.budgetBar.summary}</span>
            <span
              aria-hidden="true"
              className="inline-flex h-1.5 w-24 sm:w-28 rounded-full bg-surface-subtle overflow-hidden shrink-0"
            >
              {line.budgetBar.limitShare > 0 && (
                <span
                  className="h-full"
                  style={{
                    width: `${Math.round(line.budgetBar.limitShare * 100)}%`,
                    backgroundColor: "var(--text-secondary)",
                  }}
                />
              )}
              <span className="h-full flex-1 bg-negative" />
            </span>
          </div>
        ) : line.subtitle ? (
          <div className="text-sm text-sub break-words">{line.subtitle}</div>
        ) : null}
      </div>

      <div className="ml-auto text-right shrink-0">
        {line.trailing.kind === "figure" ? (
          <>
            <div className={`text-sm font-semibold tabular-nums ${TEXT_TONE_CLASS[line.trailing.tone]}`}>
              {line.trailing.direction && (
                <span aria-hidden="true">{line.trailing.direction === "up" ? "▲ " : "▼ "}</span>
              )}
              {line.trailing.primary}
            </div>
            {line.trailing.secondary && (
              <div className="text-xs text-sub tabular-nums">{line.trailing.secondary}</div>
            )}
          </>
        ) : line.trailing.dashed ? (
          <span
            data-uncategorized=""
            className="attention-pill inline-flex items-center rounded-md border border-dashed border-warning px-2 py-0.5 text-sm font-medium tabular-nums text-warning"
          >
            {line.trailing.label}
          </span>
        ) : (
          <span
            className={`attention-pill inline-flex items-center rounded-md px-2 py-0.5 text-sm font-medium tabular-nums ${BADGE_TONE_CLASS[line.trailing.tone]}`}
          >
            {line.trailing.label}
          </span>
        )}
      </div>
    </div>
    <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-sub" />
  </RouteLink>
);
