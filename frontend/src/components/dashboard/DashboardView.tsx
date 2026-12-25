import React, { useEffect } from "react";
import { LazyChart } from "../common/LazyChart";
import { AccountIcon } from "../common/AccountIcon";
import { Money } from "../common/Money";
import { Figures } from "../common/Figures";
import { Stat, Stats } from "../common/Stat";
import { CategoryChip } from "../common/CategoryChip";
import { AccountFilterBar } from "./AccountFilterBar";
import { CreditUsage } from "../accounts/CreditUsage";
import { isAssetAccount } from "../../constants/canadianAccountTypes";
import { useChartTheme } from "../../hooks/useChartTheme";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { useCanEdit } from "../../hooks/useSession";
import { resolveCategoryColor } from "../../constants/categoryStyle";
import { formatMoney, formatMoneyCompact, formatPercent, getDateLocale, escapeHtml, joinNaturally } from "../../utils/format";
import type { Account, DashboardAnalyticsResponse } from "../../types";
import {
  loneText,
  scrollList,
  pageStack,
  primaryButton,
  secondaryButton,
  section,
  sectionHeader,
  sectionSub,
  sectionTitle,
  wrapOnPhone,
} from "../common/ui";

interface DashboardViewProps {
  analytics: DashboardAnalyticsResponse | null;
  accounts: Account[];
  onNavigate: (tab: string) => void;
  /** Accounts left out of every figure (persisted as a preference). */
  hiddenAccountIds?: readonly string[];
  onHiddenAccountsChange?: (ids: string[]) => void;
  /** Why the figures could not be loaded; shown with a Retry button when there are no figures yet. */
  error?: string | null;
  onRetry?: () => void;
}

let measureCanvas: HTMLCanvasElement | undefined;
/** Width in pixels of a chart label, so the chart can leave room for it. */
function measureText(text: string, size: number, family: string): number {
  measureCanvas ??= document.createElement("canvas");
  const ctx = measureCanvas.getContext("2d");
  if (!ctx) return text.length * size * 0.6;
  ctx.font = `${size}px ${family}`;
  return ctx.measureText(text).width;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  analytics,
  accounts,
  onNavigate,
  hiddenAccountIds = [],
  onHiddenAccountsChange,
  error = null,
  onRetry,
}) => {
  useEffect(() => {
    const previous = document.title;
    document.title = "Dashboard · Folio";
    return () => {
      document.title = previous;
    };
  }, []);
  const chartTheme = useChartTheme();
  const canEdit = useCanEdit();
  const isPhone = useIsPhone();
  const hidden = new Set(hiddenAccountIds);
  const hiddenCount = accounts.filter((a) => hidden.has(a.id)).length;

  if (!analytics && error) {
    return (
      <div className={`max-w-[1440px] mx-auto ${pageStack}`}>
        <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main">Dashboard</h1>
        <div role="alert" className="px-4 py-12 text-center">
          <div className={sectionTitle}>Couldn't load the dashboard</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto break-words">{error}</p>
          {onRetry && (
            <div className="mt-6">
              <button type="button" onClick={onRetry} className={secondaryButton}>
                Retry
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (!analytics) {
    return (
      <div className={`max-w-[1440px] mx-auto ${pageStack}`}>
        <h1 className="sr-only">Dashboard</h1>
        <div role="status" aria-busy="true" className={`flex items-center justify-center h-64 ${loneText}`}>
          <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)] mr-3"></div>
          Loading dashboard
        </div>
      </div>
    );
  }

  const unconverted = analytics.unconverted_currencies ?? [];
  const noAccounts = accounts.length === 0;
  const allHidden = accounts.length > 0 && hiddenCount === accounts.length;

  const { monthly_cash_flow, net_worth_history, category_spending, sankey } = analytics;

  const monthTitle = new Date().toLocaleDateString(getDateLocale(), { month: "long", year: "numeric" });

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
  const topCategories = category_spending
    .slice(0, 5)
    .map((c) => `${c.category_name} ${money(c.amount)}`)
    .join(", ");
  const cashFlowSummary =
    `This month, income ${money(monthly_cash_flow.total_income)} and expenses ${money(monthly_cash_flow.total_expenses)}` +
    (topCategories ? `. Largest categories: ${topCategories}` : "");
  const thisMonth = netWorths[netWorths.length - 1] ?? null;
  const lastMonth = netWorths[netWorths.length - 2] ?? null;
  const monthChange = thisMonth !== null && lastMonth !== null ? thisMonth - lastMonth : null;

  const accountNames = (ids: string[] | undefined) =>
    (ids ?? []).flatMap((id) => accounts.find((a) => a.id === id)?.name ?? []);
  const estimatedNames = accountNames(analytics.net_worth_estimated_account_ids);
  const missingNames = accountNames(analytics.net_worth_missing_account_ids);

  // A known month between two unknown ones has no line to sit on, so it gets a dot.
  const isAlone = (i: number) =>
    netWorths[i] !== null && (netWorths[i - 1] ?? null) === null && (netWorths[i + 1] ?? null) === null;
  const hasLonePoint = netWorths.some((_, i) => isAlone(i));

  const tooltipBase = {
    backgroundColor: chartTheme.tooltipBg,
    borderColor: chartTheme.tooltipBorder,
    borderWidth: 1,
    padding: [8, 12],
    extraCssText: "border-radius: 8px; box-shadow: none;",
    textStyle: { color: chartTheme.tooltipText, fontSize: chartTheme.labelFontSize, fontFamily: chartTheme.fontFamily },
  };

  // Net worth: the main chart. One accent line on a ruled monthly grid.
  const netWorthOptions = {
    backgroundColor: "transparent",
    tooltip: {
      ...tooltipBase,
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
      ...tooltipBase,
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
    <div className={`max-w-[1440px] mx-auto ${pageStack}`}>
      {/* Header: the month and where net worth stands */}
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main">Dashboard</h1>
          <p className="mt-1 text-sm text-sub">
            {monthTitle}
            {" · "}
            {hiddenCount === 0 ? (
              "Household overview"
            ) : (
              <>
                <span className="tabular-nums">
                  {accounts.length - hiddenCount} of {accounts.length}
                </span>{" "}
                accounts
                {onHiddenAccountsChange && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      onClick={() => onHiddenAccountsChange([])}
                      className="text-accent-subtle hover:underline underline-offset-4 cursor-pointer"
                    >
                      Show all
                    </button>
                  </>
                )}
              </>
            )}
          </p>
        </div>
        <div className="min-w-0 text-main">
          <div className="text-sm text-sub">Net worth</div>
          <Money value={analytics.current_net_worth} size="hero" className="block mt-1" />
          {monthChange !== null && (
            <div className="mt-2 text-sm text-sub">
              <Money value={monthChange} signed cents={false} /> vs last month
            </div>
          )}
          <Figures
            className="mt-2"
            cents={false}
            items={[
              { label: "Assets", value: analytics.total_assets },
              { label: "Debt", value: analytics.total_liabilities, tone: "plain" },
            ]}
          />
          {unconverted.length > 0 && (
            <p className="mt-2 text-sm text-sub break-words">
              Not included: balances in {joinNaturally(unconverted)} (no exchange rate yet).
            </p>
          )}
        </div>
      </header>

      {onHiddenAccountsChange && (
        <AccountFilterBar
          accounts={accounts}
          hiddenAccountIds={hiddenAccountIds}
          onHiddenAccountsChange={onHiddenAccountsChange}
        />
      )}

      {noAccounts && (
        <div className="px-4 py-16 text-center">
          <div className={sectionTitle}>No accounts yet</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto">
            {canEdit
              ? "Add an account or import a statement and your net worth, cash flow and spending will appear here."
              : "Net worth, cash flow and spending will appear here once there are accounts you can see."}
          </p>
          {canEdit && (
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <button type="button" onClick={() => onNavigate("accounts")} className={primaryButton}>
                Add an account
              </button>
              <button type="button" onClick={() => onNavigate("ingestion")} className={secondaryButton}>
                Import statements
              </button>
            </div>
          )}
        </div>
      )}

      {allHidden && (
        <div className="px-4 py-16 text-center">
          <div className={sectionTitle}>Every account is hidden</div>
          <p className="mt-2 text-base text-sub max-w-md mx-auto">
            The filter above leaves out all {accounts.length} accounts, so there is nothing to total.
          </p>
          {onHiddenAccountsChange && (
            <div className="mt-6">
              <button type="button" onClick={() => onHiddenAccountsChange([])} className={secondaryButton}>
                Show all accounts
              </button>
            </div>
          )}
        </div>
      )}

      {!noAccounts && !allHidden && (
      <>
      {/* Main chart */}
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

      {/* This month */}
      <section className={section} aria-labelledby="this-month">
        <h2 id="this-month" className={`${sectionTitle} ${sectionHeader}`}>This month</h2>
        <Stats className="text-main">
          <Stat label="Income" value={monthly_cash_flow.total_income} caption="Everything that came in" />
          <Stat label="Expenses" value={monthly_cash_flow.total_expenses} caption="Fixed and variable" />
          <Stat
            label="Net savings"
            value={monthly_cash_flow.net_savings}
            signed
            caption={<span className="tabular-nums">{formatPercent(monthly_cash_flow.savings_rate)} of income</span>}
          />
        </Stats>
      </section>

      {/* Cash flow + categories */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-12 lg:gap-16">
        <section className={`${section} lg:col-span-2`}>
          <div className={sectionHeader}>
            <h2 className={sectionTitle}>Cash flow</h2>
            <p className={sectionSub}>Where this month's income went</p>
          </div>
          {sankey.links.length > 0 ? (
            <LazyChart option={sankeyOptions} ariaLabel={cashFlowSummary} className={sankeyLabelLines > 1 ? "h-[28rem]" : "h-80"} />
          ) : (
            <div className={`h-80 px-4 flex flex-col items-center justify-center gap-4 text-center ${loneText}`}>
              <p>No income or spending recorded this month</p>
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

        <section className={`${section} flex flex-col`}>
          <div className={sectionHeader}>
            <h2 className={sectionTitle}>Top categories</h2>
            <p className={sectionSub}>Spending this month</p>
          </div>
          <div className={`money-stack flex-1 flex flex-col gap-5 md:overflow-y-auto md:max-h-72 ${scrollList}`}>
            {category_spending.length > 0 ? (
              category_spending.map((cat) => (
                <div key={cat.category_id}>
                  <div className="flex items-start justify-between gap-3 text-sm">
                    <div className="min-w-0">
                      <CategoryChip
                        category={
                          cat.category_id === "uncategorized"
                            ? null
                            : { name: cat.category_name, color: cat.category_color, icon: cat.category_icon }
                        }
                      />
                    </div>
                    <div className="shrink-0 flex items-baseline gap-2">
                      <Money value={cat.amount} cents={false} className="text-sub" />
                      <span className="w-11 text-right text-sm tabular-nums text-sub">
                        {formatPercent(cat.percentage)}
                      </span>
                    </div>
                  </div>
                  <div className="mt-2 h-1.5 rounded-full bg-surface-subtle overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.min(cat.percentage, 100)}%`,
                        backgroundColor: "var(--text-secondary)",
                      }}
                    />
                  </div>
                </div>
              ))
            ) : (
              <div className={`h-full py-8 flex items-center justify-center text-center ${loneText}`}>
                No spending this month
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Accounts */}
      <section className={section}>
        <div className={`flex items-baseline justify-between ${sectionHeader}`}>
          <h2 className={sectionTitle}>Accounts</h2>
          <button
            type="button"
            onClick={() => onNavigate("accounts")}
            className="min-h-11 md:min-h-0 px-2 -mr-2 text-base md:text-sm font-semibold text-accent-subtle hover:underline underline-offset-4 cursor-pointer"
          >
            View all
          </button>
        </div>
        <ul className={`money-stack border-y border-subtle divide-y divide-[var(--border-subtle)] md:max-h-96 md:overflow-y-auto ${scrollList}`}>
          {accounts.map((acc) => {
            const isLiability = !isAssetAccount(acc.type);
            const isHidden = hidden.has(acc.id);
            // A liability below zero is money the lender owes back, not debt.
            const inCredit = isLiability && acc.current_balance < 0;
            return (
              <li
                key={acc.id}
                className={`flex items-center justify-between gap-4 min-h-16 py-3 text-main transition-opacity ${
                  isHidden ? "opacity-50" : ""
                }`}
                title={isHidden ? "Not counted on the dashboard" : undefined}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <AccountIcon type={acc.type} icon={acc.icon} color={acc.color} size="md" />
                  <div className="min-w-0">
                    <div className={`text-base text-main ${wrapOnPhone}`}>{acc.name}</div>
                    {(isLiability || acc.institution || acc.account_number_mask) && (
                      <div className={`text-sm text-sub ${wrapOnPhone}`}>
                        {[
                          isLiability ? (inCredit ? "In credit" : "Debt") : "",
                          [acc.institution, acc.account_number_mask ? `··${acc.account_number_mask}` : ""]
                            .filter(Boolean)
                            .join(" "),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    )}
                    {(acc.interest_rate || acc.credit_limit) ? (
                      <div className="text-sm text-sub flex flex-wrap items-center gap-x-1.5">
                        {acc.interest_rate ? <span>{acc.interest_rate}% APR</span> : null}
                        {acc.interest_rate && acc.credit_limit ? <span aria-hidden="true">·</span> : null}
                        {acc.credit_limit ? (
                          <CreditUsage compact balance={acc.current_balance} limit={acc.credit_limit} currency={acc.currency} />
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </div>
                <Money
                  value={isLiability ? Math.abs(acc.current_balance) : acc.current_balance}
                  tone={isLiability ? "plain" : "auto"}
                  currency={acc.currency}
                  className="text-base text-right shrink-0"
                />
              </li>
            );
          })}
        </ul>
      </section>
      </>
      )}
    </div>
  );
};
