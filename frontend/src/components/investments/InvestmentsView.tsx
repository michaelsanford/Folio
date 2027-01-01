import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, HandCoins, MoreHorizontal, Plus, RefreshCw, Trash2, UploadCloud } from "lucide-react";
import { LazyChart } from "../common/LazyChart";
import { Money } from "../common/Money";
import { Stat, Stats } from "../common/Stat";
import { ProjectionPanel } from "./ProjectionPanel";
import { QuoteBadge, formatQuoteTime } from "./QuoteBadge";
import { QuoteTicker } from "./QuoteTicker";
import { ActivityDialog, isCashHolding } from "./ActivityDialog";
import { ActivityList } from "./ActivityList";
import { isInvestmentAccount } from "../../constants/canadianAccountTypes";
import { useChartTheme } from "../../hooks/useChartTheme";
import { formatDate, formatMoney, formatMoneyCompact, formatNumber, formatPercent, escapeHtml, priceDecimals, todayIsoDate } from "../../utils/format";
import type {
  Account,
  HoldingValuation,
  InvestmentActivity,
  PerformanceResponse,
  QuoteRefreshResponse,
  QuoteSession,
  QuoteSource,
  SymbolLookupResponse,
} from "../../types";
import { normalizeAmount, parseAmount } from "../../utils/parseAmount";
import { api, errorMessage } from "../../services/api";
import { useCanEdit } from "../../hooks/useSession";
import { ActionSheet, DetailList } from "../common/ActionSheet";
import { Dialog } from "../common/Dialog";
import {
  checkboxClass,
  dangerIconButton,
  iconButton,
  inputClass,
  labelText,
  loneText,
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

const PERIOD_ORDER = ["1M", "3M", "YTD", "1Y", "ALL"] as const;

const percent = (value: number | null) => formatPercent(value, { digits: 2, signed: true });

/** "Name 48%, Name 40%, ..." for a chart's screen-reader summary. */
const shareSummary = (title: string, data: { name: string; value: number }[]): string => {
  const total = data.reduce((sum, d) => sum + d.value, 0);
  if (data.length === 0 || total <= 0) return `${title}: no positions with a value yet`;
  return `${title}: ${data.map((d) => `${d.name} ${formatPercent((d.value / total) * 100)}`).join(", ")}`;
};

const todayIso = todayIsoDate;

type PriceFormat = { currency: string; decimals: number };

/** A price is shown in its own currency, which may not be the account's, and in full below a dollar. */
const priceFormat = (h: HoldingValuation, accountCurrency: string): PriceFormat => ({
  currency: h.price_currency || accountCurrency,
  decimals: priceDecimals(h.price),
});

const NET_INVESTED_CAPTION = {
  RECORDED: "Contributions less withdrawals",
  WITH_PURCHASES: "Including purchases without a recorded contribution",
  COST: "What you paid for holdings, since no contributions are recorded",
};

/** Why a holding is shown at cost. */
const unpricedReason = (h: HoldingValuation) => (h.missing_rate ? `No ${h.missing_rate} exchange rate` : "No price");

/** Line under a price: when it was quoted, or that it was typed in. */
function priceDetail(h: HoldingValuation, price: PriceFormat): string {
  if (!h.price_source || h.price_source === "MANUAL") {
    if (!h.price_as_of) return "";
    return `Entered ${formatDate(h.price_as_of, "month")}`;
  }
  if ((h.price_session === "PRE" || h.price_session === "POST") && h.previous_close != null) {
    return `Close ${formatMoney(h.previous_close, price)}`;
  }
  return formatQuoteTime(h.price_quoted_at) ?? `As of ${formatDate(h.price_as_of, "month")}`;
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
  // A failed load shows in the holdings area, with Retry; `error` is for actions (refreshing quotes).
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isFetchingQuotes, setIsFetchingQuotes] = useState(false);
  const [fxRate, setFxRate] = useState<{
    pair: string;
    rate: number | null;
    source?: string;
    as_of_date?: string;
  } | null>(null);

  useEffect(() => {
    const previous = document.title;
    document.title = "Investments · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const uid = useId();
  const activityHeadingId = `${uid}-activity`;
  const addFormId = `${uid}-add`;
  const priceFormId = `${uid}-prices`;
  const [addError, setAddError] = useState<string | null>(null);
  const [addSaving, setAddSaving] = useState(false);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [priceSaving, setPriceSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState<HoldingValuation | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deleteOpenerRef = useRef<HTMLElement | null>(null);
  const keepButtonRef = useRef<HTMLButtonElement>(null);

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
  const [activities, setActivities] = useState<InvestmentActivity[] | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  // Recording (empty, or a sale of `sellSymbol`) or editing `activity`.
  const [activityForm, setActivityForm] = useState<{ activity?: InvestmentActivity; sellSymbol?: string } | null>(null);
  // Unchosen (null): pay with cash whenever the cash covers the cost.
  const [payChoice, setPayChoice] = useState<boolean | null>(null);
  const savedRef = useRef(false);

  // A position sold out takes the button that opened the form with it.
  // Runs after the dialog has handed focus back.
  useEffect(() => {
    if (activityForm || !savedRef.current) return;
    savedRef.current = false;
    if (!document.activeElement || document.activeElement.matches("body, main")) {
      document.getElementById(activityHeadingId)?.focus();
    }
  }, [activityForm, activityHeadingId]);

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

  // Only the newest request may fill the page: a slow reply for the account
  // chosen before must not show its holdings, with their Delete, under this one.
  const latestRequest = useRef(0);
  const load = async () => {
    const id = accountIdRef.current;
    const requestId = ++latestRequest.current;
    if (!id) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    // Its own failure: the holdings still show without the list.
    const list = api.getInvestmentActivities(id).then(
      (rows) => {
        if (requestId !== latestRequest.current) return;
        setActivities(rows);
        setActivityError(null);
      },
      (err) => {
        if (requestId === latestRequest.current) setActivityError(errorMessage(err));
      }
    );
    try {
      const report = await api.getPerformance(id);
      if (requestId !== latestRequest.current) return;
      setPerformance(report);
      setLoadError(null);
    } catch (err) {
      if (requestId !== latestRequest.current) return;
      setLoadError(errorMessage(err));
    } finally {
      if (requestId === latestRequest.current) setIsLoading(false);
    }
    await list;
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
    latestRequest.current++; // a reply still on its way is for another account
    setPerformance(null);
    setLoadError(null);
    setConfirmingDelete(null);
    setSheetHolding(null);
    setActivities(null);
    setActivityError(null);
    setActivityForm(null);
    if (!accountId || autoRefreshPendingRef.current || autoRefreshDue()) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  // Largest positions first; weights are shares of total market value.
  const sortedHoldings = useMemo(
    () => [...(performance?.holdings ?? [])].sort((a, b) => b.market_value - a.market_value),
    [performance]
  );
  // Shown at cost for one of two reasons, each with its own message.
  const unconverted = sortedHoldings.filter((h) => h.missing_rate);
  const withoutPrice = (performance?.unpriced_holdings ?? []).filter(
    (symbol) => !unconverted.some((h) => h.symbol === symbol)
  );
  const totalValue = sortedHoldings.reduce((sum, h) => sum + Math.max(0, h.market_value), 0);
  const weight = (h: HoldingValuation) =>
    totalValue > 0 ? formatPercent((Math.max(0, h.market_value) / totalValue) * 100, { digits: 1 }) : "—";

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
      } else if (automatic) {
        void loadFxRate();
      }
      const at = res.refreshed_at || new Date().toISOString();
      setQuotesRefreshedAt(at);
      sessionSet(REFRESHED_AT_KEY, at);
      if (!automatic || res.failed_count > 0) setNotice(summarizeRefresh(res));

      if (automatic) autoRefreshPendingRef.current = false;
      await load();
      onDataModified();
    } catch (err) {
      if (!automatic) {
        setError(`Couldn't refresh the prices. ${errorMessage(err)}`);
      } else {
        // The page skipped its first load (and FX lookup) for this refresh, so load them now.
        autoRefreshPendingRef.current = false;
        void loadFxRate();
        await load();
      }
    } finally {
      setIsFetchingQuotes(false);
    }
  };

  // Once per browser session, refresh quotes when the page first opens.
  // The refresh already fetches the BoC FX rate; otherwise fetch it directly
  // so we never issue both requests concurrently on mount.
  useEffect(() => {
    if (autoRefreshDue()) {
      autoRefreshStartedRef.current = true;
      autoRefreshPendingRef.current = true;
      setIsLoading(true); // the refresh's reload ends it
      sessionSet(AUTO_REFRESH_KEY, "1");
      void refreshQuotes({ automatic: true });
      return;
    }
    if (!autoRefreshStartedRef.current && !fxRate) {
      void loadFxRate();
    }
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
  // A price the lookup filled in is plain decimal text, whatever the person's number format.
  const typedPrice = newHolding.price.trim();
  const isLookedUpPrice = typedPrice !== "" && typedPrice === autoPriceRef.current;
  const addPriceText = isLookedUpPrice ? typedPrice : normalizeAmount(typedPrice);
  const addPrice = addPriceText === null ? null : Number(addPriceText);
  // The price is in the currency of the listing found, or else the account's.
  const addPriceCurrency = (symbolLookup?.found && symbolLookup.currency) || currency;
  const addMarketValue = addQuantity !== null && addPrice !== null ? addQuantity * addPrice : null;

  const cashAvailable = performance?.holdings.find((h) => h.symbol === `$${currency}`)?.market_value ?? 0;
  // What buying would take from cash: nothing yet counts as covered.
  const addCost = (parseAmount(newHolding.cost_basis) ?? 0) + (parseAmount(newHolding.fee) ?? 0);
  const cashCovers = Math.round(addCost * 100) <= Math.round(cashAvailable * 100);
  const payFromCash = cashAvailable > 0 && cashCovers && (payChoice ?? true);

  const handleAddHolding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addSaving) return;
    const quantity = normalizeAmount(newHolding.quantity);
    const costBasis = normalizeAmount(newHolding.cost_basis);
    const fee = newHolding.fee.trim() ? normalizeAmount(newHolding.fee) : "0";
    if (quantity === null || costBasis === null || fee === null || (typedPrice && addPriceText === null)) {
      const field = quantity === null ? "quantity" : costBasis === null ? "total cost" : fee === null ? "commission" : "price";
      setAddError(`Couldn't read the ${field}. Write it as a number, such as 1234.50.`);
      return;
    }
    setAddError(null);
    setAddSaving(true);
    const lookedUp = Boolean(symbolLookup?.found && isLookedUpPrice && symbolLookup.source);
    try {
      await api.createHolding({
        account_id: accountId,
        // Save the listing the lookup found (XEQT -> XEQT.TO), so it can be quoted.
        symbol: symbolLookup?.found && symbolLookup.listing ? symbolLookup.listing : newHolding.symbol,
        name: newHolding.name.trim() || undefined,
        lots: [
          {
            trade_date: newHolding.trade_date,
            quantity,
            cost_basis: costBasis,
            fee,
          },
        ],
        ...(typedPrice && addPriceText !== null
          ? lookedUp
            ? {
                price: addPriceText,
                price_source: symbolLookup!.source as QuoteSource,
                price_session: symbolLookup!.session as QuoteSession | null,
              }
            : { price: addPriceText, price_source: "MANUAL" as QuoteSource }
          : {}),
        price_currency: addPriceCurrency,
        ...(payFromCash ? { pay_from_cash: true } : {}),
      });
      setIsAddOpen(false);
      setNewHolding(emptyHolding());
      autoNameRef.current = "";
      autoPriceRef.current = "";
      setNotice(`Added position in ${(symbolLookup?.found && symbolLookup.listing) || newHolding.symbol.toUpperCase()}`);
      setSymbolLookup(null);
      await load();
      onDataModified();
    } catch (err) {
      setAddError(`Couldn't save the holding. ${errorMessage(err)}`);
    } finally {
      setAddSaving(false);
    }
  };

  const handleSavePrices = async (e: React.FormEvent) => {
    e.preventDefault();
    if (priceSaving) return;
    setPriceError(null);
    const quotes: { symbol: string; as_of_date: string; price: string }[] = [];
    for (const rawLine of priceText.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      // Only the first comma separates: the rest is the price, "145,20" included.
      const comma = line.indexOf(",");
      const symbol = line.slice(0, Math.max(comma, 0)).trim();
      const price = comma < 0 ? null : normalizeAmount(line.slice(comma + 1), { strict: true });
      if (!symbol || price === null) {
        setPriceError(`Couldn't read the line "${line}". Write each price as SYMBOL,PRICE, such as VFV.TO,145.20.`);
        return;
      }
      quotes.push({ symbol: symbol.toUpperCase(), as_of_date: priceDate, price });
    }
    if (quotes.length === 0) {
      setPriceError("Enter at least one price.");
      return;
    }
    setPriceSaving(true);
    try {
      const res = await api.upsertPrices(quotes.map((q) => ({ ...q, currency })));
      await api.revalueInvestments();
      setIsPriceOpen(false);
      setPriceText("");
      setNotice(`Updated ${res.length} holding prices.`);
      await load();
      onDataModified();
    } catch (err) {
      setPriceError(`Couldn't save the prices. ${errorMessage(err)}`);
    } finally {
      setPriceSaving(false);
    }
  };

  const accountName = investmentAccounts.find((a) => a.id === accountId)?.name ?? "this account";

  const requestDelete = (holding: HoldingValuation) => {
    deleteOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDeleteError(null);
    setConfirmingDelete(holding);
  };

  const cancelDelete = () => {
    setConfirmingDelete(null);
    setDeleteError(null);
    const opener = deleteOpenerRef.current;
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus();
    });
  };

  // Move focus to the safe choice when the question appears.
  useEffect(() => {
    if (!confirmingDelete) return;
    const frame = requestAnimationFrame(() => keepButtonRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [confirmingDelete]);

  const handleDelete = async () => {
    if (!confirmingDelete || deleting) return;
    const holding = confirmingDelete;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteHolding(holding.holding_id);
      setConfirmingDelete(null);
      setNotice(`Deleted ${holding.symbol} from ${accountName}.`);
      await load();
      onDataModified();
    } catch (err) {
      setDeleteError(`Couldn't delete ${holding.symbol}. ${errorMessage(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  const tooltipBase = useMemo(() => ({
    backgroundColor: chartTheme.tooltipBg,
    borderColor: chartTheme.tooltipBorder,
    borderWidth: 1,
    padding: [8, 12],
    extraCssText: "border-radius: 8px; box-shadow: none;",
    textStyle: { color: chartTheme.tooltipText, fontSize: chartTheme.labelFontSize, fontFamily: chartTheme.fontFamily },
  }), [chartTheme]);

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
  }, [sortedHoldings, currency, chartTheme, tooltipBase]);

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
  }, [performance, currency, chartTheme, tooltipBase]);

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
  }, [performance, currency, chartTheme, tooltipBase]);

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
  }, [performance, chartTheme, tooltipBase]);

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
  }, [performance, currency, chartTheme, tooltipBase]);

  const allocationLabel = shareSummary("Allocation by position", allocationOptions.series[0].data);
  const assetClassLabel = shareSummary("Allocation by asset class", assetClassOptions.series[0].data);
  const gainLossLabel = (() => {
    const all = performance?.holdings ?? [];
    if (all.length === 0) return "Gain or loss by position: no holdings";
    const ranked = [...all].sort((a, b) => b.unrealized_gain - a.unrealized_gain);
    const shown = ranked.slice(0, 6).map((h) => `${h.symbol} ${formatMoney(h.unrealized_gain, { currency, signed: true, cents: false })}`);
    const more = ranked.length > 6 ? `, and ${ranked.length - 6} more` : "";
    return `Gain or loss by position, largest first: ${shown.join(", ")}${more}`;
  })();
  const returnsLabel = (() => {
    const parts = PERIOD_ORDER.flatMap((p) => {
      const tw = performance?.returns[p]?.time_weighted;
      const mw = performance?.returns[p]?.money_weighted;
      if ((tw ?? null) === null && (mw ?? null) === null) return [];
      const bits = [tw != null ? `time-weighted ${percent(tw)}` : null, mw != null ? `money-weighted ${percent(mw)}` : null];
      return [`${p} ${bits.filter(Boolean).join(", ")}`];
    });
    return parts.length ? `Returns by period: ${parts.join("; ")}` : "Returns by period: not enough data yet";
  })();
  const growthLabel = performance
    ? `Contributions and growth: you added ${formatMoney(performance.net_invested, { currency, cents: false })} and the market added ${formatMoney(performance.market_growth, { currency, signed: true, cents: false })}, for a value of ${formatMoney(performance.market_value, { currency, cents: false })}`
    : "";

  const btnPrimary = primaryButton;
  const btnSecondary = secondaryButton;
  const inputCls = inputClass;
  const labelCls = `block ${labelText} mb-1`;

  if (investmentAccounts.length === 0) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center">
        <h1 className="text-2xl md:text-3xl font-semibold text-main break-words">No investment accounts yet</h1>
        <p className="mt-2 text-base text-sub max-w-md mx-auto">
          Create an account of type <span className="text-main font-medium">Investment</span>{" "}
          to track holdings, cost basis, and returns. Balances are derived from your positions.
        </p>
        {onImportHoldings && canEdit && (
          <button onClick={onImportHoldings} className={`${btnSecondary} mt-4 mx-auto`}>
            <UploadCloud className="w-4 h-4 text-sub" strokeWidth={1.5} aria-hidden="true" /> Import a holdings export
          </button>
        )}
      </div>
    );
  }

  const openAdd = () => {
    setAddError(null);
    setPayChoice(null);
    setIsAddOpen(true);
  };

  const account = investmentAccounts.find((a) => a.id === accountId);

  const reload = async () => {
    await load();
    onDataModified();
  };

  const handleActivitySaved = async (message: string) => {
    await reload();
    savedRef.current = true;
    setActivityForm(null);
    setNotice(message);
  };

  const fxAvailable = fxRate?.rate !== null && fxRate?.rate !== undefined;

  return (
    <div className={`max-w-7xl mx-auto ${pageStack}`}>
      <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main">Investments</h1>
      {error && (
        <div role="alert" className="p-4 rounded-lg bg-negative-subtle text-base md:text-sm text-negative flex flex-wrap items-center justify-between gap-3">
          <span className="break-words min-w-0">{error}</span>
          <button onClick={() => setError(null)} className="text-negative hover:underline underline-offset-4 font-medium">
            Dismiss
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="p-4 rounded-lg bg-positive-subtle text-base md:text-sm text-positive flex flex-wrap items-center justify-between gap-3">
          <span className="break-words min-w-0">{notice}</span>
          <button onClick={() => setNotice(null)} className="text-positive hover:underline underline-offset-4 font-medium">
            Dismiss
          </button>
        </div>
      )}

      {/* Account selector and actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Account"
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
              title={`Bank of Canada USD/CAD daily exchange rate${fxRate.as_of_date ? ` as of ${formatDate(fxRate.as_of_date)}` : ""}`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-positive" aria-hidden="true" />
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
            aria-busy={isFetchingQuotes}
            className={`${btnSecondary} disabled:opacity-50 disabled:cursor-not-allowed`}
            title="Fetch delayed prices (Yahoo Finance, with TMX Money for TSX/TSX-V) and the Bank of Canada USD/CAD rate. Listings outside their trading hours are skipped once their close is recorded."
          >
            <RefreshCw
              className={`w-4 h-4 text-sub ${isFetchingQuotes ? "animate-spin motion-reduce:animate-none" : ""}`}
              strokeWidth={1.5}
              aria-hidden="true"
            />
            Refresh prices
          </button>
          <button type="button" onClick={() => { setPriceError(null); setIsPriceOpen(true); }} className={btnSecondary}>
            Enter prices…
          </button>
          {onImportHoldings && (
            <button type="button" onClick={onImportHoldings} className={btnSecondary}>
              <UploadCloud className="w-4 h-4 text-sub" strokeWidth={1.5} aria-hidden="true" /> Import holdings
            </button>
          )}
          <button type="button" onClick={() => setActivityForm({})} disabled={!performance} className={btnSecondary}>
            Record activity
          </button>
          <button type="button" onClick={openAdd} className={btnPrimary}>
            <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add holding
          </button>
          </>)}
        </div>
      </div>

      {unconverted.length > 0 && (
        <div className="p-4 rounded-lg bg-warning-subtle text-base md:text-sm text-warning flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} aria-hidden="true" />
          <span>
            No exchange rate for {[...new Set(unconverted.map((h) => h.missing_rate))].join(", ")} yet, so{" "}
            <span className="font-medium font-mono">{unconverted.map((h) => h.symbol).join(", ")}</span>{" "}
            {unconverted.length === 1 ? "is" : "are"} shown at cost, not at the latest price.
          </span>
        </div>
      )}
      {performance && withoutPrice.length > 0 && (
        <div className="p-4 rounded-lg bg-warning-subtle text-base md:text-sm text-warning flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.5} aria-hidden="true" />
          <span>
            No price recorded for{" "}
            <span className="font-medium font-mono">{withoutPrice.join(", ")}</span>. Those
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
          <Stat label="Money you added" caption={NET_INVESTED_CAPTION[performance.net_invested_basis ?? "RECORDED"]}>
            <Money value={performance.net_invested} currency={currency} size="l" />
          </Stat>
          <Stat label="Market growth" caption="Value beyond what you put in">
            <Money value={performance.market_growth} currency={currency} size="l" signed />
          </Stat>
        </Stats>
      )}

      {/* Holdings */}
      <section className={section} aria-labelledby={`${uid}-holdings`} aria-busy={isLoading}>
        <div className={sectionHeader}>
          <h2 id={`${uid}-holdings`} className={sectionTitle}>Holdings</h2>
        </div>

        {confirmingDelete && (
          <div role="alert" className="mb-4 rounded-lg bg-negative-subtle p-4">
            <p className="text-base text-main break-words">
              <span className="font-semibold">
                Delete {confirmingDelete.symbol} from {accountName}?
              </span>{" "}
              This removes the holding and its purchase history. It can&rsquo;t be undone.
            </p>
            {deleteError && <p className="mt-2 text-base md:text-sm text-negative break-words">{deleteError}</p>}
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button ref={keepButtonRef} type="button" onClick={cancelDelete} className={btnSecondary}>
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleDelete()}
                disabled={deleting}
                aria-busy={deleting}
                className="h-11 md:h-10 px-5 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--fin-negative)] text-white text-base md:text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                {deleting ? "Deleting…" : "Delete for good"}
              </button>
            </div>
          </div>
        )}

        {isLoading || (!performance && !loadError) ? (
          <p role="status" className={`py-10 px-4 text-center ${loneText}`}>
            Loading positions…
          </p>
        ) : loadError ? (
          <div role="alert" className="py-10 px-4 text-center">
            <p className={`${loneText} text-main font-medium break-words`}>{"Couldn't load your holdings."}</p>
            <p className="mt-2 text-base md:text-sm text-sub break-words">{loadError}</p>
            <button type="button" onClick={() => void load()} className={`${btnSecondary} mt-4 mx-auto`}>
              <RefreshCw className="w-4 h-4 text-sub" strokeWidth={1.5} aria-hidden="true" /> Retry
            </button>
          </div>
        ) : sortedHoldings.length === 0 ? (
          <div className="py-10 px-4 text-center">
            <p className={`${loneText} text-main font-medium break-words`}>No holdings yet</p>
            <p className="mt-2 text-base md:text-sm text-sub max-w-md mx-auto">
              Add what you own in {accountName} to see its value, gains and returns. Type a position in, or import a
              holdings export from your broker.
            </p>
            {canEdit && (
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={openAdd} className={btnPrimary}>
                  <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add your first holding
                </button>
                {onImportHoldings && (
                  <button type="button" onClick={onImportHoldings} className={btnSecondary}>
                    <UploadCloud className="w-4 h-4 text-sub" strokeWidth={1.5} aria-hidden="true" /> Import a broker file
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Phone rows (< md): read-only; details and Delete are in a sheet */}
            <div className="money-stack block md:hidden border-y border-subtle divide-y divide-subtle" data-testid="holdings-phone-list">
              {sortedHoldings.map((h) => (
                <div
                  key={h.holding_id}
                  className="py-4 space-y-2"
                  role="presentation"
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
                        <MoreHorizontal className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-sub tabular-nums">
                    <span>{weight(h)} of portfolio</span>
                    <span aria-hidden="true">·</span>
                    <span>Qty {formatNumber(Number(h.quantity), 8)}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {h.is_priced ? (
                        <>
                          Price <Money value={h.price ?? 0} {...priceFormat(h, currency)} className="text-sub" />
                          <QuoteBadge source={h.price_source} session={h.price_session} quotedAt={h.price_quoted_at} />
                        </>
                      ) : (
                        <span className="text-warning">{unpricedReason(h)}</span>
                      )}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Cost <Money value={h.cost_basis} currency={currency} className="text-sub" />
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Holdings table (tablet and desktop); cost basis and weight from lg */}
            <div className="hidden md:block border-b border-subtle">
              <table className="money-stack w-full table-fixed text-sm lg:text-base">
                <caption className="sr-only">Holdings in {accountName}, largest first</caption>
                <thead>
                  <tr className="text-sm text-sub border-y border-subtle">
                    <th scope="col" className="text-left font-normal h-10 px-3 w-[20%]">Symbol</th>
                    <th scope="col" className="text-right font-normal h-10 px-3 w-[12%]">Quantity</th>
                    <th scope="col" className="text-right font-normal h-10 px-3 w-[14%]">Price</th>
                    <th scope="col" className="hidden lg:table-cell text-right font-normal h-10 px-3 w-[13%]">Cost basis</th>
                    <th scope="col" className="text-right font-normal h-10 px-3 w-[14%]">Market value</th>
                    <th scope="col" className="hidden lg:table-cell text-right font-normal h-10 px-3 w-[9%]">Weight</th>
                    <th scope="col" className="text-right font-normal h-10 px-3 w-[13%]">Unrealized</th>
                    <th scope="col" className="h-10 px-2 w-11 lg:w-24">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {sortedHoldings.map((h) => (
                    <tr key={h.holding_id} className="h-14 bg-surface-hover transition-colors">
                      <td className="px-3 min-w-0">
                        <div className="text-main font-mono break-all">{h.symbol}</div>
                        {h.name && <div className="text-sm text-sub break-words">{h.name}</div>}
                      </td>
                      <td className="px-3 text-right text-sub tabular-nums break-words">
                        {formatNumber(Number(h.quantity), 8)}
                      </td>
                      <td className="px-3 text-right break-words">
                        {h.is_priced ? (
                          <>
                            <Money value={h.price ?? 0} {...priceFormat(h, currency)} className="text-main" />
                            <QuoteBadge source={h.price_source} session={h.price_session} quotedAt={h.price_quoted_at} />
                            <div className="text-sm tabular-nums text-sub">{priceDetail(h, priceFormat(h, currency))}</div>
                          </>
                        ) : (
                          <span className="text-sm text-warning">{unpricedReason(h)}</span>
                        )}
                      </td>
                      <td className="hidden lg:table-cell px-3 text-right break-words">
                        <Money value={h.cost_basis} currency={currency} className="text-sub" />
                      </td>
                      <td className="px-3 text-right break-words">
                        <Money value={h.market_value} currency={currency} className="text-main" />
                      </td>
                      <td className="hidden lg:table-cell px-3 text-right text-sub tabular-nums break-words">{weight(h)}</td>
                      <td className="px-3 text-right break-words">
                        <Money value={h.unrealized_gain} currency={currency} signed />
                        <div className="text-sm tabular-nums text-sub">{percent(h.unrealized_gain_pct)}</div>
                      </td>
                      <td className="px-2 text-right">
                        {canEdit && (
                          <div className="flex flex-col items-end lg:flex-row lg:justify-end">
                            {!isCashHolding(h) && (
                              <button
                                type="button"
                                onClick={() => setActivityForm({ sellSymbol: h.symbol })}
                                aria-label={`Record sale of ${h.symbol}`}
                                title="Record sale"
                                className={iconButton}
                              >
                                <HandCoins className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => requestDelete(h)}
                              aria-label={`Delete ${h.symbol}`}
                              className={dangerIconButton}
                            >
                              <Trash2 className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      {performance && account && (
        <ActivityList
          key={accountId}
          headingId={activityHeadingId}
          activities={activities}
          loadError={activityError}
          onRetry={() => void load()}
          currency={currency}
          canEdit={canEdit}
          onEdit={(activity) => setActivityForm({ activity })}
          onDeleted={async (activity) => {
            await reload();
            setNotice(`Deleted the ${activity.type === "SELL" ? "sale" : "activity"}.`);
          }}
        />
      )}

      {activityForm && account && performance && (
        <ActivityDialog
          account={account}
          holdings={sortedHoldings}
          cash={cashAvailable}
          hasCashPosition={performance.has_cash_position ?? cashAvailable > 0}
          activity={activityForm.activity}
          sellSymbol={activityForm.sellSymbol}
          onClose={() => setActivityForm(null)}
          onSaved={handleActivitySaved}
        />
      )}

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
              <caption className="sr-only">Returns by period</caption>
              <thead>
                <tr className="text-sm text-sub border-y border-subtle">
                  <th scope="col" className="text-left font-normal h-10 pr-2 w-[32%] sm:w-auto">Measure</th>
                  {PERIOD_ORDER.map((p) => (
                    <th key={p} scope="col" className="text-right font-normal h-10 px-1 sm:px-3">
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
                    <th scope="row" className="pr-2 text-left font-normal text-main break-words">{label}</th>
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
            A dash means Folio can&rsquo;t work out that period: it doesn&rsquo;t know what the account held, or what
            that was worth, when the period began or money moved. A holdings import, for example, doesn&rsquo;t say when
            each position was bought.
          </p>
          {(performance.implied_contributions ?? 0) > 0 && (
            <p className="mt-2 text-sm text-sub">
              These returns count <Money value={performance.implied_contributions ?? 0} currency={currency} /> of
              purchases as money you put in on the day you bought, because no contribution, sale or dividend on record
              paid for them.
            </p>
          )}
          {returnsChartOptions && (
            <>
              <h3 className="mt-10 text-base font-semibold text-main">Returns by period</h3>
              <LazyChart option={returnsChartOptions} ariaLabel={returnsLabel} className="h-56 mt-3" />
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
            <LazyChart option={allocationOptions} ariaLabel={allocationLabel} className="h-64" />
          </section>

          <section className={section}>
            <div className={sectionHeader}>
            <h2 className={sectionTitle}>Allocation by asset class</h2>
            <p className={sectionSub}>Equity, bonds, cash and the rest</p>
            </div>
            <LazyChart option={assetClassOptions} ariaLabel={assetClassLabel} className="h-64" />
          </section>

          <section className={section}>
            <div className={sectionHeader}>
            <h2 className={sectionTitle}>Gain and loss by position</h2>
            <p className={sectionSub}>Unrealized, against what each position cost</p>
            </div>
            <LazyChart
              option={gainLossOptions} ariaLabel={gainLossLabel}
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
            {growthOptions && <LazyChart option={growthOptions} ariaLabel={growthLabel} className="h-64" />}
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
              <ChevronDown className="w-5 h-5 shrink-0 transition-transform group-open:rotate-180" strokeWidth={1.5} aria-hidden="true" />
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
          <div className="flex flex-wrap items-center gap-2">
            <span>BoC Valet daily</span>
            <span className="tabular-nums text-main">{fxRate.rate!.toFixed(4)}</span>
            {fxRate.as_of_date && <span className="tabular-nums">{formatDate(fxRate.as_of_date)}</span>}
          </div>
        )}
      </div>

      {isAddOpen && (
        <Dialog
          title="Add holding"
          description={`To ${accountName}`}
          onClose={() => setIsAddOpen(false)}
          dismissOnBackdrop={false}
          footer={
            <>
              {addError && (
                <p role="alert" className="w-full text-base md:text-sm text-negative break-words">
                  {addError}
                </p>
              )}
              <button type="button" onClick={() => setIsAddOpen(false)} className={btnSecondary}>
                Cancel
              </button>
              <button type="submit" form={addFormId} disabled={addSaving} aria-busy={addSaving} className={btnPrimary}>
                {addSaving ? "Saving…" : "Save holding"}
              </button>
            </>
          }
        >
          <form id={addFormId} onSubmit={handleAddHolding} className="flex flex-col gap-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor={`${uid}-symbol`} className={labelCls}>Symbol</label>
                <input
                  id={`${uid}-symbol`}
                  required
                  value={newHolding.symbol}
                  onChange={(e) => setNewHolding({ ...newHolding, symbol: e.target.value })}
                  placeholder="VFV or VFV.TO"
                  autoCapitalize="characters"
                  autoComplete="off"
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
              <div id="symbol-lookup" aria-live="polite" className="-mt-2 text-sm break-words">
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
                          {formatMoney(symbolLookup.price, {
                            currency: symbolLookup.currency || currency,
                            decimals: priceDecimals(symbolLookup.price),
                          })}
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

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor={`${uid}-date`} className={labelCls}>Purchase date</label>
                <input
                  id={`${uid}-date`}
                  type="date"
                  required
                  value={newHolding.trade_date}
                  onChange={(e) => setNewHolding({ ...newHolding, trade_date: e.target.value })}
                  className={inputCls}
                />
              </div>
              <div>
                <label htmlFor="new-holding-price" className={labelCls}>
                  Price today{addPriceCurrency !== currency ? ` (${addPriceCurrency})` : ""}
                </label>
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

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label htmlFor={`${uid}-quantity`} className={labelCls}>Quantity</label>
                <input
                  id={`${uid}-quantity`}
                  required
                  inputMode="decimal"
                  value={newHolding.quantity}
                  onChange={(e) => setNewHolding({ ...newHolding, quantity: e.target.value })}
                  placeholder="100"
                  className={`${inputCls} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor={`${uid}-cost`} className={labelCls}>
                  Total cost{addPriceCurrency !== currency ? ` (${currency})` : ""}
                </label>
                <input
                  id={`${uid}-cost`}
                  required
                  inputMode="decimal"
                  value={newHolding.cost_basis}
                  onChange={(e) => setNewHolding({ ...newHolding, cost_basis: e.target.value })}
                  placeholder="10000.00"
                  className={`${inputCls} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor={`${uid}-fee`} className={labelCls}>Commission</label>
                <input
                  id={`${uid}-fee`}
                  inputMode="decimal"
                  value={newHolding.fee}
                  onChange={(e) => setNewHolding({ ...newHolding, fee: e.target.value })}
                  className={`${inputCls} tabular-nums`}
                />
              </div>
            </div>
            {addMarketValue !== null && (
              <p className="-mt-2 text-sm text-sub break-words" aria-live="polite" data-testid="new-holding-value">
                Market value ≈{" "}
                <span className="tabular-nums text-main">{formatMoney(addMarketValue, { currency: addPriceCurrency })}</span>{" "}
                ({formatNumber(addQuantity!, 8)} ×{" "}
                {formatMoney(addPrice!, { currency: addPriceCurrency, decimals: priceDecimals(addPrice) })})
              </p>
            )}
            {cashAvailable > 0 && (
              <div>
                <label className="flex items-start gap-3 min-h-11 md:min-h-0 py-2 text-base md:text-sm text-main cursor-pointer">
                  <input
                    type="checkbox"
                    checked={payFromCash}
                    disabled={!cashCovers}
                    onChange={(e) => setPayChoice(e.target.checked)}
                    aria-describedby={cashCovers ? undefined : `${uid}-short`}
                    className={`${checkboxClass} shrink-0 mt-0.5`}
                  />
                  <span className="min-w-0 break-words">
                    Pay with cash in this account ({formatMoney(cashAvailable, { currency })} available)
                  </span>
                </label>
                {!cashCovers && (
                  <p id={`${uid}-short`} className="text-sm text-sub break-words">
                    Not enough cash: this costs {formatMoney(addCost, { currency })}.
                  </p>
                )}
              </div>
            )}
            <p className="text-sm text-sub">
              For Canadian securities, add <span className="font-mono text-sub">.TO</span> for TSX (e.g.{" "}
              <span className="font-mono text-sub">XEQT.TO</span>, <span className="font-mono text-sub">VFV.TO</span>) or{" "}
              <span className="font-mono text-sub">.V</span> for TSX Venture. US equities use standard tickers (e.g.{" "}
              <span className="font-mono text-sub">AAPL</span>). Total cost is for the entire position, not per share.
            </p>
          </form>
        </Dialog>
      )}

      {isPriceOpen && (
        <Dialog
          title="Enter prices"
          description={`Manual quote overrides, in ${currency}. Paste one SYMBOL,PRICE per line.`}
          onClose={() => setIsPriceOpen(false)}
          dismissOnBackdrop={false}
          footer={
            <>
              {priceError && (
                <p role="alert" className="w-full text-base md:text-sm text-negative break-words">
                  {priceError}
                </p>
              )}
              <button type="button" onClick={() => setIsPriceOpen(false)} className={btnSecondary}>
                Cancel
              </button>
              <button type="submit" form={priceFormId} disabled={priceSaving} aria-busy={priceSaving} className={btnPrimary}>
                {priceSaving ? "Saving…" : "Save & revalue"}
              </button>
            </>
          }
        >
          <form id={priceFormId} onSubmit={handleSavePrices} className="flex flex-col gap-4">
            <p className="text-sm text-sub">
              Folio also fetches automated quotes for TSX/TSX-V (<span className="font-mono text-sub">.TO</span>,{" "}
              <span className="font-mono text-sub">.V</span>), US equities, and Bank of Canada exchange rates.
            </p>
            <div>
              <label htmlFor={`${uid}-price-date`} className={labelCls}>Prices as of</label>
              <input
                id={`${uid}-price-date`}
                type="date"
                required
                value={priceDate}
                onChange={(e) => setPriceDate(e.target.value)}
                className={`${inputCls} tabular-nums`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-quotes`} className={labelCls}>Quotes</label>
              <textarea
                id={`${uid}-quotes`}
                required
                rows={7}
                value={priceText}
                onChange={(e) => setPriceText(e.target.value)}
                placeholder={"VFV.TO,145.20\nXEQT.TO,33.85\nZAG.TO,14.02"}
                className="w-full px-3 py-2 rounded-t-lg rounded-b-none border-0 border-b-2 border-default bg-surface-subtle text-base md:text-sm text-main font-mono placeholder:text-sub focus:outline-none focus:border-[var(--accent-primary)]"
              />
            </div>
          </form>
        </Dialog>
      )}
      {/* Phone: a holding's details and Remove */}
      {sheetHolding && (
        <ActionSheet
          open
          onClose={() => setSheetHolding(null)}
          title={sheetHolding.symbol}
          subtitle={sheetHolding.name}
          actions={
            canEdit
              ? [
                  ...(isCashHolding(sheetHolding)
                    ? []
                    : [
                        {
                          label: "Record sale",
                          icon: HandCoins,
                          onSelect: () => setActivityForm({ sellSymbol: sheetHolding.symbol }),
                        },
                      ]),
                  {
                    label: `Delete ${sheetHolding.symbol}`,
                    icon: Trash2,
                    destructive: true,
                    onSelect: () => requestDelete(sheetHolding),
                  },
                ]
              : []
          }
        >
          <DetailList
            items={[
              ["Market value", <Money key="market-value" value={sheetHolding.market_value} currency={currency} />],
              [
                "Unrealized",
                <React.Fragment key="unrealized">
                  <Money
                    value={sheetHolding.unrealized_gain}
                    currency={currency}
                    signed
                  />{" "}
                  <span className="text-sub">({percent(sheetHolding.unrealized_gain_pct)})</span>
                </React.Fragment>,
              ],
              ["Quantity", <span key="quantity" className="tabular-nums">{formatNumber(Number(sheetHolding.quantity), 8)}</span>],
              [
                "Price",
                sheetHolding.is_priced ? (
                  <React.Fragment key="price">
                    <Money value={sheetHolding.price ?? 0} {...priceFormat(sheetHolding, currency)} />
                    <QuoteBadge
                      source={sheetHolding.price_source}
                      session={sheetHolding.price_session}
                      quotedAt={sheetHolding.price_quoted_at}
                    />
                    <div className="text-sm text-sub tabular-nums">{priceDetail(sheetHolding, priceFormat(sheetHolding, currency))}</div>
                  </React.Fragment>
                ) : (
                  <span key="no-price" className="text-warning">{unpricedReason(sheetHolding)}</span>
                ),
              ],
              ["Cost basis", <Money key="cost-basis" value={sheetHolding.cost_basis} currency={currency} />],
              ["Weight", <span key="weight" className="tabular-nums">{weight(sheetHolding)}</span>],
            ]}
          />
        </ActionSheet>
      )}
    </div>
  );
};
