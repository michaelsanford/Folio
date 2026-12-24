import React from "react";
import { Money } from "../common/Money";
import { formatPercent } from "../../utils/format";

interface CreditUsageProps {
  /** Amount owed (positive), or a credit when negative. */
  balance: number;
  limit: number;
  /** One line instead of the bar, for dense lists. */
  compact?: boolean;
  currency?: string;
}

/** Utilization under 30% is what Canadian credit bureaus treat as healthy. */
export const HEALTHY_UTILIZATION = 0.3;
const HIGH_UTILIZATION = 0.75;

export function creditUsage(balance: number, limit: number) {
  const owed = Math.max(0, balance);
  const available = limit - balance;
  const ratio = limit > 0 ? owed / limit : 0;
  const level = available < 0 || ratio > HIGH_UTILIZATION ? "high" : ratio > HEALTHY_UTILIZATION ? "elevated" : "healthy";
  return { owed, available, ratio, level } as const;
}

const BAR_COLOR = {
  healthy: "var(--accent-primary)",
  elevated: "var(--fin-warning)",
  high: "var(--fin-negative)",
} as const;

/** How much of a card's limit is left, as a bar and a line of text. */
export const CreditUsage: React.FC<CreditUsageProps> = ({ balance, limit, compact = false, currency }) => {
  const { available, ratio, level } = creditUsage(balance, limit);
  const money = (v: number, tone: "plain" | "warn" = "plain") => <Money value={v} cents={false} tone={tone} currency={currency} />;

  // Over the limit is a utilisation warning, not a loss: warning colour.
  const headline =
    available < 0 ? (
      <span className="text-warning">{money(-available, "warn")} over limit</span>
    ) : (
      <span className="text-main">{money(available)} available</span>
    );

  if (compact) {
    return available < 0 ? (
      <span className="text-warning">{money(-available, "warn")} over limit</span>
    ) : (
      <span>{money(available)} left</span>
    );
  }

  const percentUsed = formatPercent(Math.round(ratio * 100));
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
        <span className="font-medium">{headline}</span>
        <span className="text-sub tabular-nums">
          {balance < 0 ? <>{money(-balance)} credit · </> : `${percentUsed} used · `}
          {money(limit)} limit
        </span>
      </div>
      <div
        role="meter"
        aria-label="Credit used"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.max(0, Math.min(balance, limit))}
        aria-valuetext={`${percentUsed} of the limit used`}
        className="h-1.5 rounded-full bg-surface-subtle overflow-hidden"
      >
        <div
          data-level={level}
          className="h-full rounded-full transition-[width] duration-300"
          style={{ width: `${Math.min(ratio, 1) * 100}%`, backgroundColor: BAR_COLOR[level] }}
        />
      </div>
    </div>
  );
};
