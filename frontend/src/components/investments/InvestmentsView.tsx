import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, MoreHorizontal, Plus, RefreshCw, Trash2, UploadCloud } from "lucide-react";
import { LazyChart } from "../common/LazyChart";
import { Money } from "../common/Money";
import { Stat, Stats } from "../common/Stat";
import { ProjectionPanel } from "./ProjectionPanel";
import { QuoteBadge, formatQuoteTime } from "./QuoteBadge";
import { QuoteTicker } from "./QuoteTicker";
import { isInvestmentAccount } from "../../constants/canadianAccountTypes";
import { useChartTheme } from "../../hooks/useChartTheme";
import { formatMoney, formatMoneyCompact, formatNumber, escapeHtml, todayIsoDate } from "../../utils/format";
import type {
  Account,
  HoldingValuation,
  PerformanceResponse,
  QuoteRefreshResponse,
  QuoteSession,
  QuoteSource,
  SymbolLookupResponse,
} from "../../types";
import { api } from "../../services/api";
import { useCanEdit } from "../../hooks/useSession";
import { ActionSheet, DetailList } from "../common/ActionSheet";
import {
  dangerIconButton,
  iconButton,
  inputClass,
  labelText,
  loneText,
  modalOverlay,
  modalPanel,
  pageStack,
  primaryButton,
  secondaryButton,
  section,
  sectionHeader,
  sectionSub,
  sectionTitle,
} from "../common/ui";

interface InvestmentsViewProps {
  accounts: Account[];
  onDataModified: () => void;
  /** Open the Import screen, where a broker holdings export loads an account. */
  onImportHoldings?: () => void;
}

const emptyHolding = () => ({
  symbol: "",
  name: "",
  trade_date: todayIso(),
  quantity: "",
  cost_basis: "",
  fee: "0",
  price: "",
});

/** A dollar amount from a form field, or null when it isn't one. */
const parseAmount = (raw: string): number | null => {
  const n = Number(raw.replace(/[\s,$]/g, ""));
  return raw.trim() !== "" && Number.isFinite(n) ? n : null;
};

const PERIOD_ORDER = ["1M", "3M", "YTD", "1Y", "ALL"] as const;

const percent = (value: number | null) =>
  value === null || value === undefined ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;

const todayIso = todayIsoDate;

/** Line under a price: when it was quoted, or that it was typed in. */
function priceDetail(h: HoldingValuation, currency: string): string {
  if (!h.price_source || h.price_source === "MANUAL") {
    if (!h.price_as_of) return "";
    const [y, m, d] = h.price_as_of.split("-").map(Number);
    return `Entered ${new Date(y, m - 1, d).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}`;
  }
  if ((h.price_session === "PRE" || h.price_session === "POST") && h.previous_close != null) {
    return `Close ${formatMoney(h.previous_close, { currency })}`;
  }
  return formatQuoteTime(h.price_quoted_at) ?? `As of ${h.price_as_of}`;
}

const ASSET_CLASS_LABELS: Record<string, string> = {
  EQUITY: "Stocks",
  ETF: "ETFs",
  MUTUAL_FUND: "Mutual funds",
  FIXED_INCOME: "Bonds",
  CASH: "Cash",
  CRYPTO: "Crypto",
  OTHER: "Other",
};

/** Session flag: quotes refresh by themselves once per browser session. */
const AUTO_REFRESH_KEY = "folio.quotes.autoRefreshed";
const REFRESHED_AT_KEY = "folio.quotes.refreshedAt";

const sessionGet = (key: string): string | null => {
  try {
    return globalThis.sessionStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
};
const sessionSet = (key: string, value: string) => {
  try {
    globalThis.sessionStorage?.setItem(key, value);
  } catch {
    /* private mode or blocked storage: refresh again next visit */
  }
};

const SOURCE_LABELS: Record<string, string> = { YAHOO: "Yahoo", TMX: "TMX" };

/** One line saying exactly what a quote refresh did. */
export function summarizeRefresh(res: QuoteRefreshResponse): string {
  const parts: string[] = [];
  const bySource = new Map<string, number>();
  for (const q of res.quotes ?? []) bySource.set(q.source, (bySource.get(q.source) ?? 0) + 1);
  const sources = [...bySource].map(([src, n]) => `${SOURCE_LABELS[src] ?? src} ${n}`).join(", ");
  parts.push(`Updated ${res.updated_count}${sources ? ` (${sources})` : ""}`);
  if (res.skipped_closed?.length) parts.push(`Market closed: ${res.skipped_closed.length}`);
  if (res.skipped_recent?.length) parts.push(`Already current: ${res.skipped_recent.length}`);
  if (res.skipped_manual?.length) parts.push(`Priced by hand today: ${res.skipped_manual.join(", ")}`);
  const failures = res.failures?.length
    ? res.failures.map((f) => `${f.symbol} (${f.reason})`)
    : res.failed_symbols ?? [];
  if (failures.length) parts.push(`Couldn't quote: ${failures.join(", ")}`);
  if (res.timed_out) parts.push("Some quotes timed out");
  return parts.join(" · ");
}

/** Positions below this share of the portfolio are grouped as "Other" in the donut. */
const SMALL_POSITION_SHARE = 0.03;

export const InvestmentsView: React.FC<InvestmentsViewProps> = ({
  accounts,
  onDataModified,
  onImportHoldings,
}) => {
  const canEdit = useCanEdit();
  const [sheetHolding, setSheetHolding] = useState<HoldingValuation | null>(null);
  const chartTheme = useChartTheme();

  const investmentAccounts = useMemo(
    () => accounts.filter((a) => isInvestmentAccount(a.type)),
    [accounts]
  );

  const [accountId, setAccountId] = useState<string>("");
  const [performance, setPerformance] = useState<PerformanceResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isFetchingQuotes, setIsFetchingQuotes] = useState(false);
  const [fxRate, setFxRate] = useState<{
    pair: string;
    rate: number | null;
    source?: string;
    as_of_date?: string;
  } | null>(null);

  const [isAddOpen, setIsAddOpen] = useState(false);
  const [newHolding, setNewHolding] = useState(emptyHolding);
  // Name and price the symbol lookup filled in. A field still holding its
  // automatic value follows the next lookup; once typed over, it is left alone.
  const autoNameRef = useRef("");
  const autoPriceRef = useRef("");

  const [isPriceOpen, setIsPriceOpen] = useState(false);
  const [priceDate, setPriceDate] = useState(todayIso());
  const [priceText, setPriceText] = useState("");
  const [projectionOpened, setProjectionOpened] = useState(false);
  const [quotesRefreshedAt, setQuotesRefreshedAt] = useState<string | null>(() => sessionGet(REFRESHED_AT_KEY));
  const [symbolLookup, setSymbolLookup] = useState<SymbolLookupResponse | null>(null);
  const [isLookingUp, setIsLookingUp] = useState(false);

  useEffect(() => {
    if (!accountId && investmentAccounts.length > 0) {
      setAccountId(investmentAccounts[0].id);
    }
  }, [investmentAccounts, accountId]);

  // The account to (re)load after an asynchronous refresh, which may finish
  // after the selection changed or before the first selection rendered.
  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId || investmentAccounts[0]?.id || "";

  // Once per browser session the page refreshes quotes as it opens, and that
  // refresh reloads the report when it ends. Until then the page skips its own
  // load, so opening it fetches the report once, with the fresh prices.
  // Refreshing stores prices, which a view-only person may not do.
  // A ref as well as the session flag: storage may be blocked.
  const autoRefreshStartedRef = useRef(false);
  const autoRefreshPendingRef = useRef(false);
  const autoRefreshDue = () =>
    !autoRefreshStartedRef.current && canEdit && investmentAccounts.length > 0 && !sessionGet(AUTO_REFRESH_KEY);

  const load = async (id = accountId) => {
    if (!id) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      setPerformance(await api.getPerformance(id));
      setError(null);
    } catch (err: any) {
      setError(err?.message || "Could not load investment performance.");
    } finally {
      setIsLoading(false);
    }
  };

  const loadFxRate = async () => {
    try {
      const data = await api.getFxRate("USDCAD");
      if (data && data.rate !== null && data.rate !== undefined) {
        setFxRate(data);
      }
    } catch {
      // Non-critical background fetch
    }
  };

  useEffect(() => {
    loadFxRate();
  }, []);

  useEffect(() => {
    if (!accountId || autoRefreshPendingRef.current || autoRefreshDue()) return;
    load(accountId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  // Largest positions first; weights are shares of total market value.
  const sortedHoldings = useMemo(
    () => [...(performance?.holdings ?? [])].sort((a, b) => b.market_value - a.market_value),
    [performance]
  );
  const totalValue = sortedHoldings.reduce((sum, h) => sum + Math.max(0, h.market_value), 0);
  const weight = (h: HoldingValuation) =>
    totalValue > 0 ? `${((Math.max(0, h.market_value) / totalValue) * 100).toFixed(1)}%` : "—";

  /**
   * Refresh delayed quotes. The first visit in a session does this by itself
   * and stays quiet unless something failed; the button reports every outcome.
   */
  const refreshQuotes = async ({ automatic = false } = {}) => {
    setIsFetchingQuotes(true);
    if (!automatic) setError(null);
    try {
      const res = await api.fetchAutomatedQuotes();
      const rateVal = res.usdcad_fx_rate;
      if (rateVal !== null && rateVal !== undefined) {
        setFxRate({
          pair: "USDCAD",
          rate: rateVal,
          source: "Bank of Canada",
          as_of_date: todayIso(),
        });
      }
      const at = res.refreshed_at || new Date().toISOString();
      setQuotesRefreshedAt(at);
      sessionSet(REFRESHED_AT_KEY, at);
      if (!automatic || res.failed_count > 0) setNotice(summarizeRefresh(res));

      if (automatic) autoRefreshPendingRef.current = false;
      await load(accountIdRef.current);
      onDataModified();
    } catch (err: any) {
      if (!automatic) {
        setError(err?.message || "Could not refresh quotes.");
      } else {
        // The page skipped its first load for this refresh, so load it now.
        autoRefreshPendingRef.current = false;
        await load(accountIdRef.current);
      }
    } finally {
      setIsFetchingQuotes(false);
    }
  };

  // Once per browser session, refresh quotes when the page first opens.
  useEffect(() => {
    if (!autoRefreshDue()) return;
    autoRefreshStartedRef.current = true;
    autoRefreshPendingRef.current = true;
    setIsLoading(true); // the refresh's reload ends it
    sessionSet(AUTO_REFRESH_KEY, "1");
    void refreshQuotes({ automatic: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [investmentAccounts.length]);

  const currency = investmentAccounts.find((a) => a.id === accountId)?.currency || "CAD";

  // While adding a holding, show which listing the typed symbol means.
  useEffect(() => {
    const typed = newHolding.symbol.trim();
    if (!isAddOpen || typed.length === 0) {
      setSymbolLookup(null);
      return;
    }
    let cancelled = false;
    setIsLookingUp(true);
    const timer = window.setTimeout(() => {
      api
        .lookupSymbol(typed, currency)
        .then((r) => !cancelled && setSymbolLookup(r))
        .catch(() => !cancelled && setSymbolLookup(null))
        .finally(() => !cancelled && setIsLookingUp(false));
    }, 450);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [newHolding.symbol, isAddOpen, currency]);

  // Fill Name and Price from the lookup, unless the person has typed their own.
  useEffect(() => {
    const found = symbolLookup?.found ? symbolLookup : null;
    const name = found?.name ?? "";
    const price = found?.price != null ? String(found.price) : "";
    // The updater runs later, so compare against the values filled in before this lookup.
    const previousName = autoNameRef.current;
    const previousPrice = autoPriceRef.current;
    setNewHolding((h) => ({
      ...h,
      name: h.name === previousName ? name : h.name,
      price: h.price === previousPrice ? price : h.price,
    }));
    autoNameRef.current = name;
    autoPriceRef.current = price;
  }, [symbolLookup]);

  const addQuantity = parseAmount(newHolding.quantity);
  const addPrice = parseAmount(newHolding.price);
  const addMarketValue = addQuantity !== null && addPrice !== null ? addQuantity * addPrice : null;

  const handleAddHolding = async (e: React.FormEvent) => {
    e.preventDefault();
    const price = newHolding.price.trim();
    const lookedUp = Boolean(symbolLookup?.found && price && price === autoPriceRef.current && symbolLookup.source);
    try {
      await api.createHolding({
        account_id: accountId,
        // Save the listing the lookup found (XEQT -> XEQT.TO), so it can be quoted.
        symbol: symbolLookup?.found && symbolLookup.listing ? symbolLookup.listing : newHolding.symbol,
        name: newHolding.name.trim() || undefined,
        lots: [
          {
            trade_date: newHolding.trade_date,
            quantity: newHolding.quantity,
            cost_basis: newHolding.cost_basis,
            fee: newHolding.fee || "0",
          },
        ],
        ...(price && addPrice !== null
          ? lookedUp
            ? {
                price: String(addPrice),
                price_source: symbolLookup!.source as QuoteSource,
                price_session: symbolLookup!.session as QuoteSession | null,
              }
            : { price: String(addPrice), price_source: "MANUAL" as QuoteSource }
          : {}),
      });
      setIsAddOpen(false);
      setNewHolding(emptyHolding());
      autoNameRef.current = "";
      autoPriceRef.current = "";
      setNotice(`Added position in ${(symbolLookup?.found && symbolLookup.listing) || newHolding.symbol.toUpperCase()}`);
      setSymbolLookup(null);
      await load();
      onDataModified();
    } catch (err: any) {
      setError(err?.message || "Could not save holding.");
    }
  };

  const handleSavePrices = async (e: React.FormEvent) => {
    e.preventDefault();
    const quotes: { symbol: string; as_of_date: string; price: string }[] = [];
    for (const rawLine of priceText.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split(",").map((p) => p.trim());
      if (parts.length < 2) {
        setError(`Could not parse line: "${line}". Expected SYMBOL,PRICE.`);
        return;
      }
      quotes.push({
        symbol: parts[0].toUpperCase(),
        as_of_date: priceDate,
        price: parts[1],
      });
    }
    if (quotes.length === 0) {
      setError("Enter at least one price.");
      return;
    }
    try {
      const res = await api.upsertPrices(quotes);
      await api.revalueInvestments();
      setIsPriceOpen(false);
      setPriceText("");
      setNotice(`Updated ${res.length} holding prices.`);
      await load();
      onDataModified();
    } catch (err: any) {
      setError(err?.message || "Could not save prices.");
    }
  };

  const handleDelete = async (holding: HoldingValuation) => {
    try {
      await api.deleteHolding(holding.holding_id);
      await load();
      onDataModified();
    } catch (err: any) {
      setError(err?.message || "Could not remove the holding.");
    }
  };

  const tooltipBase = {
    backgroundColor: chartTheme.tooltipBg,
    borderColor: chartTheme.tooltipBorder,
    borderWidth: 1,
    padding: [8, 12],
    extraCssText: "border-radius: 8px; box-shadow: none;",
    textStyle: { color: chartTheme.tooltipText, fontSize: chartTheme.labelFontSize, fontFamily: chartTheme.fontFamily },
  };

  const allocationOptions = useMemo(() => {
    const positive = sortedHoldings.filter((h) => h.market_value > 0);
    const total = positive.reduce((sum, h) => sum + h.market_value, 0);
    const large = positive.filter((h) => h.market_value / total >= SMALL_POSITION_SHARE);
    const small = positive.filter((h) => h.market_value / total < SMALL_POSITION_SHARE);
    const data = large.map((h) => ({ name: h.symbol, value: Number(h.market_value.toFixed(2)) }));
    // Grouping a single small position would only rename it.
    if (small.length > 1) {
      data.push({ name: "Other", value: Number(small.reduce((sum, h) => sum + h.market_value, 0).toFixed(2)) });
    } else {
      data.push(...small.map((h) => ({ name: h.symbol, value: Number(h.market_value.toFixed(2)) })));
    }
    return {
      backgroundColor: "transparent",
      // Share chart: positions need distinct series colours.
      color: chartTheme.palette,
      tooltip: {
        ...tooltipBase,
        trigger: "item",
        formatter: (p: any) =>
          `${escapeHtml(p.name)}<div style="margin-top:4px;font-family:${chartTheme.figureFontFamily}">${formatMoney(p.value, { currency })} · ${p.percent}%</div>`,
      },
      series: [
        {
          type: "pie",
          radius: ["55%", "80%"],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: chartTheme.tooltipBg, borderWidth: 2 },
          label: { color: chartTheme.textColor, fontSize: chartTheme.axisFontSize, fontFamily: chartTheme.figureFontFamily },
          data,
        },
      ],
    };
  }, [sortedHoldings, currency, chartTheme]);

  const assetClassOptions = useMemo(() => {
    const byClass = new Map<string, number>();
    for (const h of performance?.holdings ?? []) {
      if (h.market_value <= 0) continue;
      const label = ASSET_CLASS_LABELS[h.asset_class] ?? h.asset_class;
      byClass.set(label, (byClass.get(label) ?? 0) + h.market_value);
    }
    const data = [...byClass.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, value]) => ({ name, value: Number(value.toFixed(2)) }));
    return {
      backgroundColor: "transparent",
      color: chartTheme.palette,
      tooltip: {
        ...tooltipBase,
        trigger: "item",
        formatter: (p: any) =>
          `${escapeHtml(p.name)}<div style="margin-top:4px;font-family:${chartTheme.figureFontFamily}">${formatMoney(p.value, { currency })} · ${p.percent}%</div>`,
      },
      series: [
        {
          type: "pie",
          radius: ["55%", "80%"],
          avoidLabelOverlap: true,
          itemStyle: { borderColor: chartTheme.tooltipBg, borderWidth: 2 },
          label: { color: chartTheme.textColor, fontSize: chartTheme.axisFontSize, fontFamily: chartTheme.fontFamily },
          data,
        },
      ],
    };
  }, [performance, currency, chartTheme]);

  const gainLossOptions = useMemo(() => {
    // Largest gain at the top: category axes draw bottom-up, so sort ascending.
    const rows = [...(performance?.holdings ?? [])].sort((a, b) => a.unrealized_gain - b.unrealized_gain);
    return {
      backgroundColor: "transparent",
      tooltip: {
        ...tooltipBase,
        trigger: "axis",
        axisPointer: { type: "shadow" },
        formatter: (params: any[]) => {
          const h = rows[params[0]?.dataIndex ?? 0];
          if (!h) return "";
          return `${escapeHtml(h.symbol)}<div style="margin-top:4px;font-family:${chartTheme.figureFontFamily}">${formatMoney(h.unrealized_gain, { currency, signed: true })} · ${percent(h.unrealized_gain_pct)}</div>`;
        },
      },
      grid: { left: 8, right: 24, bottom: 8, top: 8, containLabel: true },
      xAxis: {
        type: "value",
        splitLine: { lineStyle: { color: chartTheme.gridLineColor } },
        axisLabel: {
          color: chartTheme.subtleTextColor,
          fontSize: chartTheme.axisFontSize,
          fontFamily: chartTheme.figureFontFamily,
          formatter: (v: number) => formatMoneyCompact(v, currency),
        },
      },
      yAxis: {
        type: "category",
        data: rows.map((h) => h.symbol),
        axisLine: { lineStyle: { color: chartTheme.axisLineColor } },
        axisTick: { show: false },
        axisLabel: { color: chartTheme.textColor, fontSize: chartTheme.axisFontSize, fontFamily: chartTheme.figureFontFamily },
      },
      series: [
        {
          type: "bar",
          barMaxWidth: 16,
          data: rows.map((h) => ({
            value: Number(h.unrealized_gain.toFixed(2)),
            itemStyle: {
              color: h.unrealized_gain >= 0 ? chartTheme.positiveColor : chartTheme.negativeColor,
              borderRadius: h.unrealized_gain >= 0 ? [0, 3, 3, 0] : [3, 0, 0, 3],
            },
          })),
        },
      ],
    };
  }, [performance, currency, chartTheme]);

  const returnsChartOptions = useMemo(() => {
    if (!performance) return null;
    const series = (
      [
        ["Time-weighted", "time_weighted", chartTheme.accentColor],
        ["Money-weighted", "money_weighted", chartTheme.neutralColor],
      ] as const
    ).map(([name, key, color]) => ({
      name,
      type: "bar",
      barMaxWidth: 18,
      itemStyle: { color },
      data: PERIOD_ORDER.map((p) => {
        const v = performance.returns[p]?.[key];
        return v === null || v === undefined
          ? null
          : { value: v, itemStyle: v < 0 ? { color: chartTheme.negativeColor } : undefined };
      }),
    }));
    if (series.every((s) => s.data.every((d) => d === null))) return null;
    return {
      backgroundColor: "transparent",
      tooltip: {
        ...tooltipBase,
        trigger: "axis",
        axisPointer: { type: "shadow" },
        valueFormatter: (v: number | null) => (v === null || v === undefined ? "—" : percent(v)),
      },
      legend: {
        data: series.map((s) => s.name),
        textStyle: { color: chartTheme.textColor, fontSize: chartTheme.axisFontSize },
        icon: "circle",
        itemWidth: 8,
        itemHeight: 8,
        bottom: 0,
      },
      grid: { left: 8, right: 16, bottom: 32, top: 12, containLabel: true },
      xAxis: {
        type: "category",
        data: [...PERIOD_ORDER],
        axisLine: { lineStyle: { color: chartTheme.axisLineColor } },
        axisTick: { show: false },
        axisLabel: { color: chartTheme.subtleTextColor, fontSize: chartTheme.axisFontSize, fontFamily: chartTheme.figureFontFamily },
      },
      yAxis: {
        type: "value",
        splitLine: { lineStyle: { color: chartTheme.gridLineColor } },
        axisLabel: {
          color: chartTheme.subtleTextColor,
          fontSize: chartTheme.axisFontSize,
          fontFamily: chartTheme.figureFontFamily,
          formatter: (v: number) => `${v}%`,
        },
      },
      series,
    };
  }, [performance, chartTheme]);

  const growthOptions = useMemo(() => {
    if (!performance) return null;
    return {
      backgroundColor: "transparent",
      tooltip: {
        ...tooltipBase,
        trigger: "axis",
        axisPointer: { type: "shadow" },
        valueFormatter: (v: number) => formatMoney(v, { currency }),
      },
      legend: {
        data: ["Money you added", "Market growth"],
        textStyle: { color: chartTheme.textColor, fontSize: chartTheme.axisFontSize },
        icon: "circle",
        itemWidth: 8,
        itemHeight: 8,
        bottom: 0,
      },
      grid: { left: 8, right: 16, bottom: 32, top: 16, containLabel: true },
      xAxis: {
        type: "category",
        data: ["Portfolio"],
        axisLine: { lineStyle: { color: chartTheme.axisLineColor } },
        axisTick: { show: false },
        axisLabel: { color: chartTheme.subtleTextColor, fontSize: chartTheme.axisFontSize, fontFamily: chartTheme.figureFontFamily },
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
          name: "Money you added",
          type: "bar",
          stack: "total",
          barMaxWidth: 64,
          itemStyle: { color: chartTheme.neutralColor },
          data: [Number(performance.net_invested.toFixed(2))],
        },
        {
          name: "Market growth",
          type: "bar",
          stack: "total",
          barMaxWidth: 64,
          itemStyle: { color: performance.market_growth >= 0 ? chartTheme.accentColor : chartTheme.negativeColor },
          data: [Number(performance.market_growth.toFixed(2))],
        },
      ],
    };
  }, [performance, currency, chartTheme]);

  const btnPrimary = primaryButton;
  const btnSecondary = secondaryButton;
  const inputCls = inputClass;
  const labelCls = `block ${labelText} mb-1`;

  if (investmentAccounts.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <h2 className={sectionTitle}>No investment accounts yet</h2>
        <p className="mt-2 text-base text-sub max-w-md mx-auto">
          Create an account of type <span className="text-main font-medium">Investment</span>{" "}
          to track holdings, cost basis, and returns. Balances are derived from your positions.
        </p>
        {onImportHoldings && canEdit && (
          <button onClick={onImportHoldings} className={`${btnSecondary} mt-4 mx-auto`}>
            <UploadCloud className="w-4 h-4 text-sub" strokeWidth={1.5} /> Import a holdings export
          </button>
        )}
      </div>
    );
  }

  const fxAvailable = fxRate?.rate !== null && fxRate?.rate !== undefined;

  return (
    <div className={`max-w-7xl mx-auto ${pageStack}`}>
      {error && (
        <div className="p-4 rounded-lg bg-negative-subtle text-base md:text-sm text-negative flex items-center justify-between gap-3">
          <span>{error}</span>
          <button onClick={() => setError(null)} className="text-negative hover:underline underline-offset-4 font-medium">
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div className="p-4 rounded-lg bg-positive-subtle text-base md:text-sm text-positive flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="text-positive hover:underline underline-offset-4 font-medium">
            Dismiss
          </button>
        </div>
      )}

      {/* Account selector and actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              setProjectionOpened(false);
            }}
            className={`${inputCls} w-auto cursor-pointer`}
          >
            {investmentAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} {a.institution ? `· ${a.institution}` : ""}
              </option>
            ))}
          </select>

          {/* Bank of Canada USD/CAD rate */}
          {fxAvailable && fxRate && (
            <div
              className="inline-flex items-center gap-2 text-sm text-sub"
              title={`Bank of Canada USD/CAD daily exchange rate${fxRate.as_of_date ? ` as of ${fxRate.as_of_date}` : ""}`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-positive" />
              <span>USD/CAD</span>
              <span className="tabular-nums text-main">{fxRate.rate!.toFixed(4)}</span>
              <span className="text-sm text-sub hidden sm:inline">Bank of Canada</span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-sub tabular-nums" aria-live="polite">
            {isFetchingQuotes
              ? "Refreshing quotes…"
              : quotesRefreshedAt
                ? `Quotes updated ${formatQuoteTime(quotesRefreshedAt, Intl.DateTimeFormat().resolvedOptions().timeZone, "")}`
                : null}
          </span>
          {canEdit && (<>
          <button
            onClick={() => void refreshQuotes()}
            disabled={isFetchingQuotes}
            className={`${btnSecondary} disabled:opacity-50 disabled:cursor-not-allowed`}
            title="Fetch delayed prices (Yahoo Finance, with TMX Money for TSX/TSX-V) and the Bank of Canada USD/CAD rate. Listings outside their trading hours are skipped once their close is recorded."
          >
            <RefreshCw
              className={`w-4 h-4 text-sub ${isFetchingQuotes ? "animate-spin" : ""}`}
              strokeWidth={1.5}
            />
            Refresh prices
          </button>
          <button onClick={() => setIsPriceOpen(true)} className={btnSecondary}>
            Enter prices…
          </button>
          {onImportHoldings && (
            <button onClick={onImportHoldings} className={btnSecondary}>
              <UploadCloud className="w-4 h-4 text-sub" strokeWidth={1.5} /> Import holdings
            </button>
          )}
          <button onClick={() => setIsAddOpen(true)} className={btnPrimary}>
            <Plus className="w-4 h-4" strokeWidth={1.5} /> Add holding
          </button>
          </>)}
        </div>
      </div>

      {performance && performance.unpriced_holdings.length > 0 && (
        <div className="p-4 rounded-lg bg-warning-subtle text-base md:text-sm text-warning flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} />
          <span>
            No price recorded for{" "}
            <span className="font-medium font-mono">{performance.unpriced_holdings.join(", ")}</span>. Those
            positions are shown at cost, so market value and returns understate reality until you
            enter a price.
          </span>
        </div>
      )}

      {/* Ticker: refreshed with the quotes, never on a timer */}
      {performance && sortedHoldings.some((h) => h.asset_class !== "CASH") && (
        <QuoteTicker holdings={sortedHoldings.filter((h) => h.asset_class !== "CASH")} currency={currency} />
      )}

      {/* KPI row */}
      {performance && (
        <Stats>
          <Stat
            label="Market value"
            caption={
              <>
                Cost <Money value={performance.cost_basis} currency={currency} />
              </>
            }
          >
            <Money value={performance.market_value} currency={currency} size="l" />
          </Stat>
          <Stat label="Unrealized gain" caption="Against cost basis">
            <Money value={performance.unrealized_gain} currency={currency} size="l" signed />
          </Stat>
          <Stat label="Money you added" caption="Contributions less withdrawals">
            <Money value={performance.net_invested} currency={currency} size="l" />
          </Stat>
          <Stat label="Market growth" caption="Value beyond what you put in">
            <Money value={performance.market_growth} currency={currency} size="l" signed />
          </Stat>
        </Stats>
      )}

      {/* Holdings table */}
      <section className={section}>
        <div className={sectionHeader}>
          <h2 className={sectionTitle}>Holdings</h2>
        </div>

        {/* Phone rows (< md): read-only; details and Remove are in a sheet */}
        <div className="money-stack block md:hidden border-y border-subtle divide-y divide-subtle" data-testid="holdings-phone-list">
          {isLoading ? (
            <div className={`py-10 px-4 text-center ${loneText}`}>Loading positions…</div>
          ) : (performance?.holdings.length ?? 0) === 0 ? (
            <div className={`py-10 px-4 text-center ${loneText}`}>
              No holdings yet. Add one, or import a holdings export from your broker.
            </div>
          ) : (
            sortedHoldings.map((h) => (
              <div
                key={h.holding_id}
                className="py-4 space-y-2"
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest("button, a")) setSheetHolding(h);
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-base text-main font-mono break-all">{h.symbol}</div>
                    {h.name && <div className="text-sm text-sub break-words">{h.name}</div>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <div className="text-right">
                      <div>
                        <Money value={h.market_value} currency={currency} className="text-base text-main" />
                      </div>
                      <div className="text-sm">
                        <Money value={h.unrealized_gain} currency={currency} signed />
                      </div>
                      <div className="text-sm tabular-nums text-sub">{percent(h.unrealized_gain_pct)}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSheetHolding(h)}
                      aria-label={`${h.symbol}: details and actions`}
                      className={iconButton}
                    >
                      <MoreHorizontal className="w-5 h-5" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-sub tabular-nums">
                  <span>{weight(h)} of portfolio</span>
                  <span>·</span>
                  <span>Qty {formatNumber(Number(h.quantity), 8)}</span>
                  <span>·</span>
                  <span>
                    {h.is_priced ? (
                      <>
                        Price <Money value={h.price ?? 0} currency={currency} className="text-sub" />
                        <QuoteBadge source={h.price_source} session={h.price_session} quotedAt={h.price_quoted_at} />
                      </>
                    ) : (
                      <span className="text-warning">No price</span>
                    )}
                  </span>
                  <span>·</span>
                  <span>
                    Cost <Money value={h.cost_basis} currency={currency} className="text-sub" />
                  </span>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Holdings table (tablet and desktop); cost basis and weight from lg */}
        <div className="hidden md:block border-b border-subtle">
          <table className="money-stack w-full table-fixed text-sm lg:text-base">
            <thead>
              <tr className="text-sm text-sub border-y border-subtle">
                <th className="text-left font-normal h-10 px-3 w-[20%]">Symbol</th>
                <th className="text-right font-normal h-10 px-3 w-[12%]">Quantity</th>
                <th className="text-right font-normal h-10 px-3 w-[14%]">Price</th>
                <th className="hidden lg:table-cell text-right font-normal h-10 px-3 w-[13%]">Cost basis</th>
                <th className="text-right font-normal h-10 px-3 w-[14%]">Market value</th>
                <th className="hidden lg:table-cell text-right font-normal h-10 px-3 w-[9%]">Weight</th>
                <th className="text-right font-normal h-10 px-3 w-[13%]">Unrealized</th>
                <th className="h-10 px-2 w-11"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-subtle">
              {isLoading && (
                <tr>
                  <td colSpan={8} className={`py-10 px-4 text-center ${loneText}`}>
                    Loading positions…
                  </td>
                </tr>
              )}

              {!isLoading && (performance?.holdings.length ?? 0) === 0 && (
                <tr>
                  <td colSpan={8} className={`py-10 px-4 text-center ${loneText}`}>
                    No holdings yet. Add one, or import a holdings export from your broker.
                  </td>
                </tr>
              )}

              {!isLoading &&
                sortedHoldings.map((h) => (
                  <tr key={h.holding_id} className="h-14 bg-surface-hover transition-colors">
                    <td className="px-3 min-w-0">
                      <div className="text-main font-mono break-all">
                        {h.symbol}
                      </div>
                      {h.name && (
                        <div className="text-sm text-sub break-words">
                          {h.name}
                        </div>
                      )}
                    </td>
                    <td className="px-3 text-right text-sub tabular-nums whitespace-nowrap">
                      {formatNumber(Number(h.quantity), 8)}
                    </td>
                    <td className="px-3 text-right whitespace-nowrap">
                      {h.is_priced ? (
                        <>
                          <Money value={h.price ?? 0} currency={currency} className="text-main" />
                          <QuoteBadge source={h.price_source} session={h.price_session} quotedAt={h.price_quoted_at} />
                          <div className="text-sm tabular-nums text-sub">{priceDetail(h, currency)}</div>
                        </>
                      ) : (
                        <span className="text-sm text-warning">No price</span>
                      )}
                    </td>
                    <td className="hidden lg:table-cell px-3 text-right whitespace-nowrap">
                      <Money value={h.cost_basis} currency={currency} className="text-sub" />
                    </td>
                    <td className="px-3 text-right whitespace-nowrap">
                      <Money value={h.market_value} currency={currency} className="text-main" />
                    </td>
                    <td className="hidden lg:table-cell px-3 text-right text-sub tabular-nums whitespace-nowrap">{weight(h)}</td>
                    <td className="px-3 text-right whitespace-nowrap">
                      <Money
                        value={h.unrealized_gain}
                        currency={currency}
                        signed
                      />
                      <div className="text-sm tabular-nums text-sub">
                        {percent(h.unrealized_gain_pct)}
                      </div>
                    </td>
                    <td className="px-2 text-right">
                      <button
                        onClick={() => handleDelete(h)}
                        title={`Remove ${h.symbol}`}
                        aria-label={`Remove ${h.symbol}`}
                        className={dangerIconButton}
                      >
                        <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Returns */}
      {performance && (
        <section className={section}>
          <div className={sectionHeader}>
          <h2 className={sectionTitle}>Returns</h2>
          <p className={sectionSub}>
            <span className="text-main">Time-weighted</span> measures investment performance, ignoring deposit timing.{" "}
            <span className="text-main">Money-weighted</span> measures what you earned including timing.
          </p>
          </div>

          <div>
            <table className="w-full table-fixed text-sm sm:text-base">
              <thead>
                <tr className="text-sm text-sub border-y border-subtle">
                  <th className="text-left font-normal h-10 pr-2 w-[32%] sm:w-auto">Measure</th>
                  {PERIOD_ORDER.map((p) => (
                    <th key={p} className="text-right font-normal h-10 px-1 sm:px-3">
                      {p}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["Time-weighted", "time_weighted"],
                    ["Money-weighted", "money_weighted"],
                  ] as const
                ).map(([label, key]) => (
                  <tr key={key} className="h-12 border-b border-subtle">
                    <td className="pr-2 text-main break-words">{label}</td>
                    {PERIOD_ORDER.map((p) => {
                      const value = performance.returns[p]?.[key] ?? null;
                      return (
                        <td
                          key={p}
                          className={`px-1 sm:px-3 text-right tabular-nums ${
                            value === null
                              ? "text-sub"
                              : value >= 0
                                ? "text-positive"
                                : "text-negative"
                          }`}
                        >
                          {percent(value)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 text-sm text-sub">
            A dash means there is not enough data for that period
          </p>
          {returnsChartOptions && (
            <>
              <h3 className="mt-10 text-base font-semibold text-main">Returns by period</h3>
              <LazyChart option={returnsChartOptions} ariaLabel="Monthly returns" className="h-56 mt-3" />
            </>
          )}
        </section>
      )}

      {/* Allocation */}
      {performance && performance.holdings.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 lg:gap-16">
          <section className={section}>
            <div className={sectionHeader}>
            <h2 className={sectionTitle}>Allocation by position</h2>
            <p className={sectionSub}>Share of market value. Positions under 3% are grouped</p>
            </div>
            <LazyChart option={allocationOptions} ariaLabel="Allocation by holding" className="h-64" />
          </section>

          <section className={section}>
            <div className={sectionHeader}>
            <h2 className={sectionTitle}>Allocation by asset class</h2>
            <p className={sectionSub}>Equity, bonds, cash and the rest</p>
            </div>
            <LazyChart option={assetClassOptions} ariaLabel="Allocation by asset class" className="h-64" />
          </section>

          <section className={section}>
            <div className={sectionHeader}>
            <h2 className={sectionTitle}>Gain and loss by position</h2>
            <p className={sectionSub}>Unrealized, against what each position cost</p>
            </div>
            <LazyChart
              option={gainLossOptions} ariaLabel="Gain or loss by holding"
              style={{ height: Math.max(160, performance.holdings.length * 28 + 32) }}
            />
          </section>

          <section className={section}>
            <div className={sectionHeader}>
            <h2 className={sectionTitle}>Contributions vs growth</h2>
            <p className={sectionSub}>
              How much of the balance you saved, and how much the market added
            </p>
            </div>
            {growthOptions && <LazyChart option={growthOptions} ariaLabel="Portfolio value over time" className="h-64" />}
          </section>
        </div>
      )}

      {/* Projection: opt-in, fetched only once opened */}
      {performance && performance.holdings.length > 0 && (
        <details
          className={`${section} group border-y border-subtle`}
          onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && setProjectionOpened(true)}
        >
          <summary className="flex items-center justify-between gap-3 min-h-16 py-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
            <span className={sectionTitle}>Projection</span>
            <span className="flex items-center gap-2 text-sm text-sub">
              <span className="hidden sm:inline">Where this account could be, from its own past returns</span>
              <ChevronDown className="w-5 h-5 shrink-0 transition-transform group-open:rotate-180" strokeWidth={1.5} />
            </span>
          </summary>
          <div className="pb-8 pt-2">
            {projectionOpened && (
              <ProjectionPanel accountId={accountId} currency={currency} marketValue={performance.market_value} />
            )}
          </div>
        </details>
      )}

      {/* Canadian market coverage and BoC FX context */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 text-sm text-sub">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            <abbr className="quote-badge no-underline" title="Delayed quote">D</abbr> Delayed about 15 minutes, from Yahoo
            Finance with TMX Money as the backup for TSX &amp; TSX-V
          </span>
          <span aria-hidden="true">·</span>
          <span>
            <abbr className="quote-badge no-underline" data-session="PRE" title="Pre-market or after-hours quote">
              Pre
            </abbr>{" "}
            /{" "}
            <abbr className="quote-badge no-underline" data-session="POST" title="After-hours quote">
              Post
            </abbr>{" "}
            US extended hours
          </span>
          <span aria-hidden="true">·</span>
          <span>Not refreshed outside trading hours once the close is in</span>
          <span aria-hidden="true">·</span>
          <span>Bank of Canada FX daily</span>
        </div>
        {fxAvailable && fxRate && (
          <div className="flex items-center gap-2 shrink-0">
            <span>BoC Valet daily</span>
            <span className="tabular-nums text-main">{fxRate.rate!.toFixed(4)}</span>
            {fxRate.as_of_date && <span className="tabular-nums">{fxRate.as_of_date}</span>}
          </div>
        )}
      </div>

      {/* Add holding modal */}
      {isAddOpen && (
        <div className={modalOverlay}>
          <form
            onSubmit={handleAddHolding}
            className={`${modalPanel} md:max-w-md flex flex-col gap-4`}
          >
            <h3 className={sectionTitle}>Add holding</h3>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>Symbol</label>
                <input
                  required
                  value={newHolding.symbol}
                  onChange={(e) => setNewHolding({ ...newHolding, symbol: e.target.value })}
                  placeholder="VFV or VFV.TO"
                  aria-describedby="symbol-lookup"
                  className={`${inputCls} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="new-holding-name" className={labelCls}>Name (optional)</label>
                <input
                  id="new-holding-name"
                  value={newHolding.name}
                  onChange={(e) => setNewHolding({ ...newHolding, name: e.target.value })}
                  placeholder="Vanguard S&P 500"
                  className={inputCls}
                />
              </div>
            </div>

            {newHolding.symbol.trim() && (
              <div id="symbol-lookup" aria-live="polite" className="-mt-2 text-sm">
                {isLookingUp && !symbolLookup ? (
                  <span className="text-sub">Looking up {newHolding.symbol.trim().toUpperCase()}…</span>
                ) : symbolLookup?.found ? (
                  <span className="text-sub">
                    <span className="font-mono text-main">{symbolLookup.query}</span>
                    {symbolLookup.listing !== symbolLookup.query && (
                      <>
                        {" → "}
                        <span className="font-mono text-main">{symbolLookup.listing}</span>
                      </>
                    )}
                    {symbolLookup.exchange ? ` · ${symbolLookup.exchange}` : ""}
                    {symbolLookup.price != null && (
                      <>
                        {" · "}
                        <span className="tabular-nums text-main">
                          {formatMoney(symbolLookup.price, { currency: symbolLookup.currency || currency })}
                        </span>
                        <QuoteBadge source={symbolLookup.source} session={symbolLookup.session} />
                      </>
                    )}
                  </span>
                ) : symbolLookup ? (
                  <span className="text-warning">
                    No listing found for {symbolLookup.query}. You can still save it and enter prices by hand.
                  </span>
                ) : null}
              </div>
            )}

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className={labelCls}>Purchase date</label>
                <input
                  type="date"
                  required
                  value={newHolding.trade_date}
                  onChange={(e) => setNewHolding({ ...newHolding, trade_date: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label htmlFor="new-holding-price" className={labelCls}>Price today</label>
                <input
                  id="new-holding-price"
                  inputMode="decimal"
                  value={newHolding.price}
                  onChange={(e) => setNewHolding({ ...newHolding, price: e.target.value })}
                  placeholder="Optional"
                  className={`${inputCls} tabular-nums`}
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-4">
              <div>
                <label className={labelCls}>Quantity</label>
                <input
                  required
                  value={newHolding.quantity}
                  onChange={(e) => setNewHolding({ ...newHolding, quantity: e.target.value })}
                  placeholder="100"
                  className={`${inputCls} tabular-nums`}
                />
              </div>
              <div>
                <label className={labelCls}>Total cost</label>
                <input
                  required
                  value={newHolding.cost_basis}
                  onChange={(e) => setNewHolding({ ...newHolding, cost_basis: e.target.value })}
                  placeholder="10000.00"
                  className={`${inputCls} tabular-nums`}
                />
              </div>
              <div>
                <label className={labelCls}>Commission</label>
                <input
                  value={newHolding.fee}
                  onChange={(e) => setNewHolding({ ...newHolding, fee: e.target.value })}
                  className={`${inputCls} tabular-nums`}
                />
              </div>
            </div>
            {addMarketValue !== null && (
              <p className="-mt-2 text-sm text-sub" aria-live="polite" data-testid="new-holding-value">
                Market value ≈{" "}
                <span className="tabular-nums text-main">{formatMoney(addMarketValue, { currency })}</span>{" "}
                ({formatNumber(addQuantity!, 8)} × {formatMoney(addPrice!, { currency })})
              </p>
            )}
            <p className="text-sm text-sub">
              For Canadian securities, add <span className="font-mono text-sub">.TO</span> for TSX (e.g.{" "}
              <span className="font-mono text-sub">XEQT.TO</span>, <span className="font-mono text-sub">VFV.TO</span>) or{" "}
              <span className="font-mono text-sub">.V</span> for TSX Venture. US equities use standard tickers (e.g.{" "}
              <span className="font-mono text-sub">AAPL</span>). Total cost is for the entire position, not per share.
            </p>

            <div className="flex justify-end gap-2 pt-4 border-t border-subtle">
              <button type="button" onClick={() => setIsAddOpen(false)} className={btnSecondary}>
                Cancel
              </button>
              <button type="submit" className={btnPrimary}>
                Add holding
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Price entry modal */}
      {isPriceOpen && (
        <div className={modalOverlay}>
          <form
            onSubmit={handleSavePrices}
            className={`${modalPanel} md:max-w-md flex flex-col gap-4`}
          >
            <div>
              <h3 className={sectionTitle}>Enter prices</h3>
              <p className={sectionSub}>
                Manual quote overrides. Folio also fetches automated quotes for TSX/TSX-V (
                <span className="font-mono text-sub">.TO</span>, <span className="font-mono text-sub">.V</span>), US
                equities, and Bank of Canada exchange rates. Paste one{" "}
                <span className="font-mono text-sub">SYMBOL,PRICE</span> per line.
              </p>
            </div>

            <div>
              <label className={labelCls}>Prices as of</label>
              <input
                type="date"
                required
                value={priceDate}
                onChange={(e) => setPriceDate(e.target.value)}
                className={`${inputCls} tabular-nums`}
              />
            </div>

            <div>
              <label className={labelCls}>Quotes</label>
              <textarea
                required
                rows={7}
                value={priceText}
                onChange={(e) => setPriceText(e.target.value)}
                placeholder={"VFV.TO,145.20\nXEQT.TO,33.85\nZAG.TO,14.02"}
                className="w-full px-3 py-2 rounded-t-lg rounded-b-none border-0 border-b-2 border-default bg-surface-subtle text-base md:text-sm text-main font-mono placeholder:text-sub focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>

            <div className="flex justify-end gap-2 pt-4 border-t border-subtle">
              <button type="button" onClick={() => setIsPriceOpen(false)} className={btnSecondary}>
                Cancel
              </button>
              <button type="submit" className={btnPrimary}>
                Save &amp; revalue
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Phone: a holding's details and Remove */}
      {sheetHolding && (
        <ActionSheet
          open
          onClose={() => setSheetHolding(null)}
          title={sheetHolding.symbol}
          subtitle={sheetHolding.name}
          actions={[
            {
              label: `Remove ${sheetHolding.symbol}`,
              icon: Trash2,
              destructive: true,
              onSelect: () => handleDelete(sheetHolding),
            },
          ]}
        >
          <DetailList
            items={[
              ["Market value", <Money value={sheetHolding.market_value} currency={currency} />],
              [
                "Unrealized",
                <>
                  <Money
                    value={sheetHolding.unrealized_gain}
                    currency={currency}
                    signed
                  />{" "}
                  <span className="text-sub">({percent(sheetHolding.unrealized_gain_pct)})</span>
                </>,
              ],
              ["Quantity", <span className="tabular-nums">{formatNumber(Number(sheetHolding.quantity), 8)}</span>],
              [
                "Price",
                sheetHolding.is_priced ? (
                  <>
                    <Money value={sheetHolding.price ?? 0} currency={currency} />
                    <QuoteBadge
                      source={sheetHolding.price_source}
                      session={sheetHolding.price_session}
                      quotedAt={sheetHolding.price_quoted_at}
                    />
                    <div className="text-sm text-sub tabular-nums">{priceDetail(sheetHolding, currency)}</div>
                  </>
                ) : (
                  <span className="text-warning">No price</span>
                ),
              ],
              ["Cost basis", <Money value={sheetHolding.cost_basis} currency={currency} />],
              ["Weight", <span className="tabular-nums">{weight(sheetHolding)}</span>],
            ]}
          />
        </ActionSheet>
      )}
    </div>
  );
};
