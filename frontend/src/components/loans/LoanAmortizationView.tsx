import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { RefreshCw, Scale } from "lucide-react";
import { LazyChart } from "../common/LazyChart";
import { Money } from "../common/Money";
import { Stat, Stats } from "../common/Stat";
import { isLoanAccount } from "../../constants/canadianAccountTypes";
import { paymentFrequencyMeta } from "../../constants/paymentFrequency";
import { useChartTheme } from "../../hooks/useChartTheme";
import { useCanEdit } from "../../hooks/useSession";
import {
  formatDate,
  formatMoney,
  formatMoneyCompact,
  formatPercent,
  escapeHtml,
} from "../../utils/format";
import { addMonthsIso, formatYearsMonths, todayIsoDate } from "../../utils/loanMath";
import type { Account, AmortizationScheduleResponse } from "../../types";
import { api, errorMessage } from "../../services/api";
import { LoanPrepaymentsSection } from "./LoanPrepaymentsSection";
import { RenewTermModal, UpdateBalanceModal } from "./LoanTermDialogs";
import {
  chipTab,
  infoChip,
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
import { navigate, useRoute } from "../../utils/route";

interface LoanAmortizationViewProps {
  accounts: Account[];
  onDataModified?: () => void;
}

export const LoanAmortizationView: React.FC<LoanAmortizationViewProps> = ({
  accounts,
  onDataModified,
}) => {
  const chartTheme = useChartTheme();
  const canEdit = useCanEdit();
  const loanAccounts = accounts.filter((a) => isLoanAccount(a.type));

  // The loan chosen is in the address, so it can be linked to and survives a reload.
  const { account: selectedLoanId } = useRoute().params;
  // The schedule is kept with the loan it belongs to, so one loan's figures
  // never show under another's name while the next one loads.
  const [schedule, setSchedule] = useState<{ loanId: string; data: AmortizationScheduleResponse } | null>(null);
  const [loadError, setLoadError] = useState<{ loanId: string; message: string } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [scheduleScope, setScheduleScope] = useState<"UPCOMING" | "FULL">("UPCOMING");
  const [updateBalanceOpen, setUpdateBalanceOpen] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const latestRequest = useRef(0);

  const effectiveLoanId =
    loanAccounts.find((a) => a.id === selectedLoanId)?.id ?? loanAccounts[0]?.id ?? "";
  const selectedAccount = loanAccounts.find((a) => a.id === effectiveLoanId) ?? null;
  const scheduleData = schedule?.loanId === effectiveLoanId ? schedule.data : null;
  const scheduleError = loadError?.loanId === effectiveLoanId ? loadError.message : null;

  useEffect(() => {
    const previous = document.title;
    document.title = "Loans \u00b7 Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const fetchSchedule = useCallback(async (loanId: string) => {
    if (!loanId) return;
    const requestId = ++latestRequest.current;
    setIsLoading(true);
    setLoadError(null);
    try {
      const data = await api.getAmortizationSchedule(loanId);
      // A slower answer for a loan that is no longer the one on screen is dropped.
      if (requestId !== latestRequest.current) return;
      setSchedule({ loanId, data });
    } catch (err) {
      if (requestId !== latestRequest.current) return;
      console.error("Failed to load loan amortization schedule:", err);
      setSchedule(null);
      setLoadError({ loanId, message: errorMessage(err) });
    } finally {
      if (requestId === latestRequest.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!effectiveLoanId) return;
    fetchSchedule(effectiveLoanId);
  }, [effectiveLoanId, fetchSchedule]);

  const handleModified = () => {
    if (effectiveLoanId) fetchSchedule(effectiveLoanId);
    onDataModified?.();
  };

  const todayStr = todayIsoDate();
  const oneYearAheadStr = addMonthsIso(todayStr, 12) ?? todayStr;
  const isRevolving = !!scheduleData?.is_revolving;

  // Monthly aggregated chart for the next 12 months so weekly/bi-weekly loans
  // stay crisp and mid-life loans show the upcoming year from today.
  const next12Months = useMemo(() => {
    if (!scheduleData) return [];
    const rows = isRevolving
      ? scheduleData.schedule.slice(0, 12)
      : scheduleData.schedule.filter(
          (r) => r.payment_date >= todayStr && r.payment_date <= oneYearAheadStr,
        );
    const byMonth = new Map<
      string,
      { month: string; Principal: number; Extra: number; Interest: number; Escrow: number }
    >();
    for (const row of rows) {
      const key = row.payment_date.slice(0, 7);
      const bucket = byMonth.get(key) ?? {
        month: key,
        Principal: 0,
        Extra: 0,
        Interest: 0,
        Escrow: 0,
      };
      bucket.Principal = Math.round((bucket.Principal + row.principal) * 100) / 100;
      bucket.Extra = Math.round((bucket.Extra + (row.extra_principal ?? 0)) * 100) / 100;
      bucket.Interest = Math.round((bucket.Interest + row.interest) * 100) / 100;
      bucket.Escrow = Math.round((bucket.Escrow + row.escrow) * 100) / 100;
      byMonth.set(key, bucket);
    }
    return Array.from(byMonth.values()).slice(0, 12);
  }, [scheduleData, isRevolving, todayStr, oneYearAheadStr]);

  if (loanAccounts.length === 0) {
    return (
      <div className="px-4 py-16 text-center">
        <h1 className="font-display text-2xl font-semibold text-main">Loans</h1>
        <h2 className={`mt-6 ${sectionTitle}`}>No liability accounts yet</h2>
        <p className={`mt-2 max-w-md mx-auto ${loneText}`}>
          Add a mortgage, vehicle loan, or other liability account under Accounts to see its amortization schedule
        </p>
      </div>
    );
  }

  const hasEscrow = (scheduleData?.escrow_payment ?? 0) > 0;
  const hasChartExtra = next12Months.some((m) => m.Extra > 0);
  const minimumPct = scheduleData?.minimum_payment_percent;
  const projectedBalance = scheduleData?.schedule.at(-1)?.remaining_balance;
  const freqMeta = paymentFrequencyMeta(scheduleData?.payment_frequency);
  const todayBalance = scheduleData?.today_balance ?? scheduleData?.current_balance ?? 0;
  const balanceGap =
    scheduleData && !isRevolving
      ? Math.abs(todayBalance - (scheduleData.current_balance ?? 0)) > 1
      : false;
  const recurringExtraActive = (scheduleData?.prepayments ?? [])
    .filter(
      (p) =>
        p.type === "RECURRING_EXTRA" &&
        p.effective_date <= todayStr &&
        (!p.end_date || p.end_date >= todayStr),
    )
    .reduce((sum, p) => sum + p.amount, 0);

  const allScheduleRows = scheduleData?.schedule ?? [];
  const hasPastRows = !isRevolving && allScheduleRows.some((r) => r.payment_date < todayStr);
  const visibleRows =
    !isRevolving && scheduleScope === "UPCOMING" && hasPastRows
      ? allScheduleRows.filter((r) => r.payment_date >= todayStr)
      : allScheduleRows;
  const hasExtraColumn = visibleRows.some((r) => (r.extra_principal ?? 0) > 0);
  const firstUpcomingIdx =
    scheduleScope === "FULL" && hasPastRows
      ? visibleRows.findIndex((r) => r.payment_date >= todayStr)
      : -1;

  const chartLabel = (() => {
    const first = next12Months[0];
    const last = next12Months.at(-1);
    if (!first || !last) return "Principal and interest paid each month: no payments in the next 12 months";
    const range = `${formatDate(`${first.month}-01`, "monthYear")} to ${formatDate(`${last.month}-01`, "monthYear")}`;
    const from = formatMoney(first.Interest, { cents: false });
    const to = formatMoney(last.Interest, { cents: false });
    const trend =
      first.Interest === last.Interest
        ? `interest stays at ${from}`
        : `interest ${last.Interest < first.Interest ? "falls" : "rises"} from ${from} to ${to}`;
    return `Principal and interest paid each month, ${range}: ${trend}`;
  })();

  // ECharts stacked bar options: principal carries the accent, the rest stay neutral.
  const barOptions = {
    backgroundColor: "transparent",
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: chartTheme.tooltipBg,
      borderColor: chartTheme.tooltipBorder,
      borderWidth: 1,
      padding: [8, 12],
      extraCssText: "border-radius: 8px; box-shadow: none;",
      textStyle: {
        color: chartTheme.tooltipText,
        fontSize: chartTheme.labelFontSize,
        fontFamily: chartTheme.fontFamily,
      },
      formatter: (params: any[]) => {
        let total = 0;
        let content = `<div style="color: ${chartTheme.subtleTextColor}; margin-bottom: 4px;">${escapeHtml(params[0]?.name)}</div>`;
        params.forEach((p) => {
          total += Number(p.value || 0);
          content += `<div style="display: flex; justify-content: space-between; gap: 16px; font-size: 12px;">
            <span>${p.marker}${escapeHtml(p.seriesName)}</span>
            <span style="font-family: ${chartTheme.figureFontFamily};">${formatMoney(Number(p.value))}</span>
          </div>`;
        });
        content += `<div style="border-top: 1px solid ${chartTheme.gridLineColor}; margin-top: 4px; padding-top: 4px; display: flex; justify-content: space-between; gap: 16px; font-size: 12px;">
          <span>Total paid</span>
          <span style="font-family: ${chartTheme.figureFontFamily};">${formatMoney(total)}</span>
        </div>`;
        return content;
      },
    },
    legend: {
      top: 0,
      right: 8,
      icon: "circle",
      itemWidth: 8,
      itemHeight: 8,
      textStyle: { color: chartTheme.textColor, fontSize: chartTheme.axisFontSize },
    },
    grid: {
      left: 8,
      right: 16,
      bottom: 8,
      top: 32,
      containLabel: true,
    },
    xAxis: {
      type: "category",
      data: next12Months.map((m) => m.month),
      axisLine: { lineStyle: { color: chartTheme.axisLineColor } },
      axisTick: { show: false },
      axisLabel: {
        color: chartTheme.subtleTextColor,
        fontSize: chartTheme.axisFontSize,
        fontFamily: chartTheme.figureFontFamily,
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
        formatter: (val: number) => formatMoneyCompact(val),
      },
    },
    series: [
      {
        name: "Principal",
        type: "bar",
        stack: "total",
        itemStyle: { color: chartTheme.accentColor },
        data: next12Months.map((m) => m.Principal),
      },
      ...(hasChartExtra
        ? [
            {
              name: "Extra principal",
              type: "bar",
              stack: "total",
              itemStyle: { color: chartTheme.positiveColor ?? chartTheme.accentColor },
              data: next12Months.map((m) => m.Extra),
            },
          ]
        : []),
      {
        name: "Interest",
        type: "bar",
        stack: "total",
        itemStyle: { color: chartTheme.neutralColor },
        data: next12Months.map((m) => m.Interest),
      },
      ...(hasEscrow
        ? [
            {
              name: "Escrow",
              type: "bar",
              stack: "total",
              itemStyle: { color: chartTheme.axisLineColor },
              data: next12Months.map((m) => m.Escrow),
            },
          ]
        : []),
    ],
  };

  return (
    <div className={`max-w-7xl mx-auto ${pageStack}`}>
      <h1 className="font-display text-2xl font-semibold text-main">Loans</h1>
      {/* Loan selector + term actions */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className={segmentTrack} role="group" aria-label="Loan">
          {loanAccounts.map((acc) => (
            <button
              key={acc.id}
              type="button"
              onClick={() => navigate("loans", { account: acc.id }, { replace: true })}
              aria-pressed={effectiveLoanId === acc.id}
              className={`${chipTab(effectiveLoanId === acc.id)} -mb-px text-left break-words`}
            >
              {acc.name}
            </button>
          ))}
        </div>

        {canEdit && selectedAccount && !isRevolving && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setUpdateBalanceOpen(true)}
              className={secondaryButton}
            >
              <Scale className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
              Update balance
            </button>
            <button
              type="button"
              onClick={() => setRenewOpen(true)}
              className={secondaryButton}
            >
              <RefreshCw className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
              Renew term
            </button>
          </div>
        )}
      </div>

      {scheduleError ? (
        <div role="alert" className="rounded-xl bg-negative-subtle px-4 py-4">
          <p className="text-base md:text-sm text-main break-words">
            <span className="font-semibold">Couldn&rsquo;t load the schedule.</span> {scheduleError}
          </p>
          <button
            type="button"
            onClick={() => fetchSchedule(effectiveLoanId)}
            className={`${secondaryButton} mt-3`}
          >
            Retry
          </button>
        </div>
      ) : isLoading || !scheduleData ? (
        <div
          role="status"
          className={`flex items-center justify-center h-48 px-4 text-center ${loneText}`}
        >
          <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)] mr-3"></div>
          Calculating amortization schedule…
        </div>
      ) : (
        <>
          {scheduleData.negative_amortization && (
            <div role="alert" className="rounded-xl bg-negative-subtle px-4 py-3 text-sm text-negative">
              Your scheduled payment doesn&rsquo;t cover the interest for each period, so the balance will not amortize without a larger payment or prepayment.
            </div>
          )}

          {/* Key loan figures centered on today */}
          <Stats>
            <Stat
              label={isRevolving ? "Balance owing" : "Balance today"}
              caption={
                isRevolving ? (
                  "Revolving, so it goes up and down as you draw and repay"
                ) : (
                  <span className="flex flex-col gap-0.5">
                    {scheduleData.balance_as_of_date && scheduleData.balance_as_of != null ? (
                      <span>
                        As of {formatDate(scheduleData.balance_as_of_date)}:{" "}
                        <span className="tabular-nums">
                          {formatMoney(scheduleData.balance_as_of)}
                        </span>
                      </span>
                    ) : (
                      <span>
                        Original principal{" "}
                        <span className="tabular-nums">
                          {formatMoney(scheduleData.original_principal ?? 0)}
                        </span>
                      </span>
                    )}
                    {balanceGap && (
                      <span className="text-warning">
                        Account balance:{" "}
                        <span className="tabular-nums">
                          {formatMoney(scheduleData.current_balance ?? 0)}
                        </span>
                      </span>
                    )}
                  </span>
                )
              }
            >
              <Money value={todayBalance} size="l" tone="plain" className="text-main" />
            </Stat>

            <Stat
              label="Interest rate (APR)"
              caption={
                isRevolving ? (
                  <>
                    Interest, next 12 months{" "}
                    <span className="tabular-nums">
                      {formatMoney(scheduleData.total_interest ?? 0, { cents: false })}
                    </span>
                  </>
                ) : (
                  <span className="flex flex-col gap-0.5">
                    <span>
                      {scheduleData.compounding === "SEMI_ANNUAL"
                        ? "Semi-annual compounding"
                        : "Monthly compounding"}
                      {scheduleData.term_maturity_date
                        ? ` · renews ${formatDate(scheduleData.term_maturity_date)}`
                        : ""}
                    </span>
                    <span>
                      Interest left{" "}
                      <span className="tabular-nums">
                        {formatMoney(
                          scheduleData.remaining_interest ?? scheduleData.total_interest ?? 0,
                          { cents: false },
                        )}
                      </span>
                    </span>
                  </span>
                )
              }
            >
              <span className="money-l tabular-nums text-main">
                {formatPercent(scheduleData.interest_rate, { digits: 2 })}
              </span>
            </Stat>

            <Stat
              label={isRevolving ? "Minimum payment" : freqMeta.paymentLabel}
              caption={
                isRevolving ? (
                  minimumPct ? (
                    `${minimumPct}% of the balance, at least the interest`
                  ) : (
                    "Interest only"
                  )
                ) : (
                  <span className="flex flex-col gap-0.5">
                    <span>
                      {(scheduleData.escrow_payment ?? 0) > 0
                        ? `Includes ${formatMoney(scheduleData.escrow_payment, { cents: false })} escrow`
                        : "Principal and interest"}
                      {recurringExtraActive > 0
                        ? ` · +${formatMoney(recurringExtraActive)} extra`
                        : ""}
                    </span>
                    {(scheduleData.payments_per_year ?? 12) !== 12 && (
                      <span className="tabular-nums">
                        ≈ {formatMoney(scheduleData.monthly_payment ?? 0)} / mo
                      </span>
                    )}
                  </span>
                )
              }
            >
              <Money
                value={
                  isRevolving
                    ? scheduleData.monthly_payment ?? 0
                    : scheduleData.payment ?? scheduleData.monthly_payment ?? 0
                }
                size="l"
                className="text-main"
              />
            </Stat>

            {isRevolving ? (
              <Stat
                label="Balance in 12 months"
                caption="No fixed maturity. Assumes minimum payments and no new draws"
              >
                <Money value={projectedBalance ?? 0} size="l" tone="plain" className="text-main" />
              </Stat>
            ) : (
              <Stat
                label="Projected payoff"
                caption={
                  <span className="flex flex-col gap-0.5">
                    <span>
                      {scheduleData.remaining_payments ?? scheduleData.schedule.length} payments
                      left
                    </span>
                    {(scheduleData.interest_saved_by_prepayments ?? 0) > 0 && (
                      <span className="text-positive">
                        Saves {formatMoney(scheduleData.interest_saved_by_prepayments ?? 0, { cents: false })}
                        {(scheduleData.months_saved_by_prepayments ?? 0) > 0
                          ? ` · ${formatYearsMonths(scheduleData.months_saved_by_prepayments ?? 0)} sooner`
                          : ""}
                      </span>
                    )}
                  </span>
                }
              >
                <span className="money-l tabular-nums text-main break-words">
                  {formatDate(scheduleData.payoff_date) || "—"}
                </span>
              </Stat>
            )}
          </Stats>

          {/* Prepayments & lump sums */}
          {!isRevolving && (
            <LoanPrepaymentsSection
              accountId={effectiveLoanId}
              prepayments={scheduleData.prepayments ?? []}
              totalPrepayments={scheduleData.total_prepayments ?? 0}
              interestSaved={scheduleData.interest_saved_by_prepayments ?? 0}
              monthsSaved={scheduleData.months_saved_by_prepayments ?? 0}
              baselinePayoffDate={scheduleData.baseline_payoff_date ?? null}
              canEdit={canEdit}
              onChanged={handleModified}
            />
          )}

          {/* Payment breakdown chart */}
          <section className={section}>
            <div className={sectionHeader}>
              <h2 className={sectionTitle}>Payment composition, next 12 months</h2>
              <p className={sectionSub}>
                Monthly totals showing how payments split between principal, interest, and escrow
              </p>
            </div>

            <LazyChart option={barOptions} ariaLabel={chartLabel} className="h-64" />
          </section>

          {/* Full / upcoming schedule */}
          <section className={section}>
            <div
              className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-2 ${sectionHeader}`}
            >
              <div>
                <h2 className={sectionTitle}>
                  {isRevolving ? "Minimum payment projection" : "Amortization schedule"}
                </h2>
                <span className="text-sm text-sub">
                  <span className="tabular-nums">{visibleRows.length}</span> entries
                </span>
              </div>

              {hasPastRows && (
                <div className={segmentTrack} role="group" aria-label="Schedule range">
                  <button
                    type="button"
                    aria-pressed={scheduleScope === "UPCOMING"}
                    onClick={() => setScheduleScope("UPCOMING")}
                    className={segmentButton(scheduleScope === "UPCOMING")}
                  >
                    Upcoming
                  </button>
                  <button
                    type="button"
                    aria-pressed={scheduleScope === "FULL"}
                    onClick={() => setScheduleScope("FULL")}
                    className={segmentButton(scheduleScope === "FULL")}
                  >
                    {(scheduleData.terms?.length ?? 0) > 1 ? "All history" : "Full term"}
                  </button>
                </div>
              )}
            </div>

            {/* Phone schedule feed (< md) */}
            <div className="money-stack block md:hidden border-y border-subtle divide-y divide-subtle text-base">
              {visibleRows.map((row, idx) => {
                const isLump = row.row_type === "LUMP_SUM";
                const isPast = scheduleScope === "FULL" && row.payment_date < todayStr;
                const rowKey = `${row.row_type ?? "PAYMENT"}-${row.payment_date}-${idx}`;
                return (
                  <React.Fragment key={rowKey}>
                    {idx === firstUpcomingIdx && (
                      <div className="py-2 text-xs font-semibold uppercase tracking-wide text-accent-subtle">
                        Today · {formatDate(todayStr)}
                      </div>
                    )}
                    <div className={`py-3 flex flex-col gap-2 ${isPast ? "opacity-60" : ""}`}>
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-sm text-sub tabular-nums flex items-center gap-2">
                          {isLump ? (
                            <span className={`${infoChip} bg-accent-subtle text-xs`}>Lump sum</span>
                          ) : (
                            <span>#{row.period}</span>
                          )}
                          <span>· {formatDate(row.payment_date)}</span>
                        </span>
                        <Money value={row.total_payment} className="text-main" />
                      </div>
                      {isLump ? (
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="text-sub">{row.note || "Extra principal"}</span>
                          <Money value={row.remaining_balance} tone="plain" className="text-main" />
                        </div>
                      ) : (
                        <div className="grid grid-cols-3 gap-2 text-sm">
                          <div className="min-w-0 text-right">
                            <span className="block text-sm text-sub">Principal</span>
                            <Money value={row.principal} className="text-sub" />
                          </div>
                          <div className="min-w-0 text-right">
                            <span className="block text-sm text-sub">Interest</span>
                            <Money value={row.interest} className="text-sub" />
                          </div>
                          <div className="min-w-0 text-right">
                            <span className="block text-sm text-sub">Balance</span>
                            <Money value={row.remaining_balance} tone="plain" className="text-main" />
                          </div>
                        </div>
                      )}
                      {!isLump && (row.extra_principal ?? 0) > 0 && (
                        <div className="text-sm text-positive">
                          +<Money value={row.extra_principal ?? 0} /> extra principal
                        </div>
                      )}
                      {row.escrow > 0 && (
                        <div className="text-sm text-sub">
                          Includes <Money value={row.escrow} /> escrow
                        </div>
                      )}
                    </div>
                  </React.Fragment>
                );
              })}
            </div>

            {/* Tablet and desktop schedule table (>= md) */}
            <div className="hidden md:block max-h-96 overflow-y-auto border-b border-subtle">
              <table className="money-stack w-full table-fixed text-sm">
                <thead className="bg-[var(--bg-canvas)] sticky top-0 border-b border-subtle">
                  <tr className="text-sm text-sub">
                    <th className="hidden lg:table-cell h-10 px-2.5 xl:px-4 w-24 text-left font-normal">
                      Period
                    </th>
                    <th className="h-10 px-2.5 xl:px-4 w-28 text-left font-normal">Date</th>
                    <th className="h-10 px-2.5 xl:px-4 text-right font-normal">Total payment</th>
                    <th className="h-10 px-2.5 xl:px-4 text-right font-normal">Principal</th>
                    {hasExtraColumn && (
                      <th className="h-10 px-2.5 xl:px-4 text-right font-normal">Extra</th>
                    )}
                    <th className="h-10 px-2.5 xl:px-4 text-right font-normal">Interest</th>
                    <th className="hidden lg:table-cell h-10 px-2.5 xl:px-4 text-right font-normal">
                      Escrow
                    </th>
                    <th className="h-10 px-2.5 xl:px-4 text-right font-normal">
                      Remaining balance
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle text-sub">
                  {visibleRows.map((row, idx) => {
                    const isLump = row.row_type === "LUMP_SUM";
                    const isPast = scheduleScope === "FULL" && row.payment_date < todayStr;
                    const rowKey = `${row.row_type ?? "PAYMENT"}-${row.payment_date}-${idx}`;
                    return (
                      <React.Fragment key={rowKey}>
                        {idx === firstUpcomingIdx && (
                          <tr className="bg-accent-subtle">
                            <td
                              colSpan={hasExtraColumn ? 8 : 7}
                              className="px-2.5 xl:px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-accent-subtle"
                            >
                              Today · {formatDate(todayStr)}
                            </td>
                          </tr>
                        )}
                        <tr
                          className={`h-10 bg-surface-hover transition-colors ${isPast ? "opacity-60" : ""}`}
                        >
                          <td className="hidden lg:table-cell px-2.5 xl:px-4 tabular-nums">
                            {isLump ? (
                              <span className="text-xs font-medium text-accent-subtle">
                                Lump sum
                              </span>
                            ) : (
                              `#${row.period}`
                            )}
                          </td>
                          <td className="px-2.5 xl:px-4 py-1.5 tabular-nums">
                            <span className="lg:hidden">
                              {isLump ? "Lump sum · " : `#${row.period} · `}
                            </span>
                            {formatDate(row.payment_date)}
                          </td>
                          <td className="px-2.5 xl:px-4 py-1.5 text-right">
                            <Money value={row.total_payment} className="text-main" />
                            {isLump && row.note && (
                              <div className="text-xs text-sub break-words">{row.note}</div>
                            )}
                            {row.escrow > 0 && (
                              <div className="lg:hidden">
                                incl. <Money value={row.escrow} /> escrow
                              </div>
                            )}
                          </td>
                          <td className="px-2.5 xl:px-4 text-right">
                            <Money value={row.principal} />
                          </td>
                          {hasExtraColumn && (
                            <td className="px-2.5 xl:px-4 text-right">
                              {(row.extra_principal ?? 0) > 0 ? (
                                <Money value={row.extra_principal ?? 0} className="text-positive" />
                              ) : (
                                "—"
                              )}
                            </td>
                          )}
                          <td className="px-2.5 xl:px-4 text-right">
                            <Money value={row.interest} />
                          </td>
                          <td className="hidden lg:table-cell px-2.5 xl:px-4 text-right">
                            <Money value={row.escrow} />
                          </td>
                          <td className="px-2.5 xl:px-4 text-right">
                            <Money value={row.remaining_balance} tone="plain" className="text-main" />
                          </td>
                        </tr>
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Optional Term History (when more than one term exists) */}
          {(scheduleData.terms?.length ?? 0) > 1 && (
            <section className={section}>
              <details>
                <summary className="cursor-pointer font-display text-base font-semibold text-main select-none">
                  Term history ({scheduleData.terms?.length} terms)
                </summary>
                <div className="mt-4 border-b border-subtle">
                  <table className="w-full table-fixed text-sm">
                    <thead className="border-b border-subtle text-sub">
                      <tr>
                        <th className="py-2 px-2.5 text-left font-normal">Start</th>
                        <th className="hidden sm:table-cell py-2 px-2.5 text-left font-normal">Maturity</th>
                        <th className="py-2 px-2.5 text-right font-normal">Rate</th>
                        <th className="hidden md:table-cell py-2 px-2.5 text-left font-normal">Frequency</th>
                        <th className="py-2 px-2.5 text-right font-normal">Payment</th>
                        <th className="hidden sm:table-cell py-2 px-2.5 text-right font-normal">Interest</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-subtle">
                      {scheduleData.terms?.map((t) => (
                        <tr key={t.id} className="h-10">
                          <td className="px-2.5 tabular-nums">{formatDate(t.start_date)}</td>
                          <td className="hidden sm:table-cell px-2.5 tabular-nums">
                            {formatDate(t.maturity_date)}
                          </td>
                          <td className="px-2.5 text-right tabular-nums">
                            {formatPercent(t.interest_rate, { digits: 2 })}
                          </td>
                          <td className="hidden md:table-cell px-2.5 break-words">
                            {paymentFrequencyMeta(t.payment_frequency).label}
                          </td>
                          <td className="px-2.5 text-right">
                            <Money value={t.payment} />
                          </td>
                          <td className="hidden sm:table-cell px-2.5 text-right">
                            <Money value={t.interest_in_term} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </section>
          )}
        </>
      )}

      {selectedAccount && (
        <>
          <UpdateBalanceModal
            isOpen={updateBalanceOpen}
            onClose={() => setUpdateBalanceOpen(false)}
            account={selectedAccount}
            currentTerm={selectedAccount.current_term}
            onSaved={handleModified}
          />
          <RenewTermModal
            isOpen={renewOpen}
            onClose={() => setRenewOpen(false)}
            account={selectedAccount}
            onSaved={handleModified}
          />
        </>
      )}
    </div>
  );
};
