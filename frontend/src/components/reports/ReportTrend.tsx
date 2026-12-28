import React from "react";
import { useChartTheme } from "../../hooks/useChartTheme";
import type { ReportMonth, ReportResponse } from "../../types";
import { escapeHtml, formatMoney, formatMoneyCompact } from "../../utils/format";
import { LazyChart } from "../common/LazyChart";
import { Money } from "../common/Money";
import { sectionHeader, sectionTitle } from "../common/ui";
import { chartTooltip } from "../dashboard/chartTooltip";
import { kindNoun, monthName } from "./reportText";

const SELECTED = "Selected dates";
const EARLIER = "Compared dates";

/** The main point of the chart, for those who can't see it. */
export function trendSummary(report: ReportResponse): string {
  const { months, currency } = report;
  const money = (v: number) => formatMoney(v, { currency });
  const sorted = [...months].sort((a, b) => b.total - a.total);
  const high = sorted[0];
  const low = sorted[sorted.length - 1];
  const shape =
    high.total === low.total
      ? `${money(high.total)} in every month`
      : `highest in ${monthName(high.month)} at ${money(high.total)}, lowest in ${monthName(low.month)} at ${money(low.total)}`;
  const compared = isCompared(report) ? ` Total ${money(report.total)}, compared with ${money(report.previous_total ?? 0)}.` : "";
  return `${kindNoun(report.kind) === "income" ? "Income" : "Spending"} by month: ${shape}.${compared}`;
}

const isCompared = (report: ReportResponse) => report.previous_start !== null && report.previous_has_records !== false;

/** Month by month, against the compared months when there are any. */
export const ReportTrend: React.FC<{ report: ReportResponse }> = ({ report }) => {
  const theme = useChartTheme();
  const { months, currency } = report;
  if (months.length < 2) return null;
  const compared = isCompared(report);

  const axisText = { color: theme.subtleTextColor, fontSize: theme.axisFontSize, fontFamily: theme.figureFontFamily };
  const series = (name: string, color: string, data: (number | null)[]) => ({
    name,
    type: "bar",
    barMaxWidth: 56,
    data,
    itemStyle: { color },
    emphasis: { disabled: true },
  });
  const tip = (m: ReportMonth) => {
    const line = (month: string, value: number) =>
      `<div style="margin-top:4px">${escapeHtml(monthName(month))}: ${escapeHtml(formatMoney(value, { currency }))}</div>`;
    const earlier = compared && m.previous_month !== null ? line(m.previous_month, m.previous_total ?? 0) : "";
    return line(m.month, m.total) + earlier;
  };
  const option = {
    backgroundColor: "transparent",
    tooltip: {
      ...chartTooltip(theme),
      trigger: "axis",
      formatter: (items: { dataIndex: number }[]) => (items[0] ? tip(months[items[0].dataIndex]) : ""),
    },
    legend: compared ? { top: 0, textStyle: axisText, data: [EARLIER, SELECTED] } : undefined,
    grid: { left: 8, right: 8, bottom: 8, top: compared ? 40 : 12, containLabel: true },
    xAxis: {
      type: "category",
      data: months.map((m) => monthName(m.month)),
      axisLine: { lineStyle: { color: theme.axisLineColor } },
      axisTick: { show: false },
      axisLabel: axisText,
    },
    yAxis: {
      type: "value",
      splitLine: { lineStyle: { color: theme.gridLineColor } },
      axisLabel: { ...axisText, formatter: (v: number) => formatMoneyCompact(v, currency) },
    },
    series: [
      ...(compared ? [series(EARLIER, theme.neutralColor, months.map((m) => m.previous_total))] : []),
      series(SELECTED, theme.accentColor, months.map((m) => m.total)),
    ],
  };

  return (
    <section className="min-w-0" aria-labelledby="report-trend">
      <h2 id="report-trend" className={`${sectionTitle} ${sectionHeader}`}>
        By month
      </h2>
      <LazyChart option={option} ariaLabel={trendSummary(report)} className="h-64 sm:h-80" />
      <details>
        <summary className="min-h-11 md:min-h-10 py-2 cursor-pointer text-base md:text-sm font-semibold text-accent-subtle">
          Show the numbers
        </summary>
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{kindNoun(report.kind)} by month</caption>
          <thead className="text-sub border-b border-subtle">
            <tr>
              <th scope="col" className="py-2 pr-2 font-normal">Month</th>
              <th scope="col" className="py-2 px-2 font-normal text-right">{compared ? SELECTED : "Amount"}</th>
              {compared && <th scope="col" className="py-2 pl-2 font-normal text-right">{EARLIER}</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {months.map((m) => (
              <tr key={m.month} className="align-top">
                <th scope="row" className="py-2 pr-2 font-normal break-words">{monthName(m.month)}</th>
                <td className="py-2 px-2 text-right">
                  <Money value={m.total} currency={currency} />
                </td>
                {compared && (
                  <td className="py-2 pl-2 text-right">
                    {m.previous_month !== null && (
                      <>
                        <Money value={m.previous_total ?? 0} currency={currency} />
                        <span className="block text-sub">{monthName(m.previous_month)}</span>
                      </>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
};
