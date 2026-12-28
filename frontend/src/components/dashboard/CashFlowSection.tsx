import React from "react";
import { LazyChart } from "../common/LazyChart";
import { useChartTheme } from "../../hooks/useChartTheme";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { useCanEdit } from "../../hooks/useSession";
import { resolveCategoryColor } from "../../constants/categoryStyle";
import { formatMoney, escapeHtml } from "../../utils/format";
import type { DashboardAnalyticsResponse } from "../../types";
import { loneText, primaryButton, section, sectionHeader, sectionSub, sectionTitle } from "../common/ui";
import { chartTooltip } from "./chartTooltip";
import type { Navigate } from "../../utils/route";
import { monthName } from "./month";

let measureCanvas: HTMLCanvasElement | undefined;
/** Width in pixels of a chart label, so the chart can leave room for it. */
function measureText(text: string, size: number, family: string): number {
  measureCanvas ??= document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return text.length * size * 0.6;
  ctx.font = `${size}px ${family}`;
  return ctx.measureText(text).width;
}

interface CashFlowSectionProps {
  analytics: DashboardAnalyticsResponse;
  onNavigate: Navigate;
  /** The past month the figures are of; `undefined` for the current one. */
  month?: string;
  className?: string;
}

/** Where a month's income went, as a flow. */
export const CashFlowSection: React.FC<CashFlowSectionProps> = ({ analytics, onNavigate, month, className }) => {
  const chartTheme = useChartTheme();
  const canEdit = useCanEdit();
  const isPhone = useIsPhone();
  const { monthly_cash_flow, category_spending, sankey } = analytics;

  const money = (v: number) => formatMoney(v, { cents: false });
  const pastName = month ? monthName(month) : undefined;
  const when = pastName ? `in ${pastName}` : "this month";
  const topCategories = category_spending
    .slice(0, 5)
    .map((c) => `${c.category_name} ${money(c.amount)}`)
    .join(", ");
  const cashFlowSummary =
    `${pastName ?? "This month"}, income ${money(monthly_cash_flow.total_income)} and expenses ${money(monthly_cash_flow.total_expenses)}` +
    (topCategories ? `. Largest categories: ${topCategories}` : "");

  // Cash flow: the one place category colours appear. Income leads in the accent,
  // pass-through nodes stay neutral, categories keep the colours their owners chose
  // (resolved to concrete values, since the chart canvas can't read CSS variables).
  const categoryColors = new Map(
    category_spending
      .filter((c) => c.category_id !== "uncategorized")
      .map((c) => [c.category_name, resolveCategoryColor(c.category_color)])
  );
  const nodeColor = (name: string): string => {
    if (/income/i.test(name)) return chartTheme.accentColor;
    if (/savings/i.test(name)) return chartTheme.positiveColor;
    return categoryColors.get(name) || chartTheme.neutralColor;
  };

  // Room on the right for the category names: as wide as the longest one, up
  // to a cap. A longer name wraps onto a second line (then ends in an
  // ellipsis; the tooltip and Top categories show it in full), and the nodes
  // are spaced by the label height so wrapped names never run into each other.
  const sankeyLabelWidths = sankey.nodes.map((n) =>
    measureText(n.name, chartTheme.labelFontSize, chartTheme.fontFamily) * 1.1,
  );
  const sankeyLabelRoom = Math.min(isPhone ? 150 : 280, Math.max(48, ...sankeyLabelWidths) + 16);
  const sankeyLabelLines = Math.min(
    2,
    Math.max(1, ...sankeyLabelWidths.map((w) => Math.ceil(w / (sankeyLabelRoom - 12)))),
  );
  const sankeyLineHeight = Math.round(chartTheme.labelFontSize * 1.25);

  const sankeyOptions = {
    backgroundColor: "transparent",
    tooltip: {
      ...chartTooltip(chartTheme),
      trigger: "item",
      triggerOn: "mousemove",
      formatter: (params: any) => {
        if (params.dataType === "edge") {
          return `${escapeHtml(params.data.source)} → ${escapeHtml(params.data.target)}<div style="margin-top:4px;font-family:${chartTheme.figureFontFamily}">${formatMoney(Number(params.data.value))}</div>`;
        }
        return `${escapeHtml(params.name)}<div style="margin-top:4px;font-family:${chartTheme.figureFontFamily}">${formatMoney(Number(params.value || 0))}</div>`;
      },
    },
    series: [
      {
        type: "sankey",
        layout: "none",
        left: 0,
        right: sankeyLabelRoom,
        top: 8,
        bottom: 8 + (sankeyLabelLines - 1) * sankeyLineHeight,
        nodeWidth: 8,
        nodeGap: sankeyLabelLines * sankeyLineHeight + 6,
        emphasis: { focus: "adjacency" },
        data: sankey.nodes.map((n) => ({
          name: n.name,
          itemStyle: { color: nodeColor(n.name) },
        })),
        links: sankey.links.map((l) => ({
          source: sankey.nodes[l.source]?.name || "Unknown",
          target: sankey.nodes[l.target]?.name || "Unknown",
          value: l.value,
        })),
        lineStyle: { color: "target", curveness: 0.5, opacity: 0.18 },
        label: {
          color: chartTheme.textColor,
          fontSize: chartTheme.labelFontSize,
          fontFamily: chartTheme.fontFamily,
          width: sankeyLabelRoom - 12,
          overflow: "break",
          lineHeight: sankeyLineHeight,
          height: sankeyLabelLines * sankeyLineHeight,
          lineOverflow: "truncate",
        },
        itemStyle: { borderWidth: 0, borderRadius: 2 },
      },
    ],
  };

  return (
    <section className={`${section} ${className ?? ""}`}>
      <div className={sectionHeader}>
        <h2 className={sectionTitle}>Cash flow</h2>
        <p className={sectionSub}>
          {pastName ? `Where income went in ${pastName}` : "Where this month's income went"}
        </p>
      </div>
      {sankey.links.length > 0 ? (
        <LazyChart option={sankeyOptions} ariaLabel={cashFlowSummary} className={sankeyLabelLines > 1 ? "h-[28rem]" : "h-80"} />
      ) : (
        <div className={`h-80 px-4 flex flex-col items-center justify-center gap-4 text-center ${loneText}`}>
          <p>No income or spending recorded {when}</p>
          {canEdit && (
            <button
              onClick={() => onNavigate("ingestion")}
              className={primaryButton}
            >
              Import statements
            </button>
          )}
        </div>
      )}
    </section>
  );
};
