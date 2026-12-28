import React, { useState, useEffect, useMemo, useCallback, useRef, useId } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { LazyChart } from "../common/LazyChart";
import { Money } from "../common/Money";
import { Stat, Stats } from "../common/Stat";
import { NumberField } from "../common/NumberField";
import { useChartTheme } from "../../hooks/useChartTheme";
import { formatMoney, formatMoneyCompact, formatDate, escapeHtml, joinNaturally, todayIsoDate } from "../../utils/format";
import type { CashFlowForecastResponse, ForecastEvent, ForecastPreferences } from "../../types";
import { api, errorMessage } from "../../services/api";
import { isPayAmount, isPayDate, updateForecastPrefs, useForecastPrefs } from "../../utils/forecastPrefs";
import { navigate } from "../../utils/route";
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
type PayCycle = NonNullable<ForecastPreferences["pay_cycle"]>;

/** Quiet time after the last keystroke before a typed amount is asked about. */
export const PAY_AMOUNT_DELAY_MS = 400;

const EVENT_LABELS: Record<ForecastEvent["event_type"], string> = {
  INCOME: "Income",
  MORTGAGE: "Mortgage",
  LOAN: "Loan",
  BILL: "Bill",
  CARD: "Card payment",
  EXPENSE: "Expense",
};

export const CashFlowForecastView: React.FC = () => {
  const chartTheme = useChartTheme();

  // Only what the person chose is kept; everything else is the server's default.
  const prefs = useForecastPrefs();
  const days = prefs.days ?? 60;
  const paySchedule: PayCycle = prefs.pay_cycle ?? "BI_WEEKLY";
  const hasPaycheque = paySchedule !== "NONE";
  const ownAmount = prefs.pay_amount;
  const savedPayDate = prefs.next_pay_date;

  // The amount asked about trails the typing, so each keystroke isn't a request.
  const [sentAmount, setSentAmount] = useState(ownAmount);
  useEffect(() => {
    if (sentAmount === ownAmount) return;
    const timer = window.setTimeout(() => setSentAmount(ownAmount), PAY_AMOUNT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [ownAmount, sentAmount]);

  // What is in a field but can't be saved yet (a zero, a half-typed date).
  const [unusableAmount, setUnusableAmount] = useState<number | null>(null);
  const [dateDraft, setDateDraft] = useState<string | null>(null);

  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const scheduleId = useId();
  const paycheckId = useId();
  const paycheckHintId = useId();
  const payDateId = useId();
  const windowLabelId = useId();
  const paycheckRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const previous = document.title;
    document.title = "Cash flow · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const latestRequest = useRef(0);
  const loadForecast = useCallback(async () => {
    const request = ++latestRequest.current;
    setIsLoading(true);
    try {
      const data = await api.getCashFlowForecast({
        days,
        pay_cycle: paySchedule,
        pay_amount: hasPaycheque ? sentAmount : undefined,
        next_pay_date: hasPaycheque ? savedPayDate : undefined,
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
  }, [days, paySchedule, hasPaycheque, sentAmount, savedPayDate]);

  useEffect(() => {
    loadForecast();
  }, [loadForecast]);

  // A saved payday that has passed still counts from there; show the coming one.
  const shownPayDate =
    savedPayDate && savedPayDate >= todayIsoDate() ? savedPayDate : forecast?.next_pay_date ?? "";

  const months = forecast?.averaged_months;
  let paycheckHint: string | null = null;
  if (hasPaycheque && ownAmount === undefined && unusableAmount === null && forecast) {
    if (months === 0) {
      paycheckHint =
        "Pay can't be estimated until there is a complete month of transactions. Enter your own to include it.";
    } else if (forecast.pay_is_estimate && forecast.pay_amount !== undefined) {
      const span = months === 1 ? "month" : `${months} months`;
      paycheckHint = `Estimated from your last ${span}: ${formatMoney(forecast.pay_amount)}. Enter your own to replace it.`;
    }
  }

  const takeEstimate = () => {
    setUnusableAmount(null);
    setSentAmount(undefined);
    updateForecastPrefs({ pay_amount: undefined });
    // The button goes away: leave focus on the field it emptied.
    paycheckRef.current?.querySelector("input")?.focus();
  };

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
  const cardsAtMonthEnd = forecast?.cards_without_due_day ?? [];
  const dailySpending = forecast?.daily_spending ?? 0;
  const paysCards = forecast?.events.some((ev) => ev.event_type === "CARD") ?? false;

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
              Projected cash from your pay, bills, loan and card payments, and everyday spending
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
                  onClick={() => updateForecastPrefs({ days: d as ForecastPreferences["days"] })}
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
              onChange={(e) => updateForecastPrefs({ pay_cycle: e.target.value as PayCycle })}
              className={inputClass}
            >
              <option value="BI_WEEKLY">Bi-weekly (26 pay periods a year)</option>
              <option value="SEMI_MONTHLY">Semi-monthly (15th and month-end)</option>
              <option value="MONTHLY">Monthly</option>
              <option value="NONE">No paycheque</option>
            </select>
          </div>

          <div ref={paycheckRef} className="min-w-0">
            <label htmlFor={paycheckId} className={fieldLabel}>
              Expected net paycheque
            </label>
            <NumberField
              id={paycheckId}
              step="50"
              min="0"
              value={unusableAmount ?? ownAmount ?? null}
              disabled={!hasPaycheque}
              aria-describedby={paycheckHint ? paycheckHintId : undefined}
              onValueChange={(v) => {
                setUnusableAmount(v === null || isPayAmount(v) ? null : v);
                updateForecastPrefs({ pay_amount: isPayAmount(v) ? v : undefined });
              }}
              className={`${inputClass} tabular-nums`}
            />
            {paycheckHint && (
              <p id={paycheckHintId} className="mt-1 text-sm text-sub break-words">
                {paycheckHint}
              </p>
            )}
            {hasPaycheque && ownAmount !== undefined && (
              <button type="button" onClick={takeEstimate} className={`${secondaryButton} mt-1`}>
                Use the estimate
              </button>
            )}
          </div>

          <div className="min-w-0">
            <label htmlFor={payDateId} className={fieldLabel}>
              Next paycheque date
            </label>
            <input
              id={payDateId}
              type="date"
              value={dateDraft ?? shownPayDate}
              disabled={!hasPaycheque}
              onChange={(e) => {
                const value = e.target.value;
                setDateDraft(value);
                // Emptied goes back to the default; a half-typed year is not saved.
                if (value === "" || isPayDate(value)) updateForecastPrefs({ next_pay_date: value || undefined });
              }}
              onBlur={() => setDateDraft(null)}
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
      {cardsAtMonthEnd.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p role="status" className="min-w-0 text-sm text-sub break-words">
            Paid at month end here: {joinNaturally(cardsAtMonthEnd)}. Set a payment due day on the Accounts page to
            place {cardsAtMonthEnd.length === 1 ? "it" : "them"} correctly.
          </p>
          <button type="button" onClick={() => navigate("accounts")} className={secondaryButton}>
            Open Accounts
          </button>
        </div>
      )}
      {dailySpending > 0 && (
        <p className="text-sm text-sub break-words">
          Everyday spending is estimated at {formatMoney(dailySpending)} a day. Bills and loans listed below are not
          part of it.
        </p>
      )}
      {months === 0 && (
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
          ) : null}
        </div>
      </section>

      {/* Paydays and scheduled payments */}
      {forecast && forecast.events.length > 0 && (
        <section className={section}>
          <div className={sectionHeader}>
            <h2 className={sectionTitle}>
              Upcoming scheduled events{" "}
              <span className="tabular-nums text-base font-normal text-sub">{forecast.events.length}</span>
            </h2>
            <p className={sectionSub}>Paydays, bills, loan and card payments</p>
            {paysCards && (
              <p className="mt-1 text-sm text-sub break-words">
                Each card's whole balance is assumed to be paid on its due date.
              </p>
            )}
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
                  <th className="h-10 px-3 w-40 font-normal">Type</th>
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
