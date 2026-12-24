import React, { useState, useEffect, useMemo, useCallback, useRef, useId } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { LazyChart } from "../common/LazyChart";
import { Money } from "../common/Money";
import { Stat, Stats } from "../common/Stat";
import { NumberField } from "../common/NumberField";
import { useChartTheme } from "../../hooks/useChartTheme";
import { formatMoney, formatMoneyCompact, formatDate, escapeHtml, joinNaturally, localIsoDate } from "../../utils/format";
import type { CashFlowForecastResponse } from "../../types";
import { api, errorMessage } from "../../services/api";
import {
  fieldLabel,
  inputClass as baseInput,
  labelText,
  loneText,
  pageStack,
  secondaryButton,
  section,
  sectionHeader,
  sectionSub,
  sectionTitle,
  segmentButton,
  segmentTrack,
} from "../common/ui";

const inputClass = `${baseInput} disabled:opacity-50`;

type Forecast = CashFlowForecastResponse;

const EVENT_LABELS: Record<string, string> = {
  INCOME: "Income",
  MORTGAGE: "Mortgage",
  LOAN: "Loan",
  EXPENSE: "Expense",
};

export const CashFlowForecastView: React.FC = () => {
  const chartTheme = useChartTheme();

  const [days, setDays] = useState<number>(60);
  const [paySchedule, setPaySchedule] = useState<"BI_WEEKLY" | "SEMI_MONTHLY" | "MONTHLY" | "NONE">(
    "BI_WEEKLY"
  );
  // Starts empty: a made-up paycheck would make the forecast look like the person's own.
  const [expectedPaycheck, setExpectedPaycheck] = useState<number | null>(null);
  const [nextPayDate, setNextPayDate] = useState<string>(() => {
    // Default next pay date to upcoming Friday
    const d = new Date();
    const day = d.getDay();
    const diff = (5 - day + 7) % 7 || 7;
    d.setDate(d.getDate() + diff);
    return localIsoDate(d);
  });

  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const scheduleId = useId();
  const paycheckId = useId();
  const payDateId = useId();
  const windowLabelId = useId();

  useEffect(() => {
    const previous = document.title;
    document.title = "Cash flow · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const hasPaycheck = paySchedule !== "NONE";
  // What the forecast still needs from the person before it can run.
  const missingInput = !hasPaycheck
    ? null
    : expectedPaycheck === null
    ? "Enter your expected paycheck to see the forecast."
    : !nextPayDate
    ? "Choose your next paycheck date to see the forecast."
    : null;

  const latestRequest = useRef(0);
  const loadForecast = useCallback(async () => {
    const request = ++latestRequest.current;
    setIsLoading(true);
    try {
      const data = await api.getCashFlowForecast({
        days,
        pay_cycle: paySchedule,
        pay_amount: hasPaycheck ? expectedPaycheck ?? 0 : 0,
        next_pay_date: hasPaycheck ? nextPayDate : undefined,
      });
      if (request !== latestRequest.current) return;
      setForecast(data);
      setError(null);
    } catch (err) {
      if (request !== latestRequest.current) return;
      setError(errorMessage(err));
    } finally {
      if (request === latestRequest.current) setIsLoading(false);
    }
  }, [days, paySchedule, hasPaycheck, expectedPaycheck, nextPayDate]);

  useEffect(() => {
    if (missingInput) {
      // Wait for the missing value; drop any answer still on its way.
      latestRequest.current++;
      setForecast(null);
      setError(null);
      setIsLoading(false);
      return;
    }
    loadForecast();
  }, [loadForecast, missingInput]);

  const endingCash = forecast?.points.at(-1)?.projected_balance ?? forecast?.starting_balance ?? 0;

  // What the chart says, for people who can't see it.
  const chartLabel = useMemo(() => {
    if (!forecast || forecast.points.length === 0) return "Projected cash balance over the forecast";
    const first = forecast.points[0].date;
    const last = forecast.points[forecast.points.length - 1].date;
    return `Projected balance from ${formatDate(first, "month")} to ${formatDate(last, "month")}, lowest ${formatMoney(
      forecast.lowest_projected_balance,
      { cents: false }
    )} on ${formatDate(forecast.lowest_balance_date, "month")}`;
  }, [forecast]);
  const unconverted = forecast?.unconverted_currencies ?? [];
  const loansLeftOut = forecast?.loans_not_included ?? [];

  // ECharts line chart configuration
  const chartOptions = useMemo(() => {
    if (!forecast || forecast.points.length === 0) {
      return {};
    }

    const dates = forecast.points.map((d) => d.date);
    const balances = forecast.points.map((d) => d.projected_balance);

    return {
      backgroundColor: "transparent",
      tooltip: {
        trigger: "axis",
        backgroundColor: chartTheme.tooltipBg,
        borderColor: chartTheme.tooltipBorder,
        borderWidth: 1,
        padding: [8, 12],
        extraCssText: "border-radius: 8px; box-shadow: none;",
        textStyle: { color: chartTheme.tooltipText, fontSize: chartTheme.labelFontSize, fontFamily: chartTheme.fontFamily },
        axisPointer: { type: "line", lineStyle: { color: chartTheme.axisLineColor } },
        formatter: (params: any[]) => {
          if (!params || params.length === 0) return "";
          const idx = params[0].dataIndex;
          const pt = forecast.points[idx];
          let html = `<div style="color:${chartTheme.subtleTextColor}">${formatDate(pt.date, "medium")}</div>`;
          html += `<div style="margin-top:4px">Balance <span style="font-family:${chartTheme.figureFontFamily};color:${
            pt.projected_balance >= 0 ? chartTheme.tooltipText : chartTheme.negativeColor
          }">${formatMoney(pt.projected_balance)}</span></div>`;
          html += `<div>Day <span style="font-family:${chartTheme.figureFontFamily};color:${
            pt.daily_net >= 0 ? chartTheme.positiveColor : chartTheme.tooltipText
          }">${formatMoney(pt.daily_net, { signed: true })}</span></div>`;
          if (pt.notes.length > 0) {
            html += `<div style="margin-top:6px;padding-top:6px;border-top:1px solid ${chartTheme.gridLineColor};font-size:11px;color:${chartTheme.subtleTextColor}">Scheduled</div>`;
            pt.notes.forEach((note) => {
              html += `<div style="font-size:11px">${escapeHtml(note)}</div>`;
            });
          }
          return html;
        },
      },
      grid: { left: 8, right: 16, bottom: 8, top: 24, containLabel: true },
      xAxis: {
        type: "category",
        data: dates,
        axisLine: { lineStyle: { color: chartTheme.axisLineColor } },
        axisTick: { show: false },
        axisLabel: {
          color: chartTheme.subtleTextColor,
          fontSize: chartTheme.axisFontSize,
          fontFamily: chartTheme.figureFontFamily,
          margin: 12,
          formatter: (val: string) => formatDate(val, "month"),
        },
      },
      yAxis: {
        type: "value",
        axisLine: { show: false },
        splitLine: { lineStyle: { color: chartTheme.gridLineColor } },
        axisLabel: {
          color: chartTheme.subtleTextColor,
          fontSize: chartTheme.axisFontSize,
          fontFamily: chartTheme.figureFontFamily,
          formatter: (v: number) => formatMoneyCompact(v),
        },
      },
      series: [
        {
          name: "Projected cash",
          type: "line",
          smooth: 0.3,
          showSymbol: false,
          symbolSize: 6,
          data: balances,
          itemStyle: { color: chartTheme.accentColor },
          lineStyle: { color: chartTheme.accentColor, width: 2 },
          areaStyle: { color: chartTheme.accentColor, opacity: 0.06 },
          markLine: {
            silent: true,
            symbol: "none",
            data: [
              {
                yAxis: 0,
                lineStyle: { color: chartTheme.negativeColor, type: "dashed", width: 1 },
                label: {
                  formatter: "Zero balance",
                  color: chartTheme.negativeColor,
                  fontSize: chartTheme.axisFontSize,
                  fontFamily: chartTheme.fontFamily,
                },
              },
            ],
          },
        },
      ],
    };
  }, [forecast, chartTheme]);

  return (
    <div className={pageStack}>
      {/* Parameters */}
      <section className={section}>
        <div className={`flex flex-col sm:flex-row sm:items-end justify-between gap-4 ${sectionHeader}`}>
          <div className="min-w-0">
            <h1 className={sectionTitle}>Cash flow</h1>
            <p className={sectionSub}>
              Projected cash from your pay schedule and scheduled loan payments
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span id={windowLabelId} className={labelText}>
              Forecast window
            </span>
            <div role="group" aria-labelledby={windowLabelId} className={segmentTrack}>
              {[30, 60, 90].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDays(d)}
                  aria-pressed={days === d}
                  className={segmentButton(days === d)}
                >
                  {d} days
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Inputs grid */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-6 gap-y-5">
          <div className="min-w-0">
            <label htmlFor={scheduleId} className={fieldLabel}>
              Pay schedule
            </label>
            <select
              id={scheduleId}
              value={paySchedule}
              onChange={(e) =>
                setPaySchedule(
                  e.target.value as "BI_WEEKLY" | "SEMI_MONTHLY" | "MONTHLY" | "NONE"
                )
              }
              className={inputClass}
            >
              <option value="BI_WEEKLY">Bi-weekly (26 pay periods a year)</option>
              <option value="SEMI_MONTHLY">Semi-monthly (15th and month-end)</option>
              <option value="MONTHLY">Monthly (1st of the month)</option>
              <option value="NONE">No paycheck</option>
            </select>
          </div>

          <div className="min-w-0">
            <label htmlFor={paycheckId} className={fieldLabel}>
              Expected net paycheck
            </label>
            <NumberField
              id={paycheckId}
              step="50"
              min="0"
              value={expectedPaycheck}
              disabled={paySchedule === "NONE"}
              onValueChange={setExpectedPaycheck}
              className={`${inputClass} tabular-nums`}
            />
          </div>

          <div className="min-w-0">
            <label htmlFor={payDateId} className={fieldLabel}>
              Next paycheck date
            </label>
            <input
              id={payDateId}
              type="date"
              value={nextPayDate}
              disabled={paySchedule === "NONE"}
              onChange={(e) => setNextPayDate(e.target.value)}
              className={`${inputClass} tabular-nums`}
            />
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="p-4 rounded-lg bg-negative-subtle text-base text-negative break-words flex flex-wrap items-center justify-between gap-3"
        >
          <p className="min-w-0 break-words">
            Couldn't build the forecast. {error}
          </p>
          <button type="button" onClick={loadForecast} disabled={isLoading} className={secondaryButton}>
            Retry
          </button>
        </div>
      )}

      {unconverted.length > 0 && (
        <p role="status" className="text-sm text-sub break-words">
          Not included: balances in {joinNaturally(unconverted)} (no exchange rate yet).
        </p>
      )}
      {loansLeftOut.length > 0 && (
        <p role="status" className="text-sm text-sub break-words">
          Not included: payments on {joinNaturally(loansLeftOut)}, because the payment schedule could not be worked
          out. Check the rate, payment and dates on the Loans page.
        </p>
      )}
      {forecast?.averaged_months === 0 && (
        <p role="status" className="text-sm text-sub break-words">
          Everyday spending is not included yet: it needs at least one complete month of transactions.
        </p>
      )}

      {/* Key figures, set straight on the page */}
      {forecast && (
        <Stats className="text-main">
          <Stat label="Starting cash" value={forecast.starting_balance} caption="Chequing and savings today" />
          <Stat
            label={`Ending cash after ${days} days`}
            value={endingCash}
            caption={
              <>
                <Money value={endingCash - forecast.starting_balance} signed /> net change
              </>
            }
          />
          <Stat
            label="Lowest projected balance"
            value={forecast.lowest_projected_balance}
            caption={
              <>
                On <span className="tabular-nums">{formatDate(forecast.lowest_balance_date, "medium")}</span>
              </>
            }
          />
        </Stats>
      )}

      {/* Warning if cash dips below zero */}
      {forecast && forecast.is_overdraft_risk && (
        <div className="p-4 rounded-lg bg-negative-subtle text-base text-negative flex items-start gap-3">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" strokeWidth={1.5} />
          <div className="min-w-0">
            <div className="font-semibold">Cash shortfall ahead</div>
            <p className="mt-1">
              Your projected cash drops to{" "}
              <Money value={forecast.lowest_projected_balance} /> on{" "}
              <span className="tabular-nums">{formatDate(forecast.lowest_balance_date, "medium")}</span>. To avoid overdraft
              fees or missed loan and mortgage payments, move funds from an emergency HISA or cut
              discretionary spending before that date.
            </p>
          </div>
        </div>
      )}

      {/* Daily cash curve chart */}
      <section className={section} aria-busy={isLoading}>
        <div className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 ${sectionHeader}`}>
          <h2 className={sectionTitle}>Projected cash, {days} days</h2>
          {isLoading && forecast && (
            <div role="status" className="flex items-center gap-2 text-sm text-sub">
              <RefreshCw className="w-4 h-4 animate-spin" strokeWidth={1.5} aria-hidden="true" />
              <span>Calculating…</span>
            </div>
          )}
        </div>

        <div className="min-h-72 w-full">
          {forecast && forecast.points.length > 0 ? (
            <div className="h-72">
              <LazyChart option={chartOptions} ariaLabel={chartLabel} className="h-full" />
            </div>
          ) : isLoading ? (
            <div role="status" className={`flex items-center justify-center h-72 px-4 text-center ${loneText}`}>
              Loading forecast…
            </div>
          ) : forecast ? (
            <div className={`flex flex-col items-center justify-center h-72 px-4 text-center gap-1 ${loneText}`}>
              <p className="font-semibold text-main">No cash to forecast yet</p>
              <p className="max-w-md break-words">
                The forecast starts from your chequing and savings balances. Add one of those accounts on the
                Accounts page and it will appear here.
              </p>
            </div>
          ) : error ? null : (
            <div role="status" className={`flex items-center justify-center h-72 px-4 text-center break-words ${loneText}`}>
              {missingInput ?? "No forecast yet"}
            </div>
          )}
        </div>
      </section>

      {/* Scheduled amortization and payroll events */}
      {forecast && forecast.events.length > 0 && (
        <section className={section}>
          <div className={sectionHeader}>
            <h2 className={sectionTitle}>
              Upcoming scheduled events{" "}
              <span className="tabular-nums text-base font-normal text-sub">{forecast.events.length}</span>
            </h2>
            <p className={sectionSub}>Loan payments and paydays</p>
          </div>

          {/* Mobile list (< md) */}
          <div className="money-stack block md:hidden divide-y divide-subtle border-y border-subtle">
            {forecast.events.map((ev, idx) => {
              const isIncome = ev.event_type === "INCOME";
              return (
                <div key={idx} className="py-3 flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-base text-main break-words">
                      {ev.description}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-sm text-sub">
                      <span className="tabular-nums">{formatDate(ev.date, "medium")}</span>
                      <span>·</span>
                      <span
                        className={`rounded-md px-1.5 py-0.5 text-sm ${
                          isIncome ? "bg-positive-subtle text-positive" : "bg-surface-subtle text-sub"
                        }`}
                      >
                        {EVENT_LABELS[ev.event_type] ?? ev.event_type}
                      </span>
                      {ev.account_name && (
                        <>
                          <span>·</span>
                          <span className="break-words">{ev.account_name}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <Money
                    value={isIncome ? ev.amount : -ev.amount}
                    signed
                    tone={isIncome ? "pos" : "neutral"}
                    className="text-base shrink-0"
                  />
                </div>
              );
            })}
          </div>

          {/* Desktop table (>= md) */}
          <div className="hidden md:block border-b border-subtle">
            <table className="money-stack w-full table-fixed text-left text-sm border-collapse">
              <thead>
                <tr className="border-y border-subtle text-sm text-sub">
                  <th className="h-10 pr-3 w-28 font-normal">Date</th>
                  <th className="h-10 px-3 w-28 font-normal">Type</th>
                  <th className="h-10 px-3 font-normal">Description</th>
                  <th className="hidden lg:table-cell h-10 px-3 w-[22%] font-normal">Account</th>
                  <th className="h-10 pl-3 w-32 font-normal text-right">Cash impact</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {forecast.events.map((ev, idx) => {
                  const isIncome = ev.event_type === "INCOME";
                  return (
                    <tr key={idx} className="bg-surface-hover transition-colors">
                      <td className="pr-3 py-3 tabular-nums text-sub break-words">{formatDate(ev.date, "medium")}</td>
                      <td className="px-3">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-sm ${
                            isIncome ? "bg-positive-subtle text-positive" : "bg-surface-subtle text-sub"
                          }`}
                        >
                          {EVENT_LABELS[ev.event_type] ?? ev.event_type}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-main min-w-0">
                        <div className="break-words">
                          {ev.description}
                        </div>
                        {ev.account_name && (
                          <div className="lg:hidden text-sm text-sub break-words">
                            {ev.account_name}
                          </div>
                        )}
                      </td>
                      <td className="hidden lg:table-cell px-3 text-sub">
                        <div className="break-words">
                          {ev.account_name || "—"}
                        </div>
                      </td>
                      <td className="pl-3 text-right">
                        <Money
                          value={isIncome ? ev.amount : -ev.amount}
                          signed
                          tone={isIncome ? "pos" : "neutral"}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
