import React, { Suspense, lazy, useMemo, useSyncExternalStore } from "react";

/**
 * ECharts is roughly three quarters of the JavaScript this app ships. Loading it
 * eagerly meant the dashboard's balance figures waited on a megabyte of charting
 * code before painting -- on the mobile connection the PWA is meant for, that is
 * the whole of the perceived load time.
 *
 * Deferring it lets the numbers render immediately and the charts fill in. The
 * chunk itself uses the tree-shaken build registered in `./echarts`.
 */
const ReactECharts = lazy(() => import("./EChartsCore"));

interface LazyChartProps {
  option: Record<string, unknown>;
  /** What the chart shows, in words, for screen readers: the trend or the
   * main figures, not just its title (e.g. "Net worth rose from $410,000 to
   * $452,000 over 12 months"). */
  ariaLabel: string;
  /** Tailwind height class for both the chart and its placeholder. */
  className?: string;
  /** Chart events such as `click`. Keep it the same object: the chart is rebuilt when it changes. */
  onEvents?: Record<string, (params: any, chart: any) => void>;
  /** For a height that depends on the data (e.g. one row per position). */
  style?: React.CSSProperties;
}

const ChartSkeleton: React.FC<{ className?: string; style?: React.CSSProperties }> = ({ className, style }) => (
  <div
    style={style}
    className={`${className ?? ""} w-full rounded-lg bg-surface-subtle flex items-center justify-center`}
    role="status"
    aria-label="Chart loading"
  >
    <span className="text-base text-sub">Loading chart…</span>
  </div>
);

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const subscribeReducedMotion = (onChange: () => void) => {
  const mq = typeof window !== "undefined" ? window.matchMedia?.(REDUCED_MOTION) : undefined;
  mq?.addEventListener?.("change", onChange);
  return () => mq?.removeEventListener?.("change", onChange);
};
const prefersReducedMotion = () =>
  typeof window !== "undefined" && !!window.matchMedia?.(REDUCED_MOTION).matches;

/** A chart, loaded on demand. It is one image to assistive technology, named by
 * `ariaLabel`; it doesn't animate when the person asks for reduced motion. */
export const LazyChart: React.FC<LazyChartProps> = ({ option, ariaLabel, className, style, onEvents }) => {
  const reduced = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);
  const shown = useMemo(() => (reduced ? { ...option, animation: false } : option), [option, reduced]);
  return (
    <Suspense fallback={<ChartSkeleton className={className} style={style} />}>
      <div className={`${className ?? ""} w-full`} style={style} role="img" aria-label={ariaLabel}>
        <ReactECharts
          option={shown}
          onEvents={onEvents}
          style={{ height: "100%", width: "100%" }}
          opts={{ renderer: "svg" }}
        />
      </div>
    </Suspense>
  );
};
