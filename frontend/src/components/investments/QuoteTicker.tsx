import React, { useEffect, useRef, useState } from "react";
import { QuoteBadge } from "./QuoteBadge";
import { formatMoney, formatPercent, priceDecimals } from "../../utils/format";
import type { HoldingValuation } from "../../types";

interface QuoteTickerProps {
  holdings: HoldingValuation[];
  currency: string;
}

/** Below this many items the strip sits still: a two-item loop just looks busy. */
const MIN_SCROLLING_ITEMS = 3;
/** Seconds per item, so reading speed stays the same however many there are. */
const SECONDS_PER_ITEM = 5;

const usePrefersReducedMotion = () => {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && !!window.matchMedia?.(query).matches
  );
  useEffect(() => {
    const mql = window.matchMedia?.(query);
    if (!mql) return;
    const onChange = () => setReduced(mql.matches);
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, []);
  return reduced;
};

const TickerItem: React.FC<{ h: HoldingValuation; currency: string; flash: boolean; still: boolean }> = ({ h, currency, flash, still }) => {
  const change = h.day_change;
  const price = { currency: h.price_currency || currency, decimals: priceDecimals(h.price) };
  const tone = change == null || change === 0 ? "text-sub" : change > 0 ? "text-positive" : "text-negative";
  const arrow = change == null || change === 0 ? "" : change > 0 ? "▲" : "▼";
  return (
    <li
      className={`ticker-item flex flex-wrap items-baseline gap-x-2 px-4 rounded-md ${still ? "min-h-10 py-1 break-words" : "h-10 shrink-0 whitespace-nowrap"}`}
      data-flash={flash ? "true" : undefined}
    >
      <span className="font-mono text-sm text-main">{h.quote_symbol || h.symbol}</span>
      {h.is_priced && h.price != null ? (
        <span className="text-sm text-main tabular-nums">
          {formatMoney(h.price, price)}
          <QuoteBadge source={h.price_source} session={h.price_session} quotedAt={h.price_quoted_at} />
        </span>
      ) : (
        <span className="text-sm text-warning">{h.missing_rate ? `No ${h.missing_rate} exchange rate` : "No price"}</span>
      )}
      {change != null && (
        <span className={`text-sm tabular-nums ${tone}`}>
          <span aria-hidden="true">{arrow} </span>
          {formatMoney(change, { ...price, signed: true })}
          {h.day_change_pct != null && ` (${formatPercent(h.day_change_pct, true)})`}
        </span>
      )}
    </li>
  );
};

/**
 * A strip of the account's holdings with their latest delayed prices and the
 * day's change. It changes only when quotes are refreshed (on first visit, or
 * the button); it never polls. Hover or focus pauses it; reduced motion, or
 * too few holdings to loop, shows a still row that wraps.
 */
export const QuoteTicker: React.FC<QuoteTickerProps> = ({ holdings, currency }) => {
  const reducedMotion = usePrefersReducedMotion();

  // Briefly tint items whose price changed since the last refresh.
  const previous = useRef<Map<string, number | null | undefined>>(new Map());
  const [flashing, setFlashing] = useState<Set<string>>(new Set());
  const priceKey = holdings.map((h) => `${h.holding_id}:${h.price}`).join("|");
  useEffect(() => {
    const changed = new Set<string>();
    for (const h of holdings) {
      const before = previous.current.get(h.holding_id);
      if (previous.current.size > 0 && before !== undefined && before !== h.price) changed.add(h.holding_id);
    }
    previous.current = new Map(holdings.map((h) => [h.holding_id, h.price]));
    setFlashing(changed);
    if (changed.size === 0) return;
    const timer = window.setTimeout(() => setFlashing(new Set()), 700);
    return () => window.clearTimeout(timer);
    // priceKey captures every price; holdings identity changes on each load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priceKey]);

  if (holdings.length === 0) return null;

  const isStatic = reducedMotion || holdings.length < MIN_SCROLLING_ITEMS;
  const items = (copy: number) =>
    holdings.map((h) => (
      <TickerItem key={`${copy}-${h.holding_id}`} h={h} currency={currency} flash={copy === 0 && flashing.has(h.holding_id)} still={isStatic} />
    ));

  return (
    <div
      className="ticker-viewport border-y border-subtle"
      data-static={isStatic ? "true" : undefined}
      style={{ ["--ticker-duration" as string]: `${holdings.length * SECONDS_PER_ITEM}s` }}
      tabIndex={isStatic ? undefined : 0}
      role={isStatic ? undefined : "group"}
      aria-label={isStatic ? undefined : "Latest prices, paused while you hover or focus"}
    >
      <div className="ticker-track">
        {/* oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops list semantics with list-style none */}
        <ul role="list" aria-label="Holdings ticker" className="flex items-center">
          {items(0)}
        </ul>
        {/* A second copy makes the loop seamless; screen readers skip it. */}
        {!isStatic && (
          <ul aria-hidden="true" className="flex items-center">
            {items(1)}
          </ul>
        )}
      </div>
    </div>
  );
};
