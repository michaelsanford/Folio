import React from "react";
import { LazyChart } from "../common/LazyChart";
import { useChartTheme } from "../../hooks/useChartTheme";
import { formatMoney, formatMoneyCompact, escapeHtml, joinNaturally } from "../../utils/format";
import type { Account, DashboardAnalyticsResponse } from "../../types";
import { loneText, section, sectionHeader, sectionSub, sectionTitle } from "../common/ui";
import { chartTooltip } from "./chartTooltip";

interface NetWorthHistoryProps {
  analytics: DashboardAnalyticsResponse;
  accounts: Account[];
}

/** Net worth month by month, with notes on accounts whose past is unknown or estimated. */
export const NetWorthHistory: React.FC<NetWorthHistoryProps> = ({ analytics, accounts }) => {
  const chartTheme = useChartTheme();
  const { net_worth_history } = analytics;

  // A month nothing is known about has no figure: a gap in the line, never $0.
  const netWorths = net_worth_history.map((h) => h.net_worth);
  const known = net_worth_history.flatMap((h) => (h.net_worth === null ? [] : [{ date: h.date, value: h.net_worth }]));
  const firstPoint = known[0];
  const lastPoint = known[known.length - 1];
  const money = (v: number) => formatMoney(v, { cents: false });
  const netWorthSummary =
    firstPoint && lastPoint
      ? `Net worth from ${firstPoint.date} to ${lastPoint.date}, from ${money(firstPoint.value)} to ${money(lastPoint.value)}`
      : "Net worth history";

  const accountNames = (ids: string[] | undefined) =>
    (ids ?? []).flatMap((id) => accounts.find((a) => a.id === id)?.name ?? []);
  const estimatedNames = accountNames(analytics.net_worth_estimated_account_ids);
  const missingNames = accountNames(analytics.net_worth_missing_account_ids);

  // A known month between two unknown ones has no line to sit on, so it gets a dot.
  const isAlone = (i: number) =>
    netWorths[i] !== null && (netWorths[i - 1] ?? null) === null && (netWorths[i + 1] ?? null) === null;
  const hasLonePoint = netWorths.some((_, i) => isAlone(i));

  // Net worth: the main chart. One accent line on a ruled monthly grid.
  const netWorthOptions = {
    backgroundColor: "transparent",
    tooltip: {
      ...chartTooltip(chartTheme),
      trigger: "axis",
      axisPointer: { type: "line", lineStyle: { color: chartTheme.axisLineColor } },
      formatter: (params: any[]) => {
        const item = params[0];
        if (!item) return "";
        const value = netWorths[item.dataIndex] ?? null;
        const figure =
          value === null
            ? `<div style="margin-top:4px">No data</div>`
            : `<div style="margin-top:4px;font-family:${chartTheme.figureFontFamily}">${formatMoney(value)}</div>`;
        return `<div style="color:${chartTheme.subtleTextColor}">${escapeHtml(item.name)}</div>${figure}`;
      },
    },
    grid: { left: 8, right: 16, bottom: 8, top: 16, containLabel: true },
    xAxis: {
      type: "category",
      data: net_worth_history.map((h) => h.date),
      axisLine: { lineStyle: { color: chartTheme.axisLineColor } },
      axisTick: { show: false },
      axisLabel: { color: chartTheme.subtleTextColor, fontSize: chartTheme.axisFontSize, fontFamily: chartTheme.figureFontFamily, margin: 12 },
      splitLine: { show: true, lineStyle: { color: chartTheme.gridLineColor } },
      boundaryGap: false,
    },
    yAxis: {
      type: "value",
      scale: true,
      axisLine: { show: false },
      splitLine: { lineStyle: { color: chartTheme.gridLineColor } },
      axisLabel: {
        color: chartTheme.subtleTextColor,
        fontSize: chartTheme.axisFontSize,
        fontFamily: chartTheme.figureFontFamily,
        formatter: (val: number) => formatMoneyCompact(val),
      },
    },
    series: [
      {
        name: "Net worth",
        type: "line",
        smooth: 0.3,
        symbol: "circle",
        symbolSize: 6,
        showSymbol: hasLonePoint,
        showAllSymbol: true,
        connectNulls: false,
        data: hasLonePoint
          ? netWorths.map((value, i) => ({ value, symbol: isAlone(i) ? "circle" : "none" }))
          : netWorths,
        endLabel: {
          show: true,
          color: chartTheme.textColor,
          fontFamily: chartTheme.figureFontFamily,
          fontSize: chartTheme.axisFontSize,
          offset: [-8, -16],
          align: "right",
          formatter: (p: any) => formatMoney(Number(p.value), { cents: false }),
        },
        itemStyle: { color: chartTheme.accentColor },
        lineStyle: { width: 2, color: chartTheme.accentColor },
        emphasis: { disabled: true },
      },
    ],
  };

  return (
    <section className={section}>
      <div className={sectionHeader}>
        <h2 className={sectionTitle}>Net worth</h2>
        <p className={sectionSub}>Month-end balances</p>
        {known.length > 1 && estimatedNames.length > 0 && (
          <p className={`${sectionSub} break-words`}>
            {joinNaturally(estimatedNames)} {estimatedNames.length === 1 ? "is" : "are"} estimated between the
            values you entered.
          </p>
        )}
        {known.length > 1 && missingNames.length > 0 && (
          <p className={`${sectionSub} break-words`}>
            Not counted in months before Folio knows {missingNames.length === 1 ? "its balance" : "their balances"}:{" "}
            {joinNaturally(missingNames)}.
          </p>
        )}
      </div>
      {known.length > 1 ? (
        <LazyChart option={netWorthOptions} ariaLabel={netWorthSummary} className="h-64 sm:h-80" />
      ) : (
        <div className={`h-64 sm:h-80 px-4 flex items-center justify-center text-center ${loneText}`}>
          Net worth history appears after the first month of balances
        </div>
      )}
    </section>
  );
};
