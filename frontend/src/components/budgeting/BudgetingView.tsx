import React, { useState, useEffect, useMemo, useCallback, useId, useRef } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Edit2,
  Save,
  X,
  Plus,
  Search,
  LayoutList,
  LayoutGrid,
  ExternalLink,
  Trash2,
  ArrowUpDown,
  RefreshCw,
  Pencil,
} from "lucide-react";
import { LazyChart } from "../common/LazyChart";
import { Money } from "../common/Money";
import { Stat, Stats } from "../common/Stat";
import { NumberField } from "../common/NumberField";
import { useChartTheme } from "../../hooks/useChartTheme";
import { formatMoney, formatMoneyCompact, formatDate, formatPercent, getDateLocale, escapeHtml, joinNaturally } from "../../utils/format";
import { CashFlowForecastView } from "./CashFlowForecastView";
import { BillsSection } from "../bills/BillsSection";
import { setRouteParams, useRoute } from "../../utils/route";
import type { BudgetItem, Budget, Category, Transaction } from "../../types";
import { api, errorMessage, reportError } from "../../services/api";
import { Dialog } from "../common/Dialog";
import { useCanEdit } from "../../hooks/useSession";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { BUDGET_STATUS_LABEL, budgetLineState, monthProgress, type BudgetLineStatus } from "./budgetLine";
import { ActionSheet, DetailList } from "../common/ActionSheet";
import { CategoryChip } from "../common/CategoryChip";
import { CategoryStylePicker } from "../common/CategoryStylePicker";
import { Picker } from "../common/Picker";
import { CategoryDialog } from "../categories/CategoryDialog";
import {
  DEFAULT_CATEGORY_COLOR,
  DEFAULT_CATEGORY_ICON,
  resolveCategoryColor,
  type CategoryColor,
  type CategoryIcon,
} from "../../constants/categoryStyle";
import {
  chipTab,
  hairline,
  iconButton,
  loneText,
  pageStack,
  section,
  sectionHeader,
  sectionTitle,
  primaryButton,
  secondaryButton,
  inputClass,
  fieldLabel,
  segmentTrack,

  segmentButton,
  wrapOnPhone,
} from "../common/ui";

interface BudgetingViewProps {
  categories: Category[];
  /** Reload categories after one is created or changed here. */
  onCategoriesModified?: () => void;
}

const BUDGET_VIEWS = [
  { id: undefined, label: "Monthly envelopes" },
  { id: "bills", label: "Bills" },
  { id: "forecast", label: "Cash flow forecast" },
] as const;

type FilterStatus = "ALL" | BudgetLineStatus;
type SortField = "NAME" | "PLANNED" | "ACTUAL" | "REMAINING" | "PERCENT";
type SortDirection = "ASC" | "DESC";

/** What a transaction puts in one category: its splits there, not the whole amount. */
const categoryShare = (t: Transaction, categoryId: string): number =>
  t.splits.reduce((cents, s) => (s.category_id === categoryId ? cents + Math.round(s.amount * 100) : cents), 0) / 100;

/** Status chip and meter tones. */
type Tone = "negative" | "warning" | "positive" | "neutral";
const STATUS_TONE: Record<BudgetLineStatus, Tone> = {
  OVER: "negative",
  WARNING: "warning",
  ON_TRACK: "positive",
  ON_TARGET: "positive",
  NO_TARGET: "neutral",
  UNSPENT: "neutral",
};
const chipClass: Record<Tone, string> = {
  negative: "bg-negative-subtle text-negative",
  warning: "bg-warning-subtle text-warning",
  positive: "bg-positive-subtle text-positive",
  neutral: "bg-surface-subtle text-sub",
};
const meterClass: Record<Tone, string> = {
  negative: "bg-negative",
  warning: "bg-warning",
  positive: "bg-positive",
  neutral: "bg-[var(--text-muted)]",
};
/** With no target there is no share to draw. */
const meterWidth = (item: { status: BudgetLineStatus; percentUsed: number }) =>
  item.status === "NO_TARGET" ? "0%" : `${Math.min(100, item.percentUsed)}%`;

const lineAmounts = (item: BudgetItem) => ({
  planned: item.planned_amount,
  actual: item.actual_amount,
  available: item.available_amount,
});

const StatusChip: React.FC<{ status: BudgetLineStatus; className?: string }> = ({ status, className }) => (
  <span className={`rounded-md px-1.5 py-0.5 text-sm ${chipClass[STATUS_TONE[status]]} ${className ?? ""}`}>
    {BUDGET_STATUS_LABEL[status]}
  </span>
);

const DRILLDOWN_PAGE_SIZE = 200; // the most the server returns at once

/** Reads a CSS custom property so ECharts can use theme tokens it has no slot for. */
const readCssVar = (name: string, fallback: string): string => {
  if (typeof window === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
};

export const BudgetingView: React.FC<BudgetingViewProps> = ({
  categories,
  onCategoriesModified,
}) => {
  const canEdit = useCanEdit();
  const chartTheme = useChartTheme();
  const isPhone = useIsPhone();
  const { section: routeSection } = useRoute().params;
  // No section, or one this page doesn't know, is the envelopes.
  const activeView = BUDGET_VIEWS.find((view) => view.id === routeSection)?.id;

  const [currentDate, setCurrentDate] = useState(new Date());
  const [budget, setBudget] = useState<Budget | null>(null);
  const [newCatIsRollover, setNewCatIsRollover] = useState(true);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // View & Filter States
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const [chartMode, setChartMode] = useState<"top8" | "all">("top8");
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<FilterStatus>("ALL");
  const [sortField, setSortField] = useState<SortField>("PERCENT");
  const [sortDirection, setSortDirection] = useState<SortDirection>("DESC");

  // Inline Editing
  const [editingTargetId, setEditingTargetId] = useState<string | null>(null);
  const [targetInput, setTargetInput] = useState<number | null>(null);
  const [savingTarget, setSavingTarget] = useState(false);
  const [targetError, setTargetError] = useState<string | null>(null);

  // Phone: the budget line whose details and actions are open in a sheet
  const [sheetCategoryId, setSheetCategoryId] = useState<string | null>(null);
  const closeSheet = useCallback(() => {
    setSheetCategoryId(null);
    setEditingTargetId(null);
  }, []);

  // Add / Create Category Modal
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [addModalTab, setAddModalTab] = useState<"existing" | "new">("existing");
  const [selectedExistingCatId, setSelectedExistingCatId] = useState<string>("");
  const [existingCatTarget, setExistingCatTarget] = useState<number | null>(100);

  // New Category Form
  const [newCatName, setNewCatName] = useState("");
  const [newCatColor, setNewCatColor] = useState<CategoryColor>(DEFAULT_CATEGORY_COLOR);
  const [newCatIcon, setNewCatIcon] = useState<CategoryIcon>(DEFAULT_CATEGORY_ICON);
  const [newCatTarget, setNewCatTarget] = useState<number | null>(100);
  const [isSubmittingCat, setIsSubmittingCat] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Edit Category Dialog
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);

  // Transaction Drilldown Modal
  const [drilldownCategory, setDrilldownCategory] = useState<Category | null>(null);
  const [drilldownTransactions, setDrilldownTransactions] = useState<Transaction[]>([]);
  const [isLoadingTransactions, setIsLoadingTransactions] = useState(false);
  const [drilldownError, setDrilldownError] = useState<string | null>(null);

  // Remove-a-target confirmation
  const [pendingRemove, setPendingRemove] = useState<{ categoryId: string; name: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const ids = {
    search: useId(),
    statusGroup: useId(),
    chartGroup: useId(),
    addTabs: useId(),
    addForm: useId(),
    existingTarget: useId(),
    newName: useId(),
    newRollover: useId(),
    newTarget: useId(),
    sheetTarget: useId(),
  };

  useEffect(() => {
    const previous = document.title;
    document.title = "Budget · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const year = currentDate.getFullYear();
  const month = currentDate.getMonth() + 1;
  const monthName = currentDate.toLocaleString(getDateLocale(), { month: "long", year: "numeric" });
  const clearFilters = () => {
    setSearchQuery("");
    setStatusFilter("ALL");
  };

  const { phase, day: currentDay, daysInMonth, share: elapsed } = monthProgress(year, month, new Date());
  const monthElapsedPercent = Math.round(elapsed * 100);

  // Only the newest request may fill the page, and only for the month shown: a
  // save that finishes after moving on must not bring its month back.
  const latestRequest = useRef(0);
  const shownMonth = useRef("");
  shownMonth.current = `${year}-${month}`;
  const loadBudget = useCallback(async () => {
    if (shownMonth.current !== `${year}-${month}`) return;
    const requestId = ++latestRequest.current;
    setIsLoading(true);
    try {
      const data = await api.getBudget(year, month);
      if (requestId !== latestRequest.current) return;
      setBudget(data);
      setLoadError(null);
    } catch (err) {
      if (requestId !== latestRequest.current) return;
      // Never leave another month's figures on screen under this month's name.
      setBudget(null);
      setLoadError(errorMessage(err));
    } finally {
      if (requestId === latestRequest.current) setIsLoading(false);
    }
  }, [year, month]);

  // A different month: drop the old one's figures and any target being edited.
  useEffect(() => {
    setBudget(null);
    setEditingTargetId(null);
    loadBudget();
  }, [loadBudget]);

  const handlePrevMonth = () => {
    setCurrentDate(new Date(year, month - 2, 1));
  };

  const handleNextMonth = () => {
    setCurrentDate(new Date(year, month, 1));
  };

  const handleToggleCategoryRollover = async (cat: Category) => {
    try {
      await api.updateCategory(cat.id, {
        is_rollover: !cat.is_rollover,
      });
      if (onCategoriesModified) onCategoriesModified();
      await loadBudget();
    } catch (err) {
      reportError(err, "Couldn't change the rollover setting.");
    }
  };

  // Inline Planned Amount Update
  const handleSavePlannedAmount = async (categoryId: string, plannedAmount: number | null) => {
    if (savingTarget) return;
    setSavingTarget(true);
    setTargetError(null);
    try {
      await api.upsertBudgetItem(year, month, {
        category_id: categoryId,
        planned_amount: plannedAmount ?? 0,
      });
      setEditingTargetId(null);
      await loadBudget();
    } catch (err) {
      setTargetError(`Couldn't save the target. ${errorMessage(err)}`);
    } finally {
      setSavingTarget(false);
    }
  };

  const startEditingTarget = (categoryId: string, planned: number) => {
    setTargetError(null);
    setEditingTargetId(categoryId);
    setTargetInput(planned);
  };

  const stopEditingTarget = () => {
    setTargetError(null);
    setEditingTargetId(null);
  };

  // Add existing category to budget
  const handleAddExistingCategory = async () => {
    if (!selectedExistingCatId || isSubmittingCat) return;
    setIsSubmittingCat(true);
    setAddError(null);
    try {
      await api.upsertBudgetItem(year, month, {
        category_id: selectedExistingCatId,
        planned_amount: existingCatTarget ?? 0,
      });
      setIsAddModalOpen(false);
      await loadBudget();
      if (onCategoriesModified) onCategoriesModified();
    } catch (err) {
      setAddError(`Couldn't add the category to the budget. ${errorMessage(err)}`);
    } finally {
      setIsSubmittingCat(false);
    }
  };

  // Create brand new category and budget it
  const handleCreateNewCategory = async () => {
    if (!newCatName.trim() || isSubmittingCat) return;
    setIsSubmittingCat(true);
    setAddError(null);
    try {
      const created = await api.createCategory({
        name: newCatName.trim(),
        type: "EXPENSE",
        color: newCatColor,
        icon: newCatIcon,
        is_budgeted: true,
        is_rollover: newCatIsRollover,
      });

      await api.upsertBudgetItem(year, month, {
        category_id: created.id,
        planned_amount: newCatTarget ?? 0,
      });

      setIsAddModalOpen(false);
      setNewCatName("");
      setNewCatColor(DEFAULT_CATEGORY_COLOR);
      setNewCatIcon(DEFAULT_CATEGORY_ICON);
      await loadBudget();
      if (onCategoriesModified) onCategoriesModified();
    } catch (err) {
      setAddError(`Couldn't create the category. ${errorMessage(err)}`);
    } finally {
      setIsSubmittingCat(false);
    }
  };

  // A category's name, colour, icon or rollover changed: reload both lists.
  const handleCategorySaved = async () => {
    setEditingCategory(null);
    if (onCategoriesModified) onCategoriesModified();
    await loadBudget();
  };

  // Delete category from budget
  const askRemoveCategory = (categoryId: string, name: string) => {
    setRemoveError(null);
    setPendingRemove({ categoryId, name });
  };

  const handleRemoveCategoryFromBudget = async () => {
    if (!pendingRemove || removing) return;
    const { categoryId } = pendingRemove;
    setRemoving(true);
    setRemoveError(null);
    try {
      if (budget?.id) {
        await api.deleteBudgetItem(budget.id, categoryId);
      } else {
        await api.upsertBudgetItem(year, month, {
          category_id: categoryId,
          planned_amount: 0,
        });
      }
      setPendingRemove(null);
      await loadBudget();
    } catch (err) {
      setRemoveError(`Couldn't remove the budget. ${errorMessage(err)}`);
    } finally {
      setRemoving(false);
    }
  };

  // Drilldown to transactions
  const latestDrilldown = useRef(0);
  const closeDrilldown = () => {
    latestDrilldown.current++;
    setDrilldownCategory(null);
  };
  const handleOpenDrilldown = async (cat: Category) => {
    const requestId = ++latestDrilldown.current;
    setDrilldownCategory(cat);
    setDrilldownError(null);
    setDrilldownTransactions([]);
    setIsLoadingTransactions(true);
    try {
      const startDate = `${year}-${String(month).padStart(2, "0")}-01`;
      const endDate = `${year}-${String(month).padStart(2, "0")}-${String(daysInMonth).padStart(2, "0")}T23:59:59`;
      const found: Transaction[] = [];
      for (let page = 1; ; page++) {
        const res = await api.getTransactions({
          category_id: cat.id,
          start_date: startDate,
          end_date: endDate,
          page,
          page_size: DRILLDOWN_PAGE_SIZE,
        });
        if (requestId !== latestDrilldown.current) return;
        found.push(...res.items);
        if (res.items.length === 0 || found.length >= res.total) break;
      }
      // As in the category's total: a linked transfer between own accounts isn't spending.
      setDrilldownTransactions(found.filter((t) => !t.transfer_transaction_id));
    } catch (err) {
      if (requestId === latestDrilldown.current) setDrilldownError(errorMessage(err));
    } finally {
      if (requestId === latestDrilldown.current) setIsLoadingTransactions(false);
    }
  };

  // KPI Computations
  const unconverted = budget?.unconverted_currencies ?? [];
  const totalPlannedExpenses = budget?.total_expense_target || 0;
  const totalActualExpenses = budget?.total_actual_expense || 0;
  const remainingBudget = totalPlannedExpenses - totalActualExpenses;
  const overallPercentSpent =
    totalPlannedExpenses > 0
      ? Math.round((totalActualExpenses / totalPlannedExpenses) * 100)
      : 0;

  const daysRemaining = Math.max(1, daysInMonth - currentDay);
  const dailySafeSpend = Math.max(0, remainingBudget / daysRemaining);

  // Filtered & Sorted Budget Items
  const filteredAndSortedItems = useMemo(() => {
    if (!budget?.items) return [];

    let list = budget.items.map((item) => {
      const cat = categories.find((c) => c.id === item.category_id);
      const { status, isOver, percentUsed, usedLabel } = budgetLineState(lineAmounts(item), elapsed);

      return {
        ...item,
        category: cat,
        percentUsed,
        usedLabel,
        isOver,
        status,
      };
    });

    // Search query filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      list = list.filter(
        (it) =>
          it.category?.name.toLowerCase().includes(q) ||
          it.category?.slug.toLowerCase().includes(q)
      );
    }

    // Status filter
    if (statusFilter !== "ALL") {
      list = list.filter((it) => it.status === statusFilter);
    }

    // Sort
    list.sort((a, b) => {
      let comparison = 0;
      if (sortField === "NAME") {
        comparison = (a.category?.name || "").localeCompare(b.category?.name || "");
      } else if (sortField === "PLANNED") {
        comparison = a.planned_amount - b.planned_amount;
      } else if (sortField === "ACTUAL") {
        comparison = a.actual_amount - b.actual_amount;
      } else if (sortField === "REMAINING") {
        comparison = a.remaining_amount - b.remaining_amount;
      } else if (sortField === "PERCENT") {
        comparison = a.percentUsed - b.percentUsed;
      }
      return sortDirection === "ASC" ? comparison : -comparison;
    });

    return list;
  }, [budget?.items, categories, searchQuery, statusFilter, sortField, sortDirection, elapsed]);

  // The chart theme has no warning slot; read the CSS token once the theme attribute has applied.
  const [warningColor, setWarningColor] = useState(() => readCssVar("--fin-warning", "#e5a83b"));
  useEffect(() => {
    const id = requestAnimationFrame(() => setWarningColor(readCssVar("--fin-warning", "#e5a83b")));
    return () => cancelAnimationFrame(id);
  }, [chartTheme]);

  const tooltipBase = useMemo(() => ({
    backgroundColor: chartTheme.tooltipBg,
    borderColor: chartTheme.tooltipBorder,
    borderWidth: 1,
    padding: [8, 12],
    extraCssText: "border-radius: 8px; box-shadow: none;",
    textStyle: { color: chartTheme.tooltipText, fontSize: chartTheme.labelFontSize, fontFamily: chartTheme.fontFamily },
  }), [chartTheme]);

  // Overall donut gauge chart options
  const overallGaugeOptions = useMemo(() => {
    const isOver = totalActualExpenses > totalPlannedExpenses && totalPlannedExpenses > 0;
    const spentColor = isOver
      ? chartTheme.negativeColor
      : overallPercentSpent > 80
      ? warningColor
      : chartTheme.positiveColor;
    const remainingVal = Math.max(0, totalPlannedExpenses - totalActualExpenses);

    return {
      backgroundColor: "transparent",
      tooltip: {
        ...tooltipBase,
        trigger: "item",
        formatter: (p: any) =>
          `${escapeHtml(p.name)}<div style="margin-top:4px;font-family:${chartTheme.figureFontFamily}">${formatMoney(Number(p.value))} · ${p.percent}%</div>`,
      },
      series: [
        {
          name: "Budget used",
          type: "pie",
          radius: ["68%", "82%"],
          avoidLabelOverlap: false,
          itemStyle: {
            borderRadius: 2,
            borderColor: chartTheme.tooltipBg,
            borderWidth: 2,
          },
          label: { show: false },
          emphasis: { label: { show: false } },
          data: [
            {
              value: Number(totalActualExpenses.toFixed(2)),
              name: "Spent",
              itemStyle: { color: spentColor },
            },
            {
              value: Number(remainingVal.toFixed(2)),
              name: "Remaining",
              itemStyle: { color: chartTheme.gridLineColor },
            },
          ],
        },
      ],
    };
  }, [totalActualExpenses, totalPlannedExpenses, overallPercentSpent, chartTheme, tooltipBase, warningColor]);

  // Categories with a target or spending, biggest spenders first.
  const chartRows = useMemo(() => {
    const rawItems = (budget?.items || [])
      .map((it) => {
        const cat = categories.find((c) => c.id === it.category_id);
        return {
          name: cat?.name || "Other",
          color: cat?.color,
          planned: it.planned_amount,
          available: it.available_amount,
          actual: it.actual_amount,
          percent: it.planned_amount > 0 ? (it.actual_amount / it.planned_amount) * 100 : 0,
        };
      })
      .filter((it) => it.planned > 0 || it.actual > 0);

    rawItems.sort((a, b) => b.actual - a.actual);
    return rawItems;
  }, [budget?.items, categories]);

  const gaugeLabel =
    totalPlannedExpenses > 0
      ? `Budget spent in ${monthName}: ${formatMoney(totalActualExpenses, { cents: false })} of ${formatMoney(
          totalPlannedExpenses,
          { cents: false }
        )}, ${formatPercent(overallPercentSpent)} used`
      : `No budget target set for ${monthName}; ${formatMoney(totalActualExpenses, { cents: false })} spent`;

  const barChartLabel = (() => {
    if (chartRows.length === 0) return `No budget targets or spending for ${monthName}`;
    const top = chartRows
      .slice(0, 5)
      .map((r) => `${r.name} ${formatMoney(r.actual, { cents: false })} of ${formatMoney(r.planned, { cents: false })}`)
      .join(", ");
    const more = chartRows.length > 5 ? `, and ${chartRows.length - 5} more` : "";
    return `Spending against target by category for ${monthName}: ${top}${more}`;
  })();

  // Category target vs actual comparison bar chart options
  const categoryBarChartOptions = useMemo(() => {
    const displayItems = chartMode === "top8" ? chartRows.slice(0, 8) : chartRows;

    const names = displayItems.map((i) => i.name).reverse();
    const plannedData = displayItems.map((i) => i.planned).reverse();
    const actualData = displayItems.map((i) => i.actual).reverse();

    return {
      backgroundColor: "transparent",
      tooltip: {
        ...tooltipBase,
        trigger: "axis",
        axisPointer: { type: "shadow", shadowStyle: { color: chartTheme.gridLineColor } },
        formatter: (params: any[]) => {
          let str = `<div style="color:${chartTheme.subtleTextColor}">${escapeHtml(params[0].name)}</div>`;
          params.forEach((p: any) => {
            str += `<div style="margin-top:4px">${p.marker} ${escapeHtml(p.seriesName)} <span style="font-family:${chartTheme.figureFontFamily}">${formatMoney(
              Number(p.value)
            )}</span></div>`;
          });
          return str;
        },
      },
      legend: {
        // "Spent" is coloured per bar, so give its swatch the usual colour.
        data: ["Target", { name: "Spent", itemStyle: { color: chartTheme.accentColor } }],
        textStyle: { color: chartTheme.subtleTextColor, fontSize: chartTheme.axisFontSize },
        itemWidth: 10,
        itemHeight: 10,
        top: 0,
        right: 0,
      },
      // Category names may take up to 40% of the width (ECharts caps them at 25%).
      grid: { left: 8, right: 16, bottom: 8, top: 32, containLabel: true, outerBoundsClampWidth: "40%" },
      xAxis: {
        type: "value",
        axisLabel: {
          color: chartTheme.subtleTextColor,
          fontSize: chartTheme.axisFontSize,
          fontFamily: chartTheme.figureFontFamily,
          formatter: (v: number) => formatMoneyCompact(v),
        },
        splitLine: { lineStyle: { color: chartTheme.gridLineColor } },
      },
      yAxis: {
        type: "category",
        data: names,
        axisTick: { show: false },
        axisLabel: {
          color: chartTheme.textColor,
          fontSize: chartTheme.labelFontSize,
          fontFamily: chartTheme.fontFamily,
          // A fixed width; long names wrap onto the next line.
          width: isPhone ? 120 : 260,
          overflow: "break",
        },
        axisLine: { lineStyle: { color: chartTheme.axisLineColor } },
      },
      series: [
        {
          name: "Target",
          type: "bar",
          data: plannedData,
          itemStyle: {
            color: chartTheme.neutralColor,
            opacity: 0.35,
            borderRadius: [0, 2, 2, 0],
          },
          barMaxWidth: 12,
        },
        {
          name: "Spent",
          type: "bar",
          data: actualData,
          itemStyle: {
            color: (params: any) => {
              const idx = displayItems.length - 1 - params.dataIndex;
              const it = displayItems[idx];
              if (it && budgetLineState(it, elapsed).isOver) {
                return chartTheme.negativeColor;
              }
              return it ? resolveCategoryColor(it.color) : chartTheme.accentColor;
            },
            borderRadius: [0, 2, 2, 0],
          },
          barMaxWidth: 12,
        },
      ],
    };
  }, [chartRows, chartMode, chartTheme, tooltipBase, isPhone, elapsed]);

  // Unbudgeted expense categories available to add
  const unbudgetedCategories = useMemo(() => {
    const existingCatIds = new Set((budget?.items || []).map((it) => it.category_id));
    return categories.filter(
      (c) => c.type === "EXPENSE" && (!existingCatIds.has(c.id) || !c.is_budgeted)
    );
  }, [categories, budget?.items]);

  const statusCounts = useMemo(() => {
    const counts: Record<BudgetLineStatus, number> = {
      OVER: 0,
      WARNING: 0,
      ON_TRACK: 0,
      ON_TARGET: 0,
      NO_TARGET: 0,
      UNSPENT: 0,
    };
    for (const it of budget?.items || []) {
      counts[budgetLineState(lineAmounts(it), elapsed).status]++;
    }
    return counts;
  }, [budget?.items, elapsed]);

  // Named only when it is the shown month that is borrowing its targets.
  const carriedFrom =
    budget?.carried_from_year && budget.carried_from_month
      ? new Date(budget.carried_from_year, budget.carried_from_month - 1, 1).toLocaleString(getDateLocale(), {
          month: "long",
          year: "numeric",
        })
      : null;

  const hasItems = (budget?.items.length ?? 0) > 0;

  const sheetItem = sheetCategoryId
    ? filteredAndSortedItems.find((it) => it.category_id === sheetCategoryId) ?? null
    : null;

  const sortHeader = (
    field: SortField,
    label: string,
    defaultDirection: SortDirection,
    align: "left" | "right" = "left",
    extra = ""
  ) => (
    <th
      aria-sort={sortField === field ? (sortDirection === "ASC" ? "ascending" : "descending") : "none"}
      className={`h-10 px-2 sm:px-3 font-normal ${align === "right" ? "text-right" : ""} ${extra}`}
    >
      <button
        type="button"
        onClick={() => {
          if (sortField === field) setSortDirection((d) => (d === "ASC" ? "DESC" : "ASC"));
          else {
            setSortField(field);
            setSortDirection(defaultDirection);
          }
        }}
        className={`inline-flex items-center gap-1 cursor-pointer hover:text-main ${
          align === "right" ? "justify-end" : ""
        }`}
      >
        <span>{label}</span>
        <ArrowUpDown className="w-4 h-4 text-sub" strokeWidth={1.5} aria-hidden="true" />
        <span className="sr-only">, sort by {label.toLowerCase()}</span>
      </button>
    </th>
  );

  const filterButton = (
    status: FilterStatus,
    label: string,
    count: number,
    dot?: string
  ) => (
    <button
      type="button"
      onClick={() => setStatusFilter(status)}
      aria-pressed={statusFilter === status}
      className={chipTab(statusFilter === status)}
    >
      {dot && <span className={`w-1.5 h-1.5 rounded-full ${dot}`} aria-hidden="true" />}
      <span>{label}</span>
      <span className="tabular-nums text-sub font-normal">{count}</span>
    </button>
  );

  const openAddDialog = () => {
    setAddError(null);
    if (unbudgetedCategories.length > 0) setSelectedExistingCatId(unbudgetedCategories[0].id);
    setIsAddModalOpen(true);
  };

  const overallTone =
    overallPercentSpent > 100 ? "negative" : overallPercentSpent > monthElapsedPercent ? "warning" : "positive";

  return (
    <div className={`max-w-7xl mx-auto pb-12 ${pageStack}`}>
      {/* View switcher, kept in the address so refresh, Back and links work */}
      <div role="group" aria-label="Budget view" className={segmentTrack}>
        {BUDGET_VIEWS.map((view) => (
          <button
            key={view.id ?? "envelopes"}
            type="button"
            onClick={() => setRouteParams({ section: view.id }, { replace: false })}
            aria-pressed={activeView === view.id}
            className={`${segmentButton(activeView === view.id)} h-auto md:h-auto min-h-11 md:min-h-10 py-1 break-words`}
          >
            {view.label}
          </button>
        ))}
      </div>

      {activeView === "bills" ? (
        <BillsSection categories={categories} />
      ) : activeView === "forecast" ? (
        <CashFlowForecastView />
      ) : (
        <>
      {/* Header and month navigator */}
      <header className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl md:text-3xl font-semibold text-main">Budget</h1>
          <p className="text-sm text-sub mt-1">
            Spending ceilings, burn pace and live category actuals
          </p>
          {carriedFrom && (
            <p className="text-sm text-sub mt-1 break-words">
              Carried from {carriedFrom}.{canEdit && " Changing a target saves this month."}
            </p>
          )}
        </div>

        <div className="flex items-center flex-wrap gap-2">
          {canEdit && (
          <button
            type="button"
            onClick={openAddDialog}
            className={primaryButton}
          >
            <Plus className="w-4 h-4" strokeWidth={1.5} />
            <span>Add category</span>
          </button>
          )}

          {/* Month switcher */}
          <div className="flex items-center gap-1">
            <button type="button" onClick={handlePrevMonth} className={iconButton} aria-label="Previous month" title="Previous month">
              <ChevronLeft className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
            <span className="text-base font-semibold text-main px-2 min-w-[148px] text-center" aria-live="polite">{monthName}</span>
            <button type="button" onClick={handleNextMonth} className={iconButton} aria-label="Next month" title="Next month">
              <ChevronRight className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
        </div>
      </header>

      {/* Burn rate overview and category chart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16">
        {/* Burn rate and radial gauge */}
        <section className={`${section} lg:col-span-4 flex flex-col justify-between`}>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className={sectionTitle}>Overall budget health</h2>
              <span className={`rounded-md px-2 py-0.5 text-sm ${chipClass[overallTone]}`}>
                {overallPercentSpent > 100
                  ? "Over budget"
                  : overallPercentSpent > monthElapsedPercent
                  ? "Over pace"
                  : "On track"}
              </span>
            </div>

            {/* Gauge and central figure */}
            <div className="relative h-44 my-2 flex items-center justify-center">
              <LazyChart option={overallGaugeOptions} ariaLabel={gaugeLabel} className="h-full" />
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="font-display text-3xl font-medium tabular-nums text-main">
                  {formatPercent(overallPercentSpent)}
                </span>
                <span className="text-sm text-sub">used</span>
              </div>
            </div>
          </div>

          <div className={`space-y-2 pt-4 ${hairline} text-sm`}>
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <span className="text-sub">Month timeline</span>
              <span className="text-main tabular-nums">
                {phase === "future" ? "Not started" : `Day ${currentDay} of ${daysInMonth}`} ·{" "}
                {formatPercent(monthElapsedPercent)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <span className="text-sub">Daily allowance</span>
              <Money value={dailySafeSpend} suffix="per-day" className="text-main" />
            </div>
          </div>
        </section>

        {/* Category breakdown bar chart */}
        <section className={`${section} lg:col-span-8 flex flex-col`}>
          <div className={`flex flex-wrap items-end justify-between gap-x-4 gap-y-2 ${sectionHeader}`}>
            <h2 className={sectionTitle}>Spending vs target</h2>
            <div role="group" aria-label="Categories shown in the chart" className={segmentTrack}>
              <button
                type="button"
                onClick={() => setChartMode("top8")}
                aria-pressed={chartMode === "top8"}
                className={segmentButton(chartMode === "top8")}
              >
                Top spenders
              </button>
              <button
                type="button"
                onClick={() => setChartMode("all")}
                aria-pressed={chartMode === "all"}
                className={segmentButton(chartMode === "all")}
              >
                All
              </button>
            </div>
          </div>

          <div className="flex-1 min-h-[220px]">
            {budget?.items && budget.items.length > 0 ? (
              <LazyChart option={categoryBarChartOptions} ariaLabel={barChartLabel} className="h-full" />
            ) : (
              <div
                role={isLoading ? "status" : undefined}
                className={`flex items-center justify-center h-full px-4 text-center break-words ${loneText}`}
              >
                {isLoading
                  ? "Loading chart…"
                  : loadError
                  ? "The chart needs the budget to load first."
                  : `No budget targets or spending in ${monthName}`}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Key figures, set straight on the page */}
      <Stats className="text-main">
        <Stat label="Planned" value={totalPlannedExpenses} caption="Sum of all category targets" />
        <Stat
          label="Spent so far"
          value={totalActualExpenses}
          caption={totalPlannedExpenses > 0 ? `${formatPercent(overallPercentSpent)} of planned` : "No target set"}
        />
        <Stat
          label="Remaining"
          value={remainingBudget}
          caption={remainingBudget >= 0 ? "Within budget" : "Over the planned total"}
        />
      </Stats>
      {unconverted.length > 0 && (
        <p role="status" className="text-sm text-sub break-words">
          Not included: amounts in {joinNaturally(unconverted)} (no exchange rate yet).
        </p>
      )}

      {/* Main budget ledger section */}
      <section className={section} aria-busy={isLoading} aria-labelledby={ids.statusGroup + "-title"}>
        <h2 id={ids.statusGroup + "-title"} className="sr-only">
          Budget by category, {monthName}
        </h2>
        {/* Controls toolbar: filters, search, view mode */}
        {hasItems && (
        <div className="pb-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
          {/* Status filters */}
          <div role="group" aria-label="Filter by status" className="flex items-center flex-wrap gap-1">
            {filterButton("ALL", "All", budget?.items.length ?? 0)}
            {statusCounts.OVER > 0 && filterButton("OVER", "Over", statusCounts.OVER, "bg-negative")}
            {statusCounts.WARNING > 0 &&
              filterButton("WARNING", "Near limit", statusCounts.WARNING, "bg-warning")}
            {filterButton("ON_TRACK", "On track", statusCounts.ON_TRACK, "bg-positive")}
            {statusCounts.ON_TARGET > 0 &&
              filterButton("ON_TARGET", "On target", statusCounts.ON_TARGET, "bg-positive")}
            {statusCounts.NO_TARGET > 0 &&
              filterButton("NO_TARGET", "No target", statusCounts.NO_TARGET, "bg-[var(--text-muted)]")}
            {filterButton("UNSPENT", "Unspent", statusCounts.UNSPENT, "bg-[var(--text-muted)]")}
          </div>

          {/* Search and layout switcher */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1 md:flex-none">
              <Search
                className="w-4 h-4 text-sub absolute left-3 top-1/2 -translate-y-1/2"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <input
                id={ids.search}
                type="text"
                aria-label="Filter categories"
                placeholder="Filter categories"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className={`${inputClass} pl-9 pr-10 md:w-56`}
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-0 top-1/2 -translate-y-1/2 size-11 md:size-8 inline-flex items-center justify-center text-sub hover:text-main cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-4 h-4" strokeWidth={1.5} />
                </button>
              )}
            </div>

            {!isPhone && (
            <div role="group" aria-label="Layout" className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setViewMode("table")}
                aria-label="Table"
                aria-pressed={viewMode === "table"}
                className={`${iconButton} ${viewMode === "table" ? "bg-accent-subtle text-accent-subtle" : ""}`}
                title="Table"
              >
                <LayoutList className="w-4 h-4" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("cards")}
                aria-label="Cards"
                aria-pressed={viewMode === "cards"}
                className={`${iconButton} ${viewMode === "cards" ? "bg-accent-subtle text-accent-subtle" : ""}`}
                title="Cards"
              >
                <LayoutGrid className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>
            )}
          </div>
        </div>
        )}

        {targetError && !sheetItem && (
          <p role="alert" className="mb-4 text-base md:text-sm text-negative break-words">
            {targetError}
          </p>
        )}

        {/* Content area */}
        {isLoading ? (
          <div role="status" className={`py-20 flex items-center justify-center ${loneText}`}>
            <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)] mr-3" aria-hidden="true"></div>
            Loading budget…
          </div>
        ) : loadError ? (
          <div role="alert" className="py-12 px-4 text-center">
            <div className="text-lg font-semibold text-main">Couldn't load the budget for {monthName}.</div>
            <p className={`mt-1 max-w-md mx-auto break-words ${loneText}`}>{loadError}</p>
            <button type="button" onClick={loadBudget} className={`${primaryButton} mt-4`}>
              Retry
            </button>
          </div>
        ) : !hasItems ? (
          <div className="py-16 text-center px-4">
            <div className="text-lg font-semibold text-main">No budget set up for {monthName}</div>
            <p className={`mt-1 max-w-md mx-auto break-words ${loneText}`}>
              Give each spending category a monthly target and this page will track how much of it you have used.
            </p>
            {canEdit && (
              <button type="button" onClick={openAddDialog} className={`${primaryButton} mt-4`}>
                <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                Add your first category
              </button>
            )}
          </div>
        ) : filteredAndSortedItems.length === 0 ? (
          <div className="py-16 text-center px-4">
            <div className="text-lg font-semibold text-main">No categories match these filters</div>
            <p className={`mt-1 max-w-md mx-auto break-words ${loneText}`}>
              {budget?.items.length} {budget?.items.length === 1 ? "category is" : "categories are"} hidden by the search or status filter.
            </p>
            <button type="button" onClick={clearFilters} className={`${secondaryButton} mt-4`}>
              Clear filters
            </button>
          </div>
        ) : isPhone ? (
          /* Phone: one read-only envelope per row; tap for details and actions */
          <ul className="money-stack border-y border-subtle divide-y divide-subtle" data-testid="budget-phone-list">
            {filteredAndSortedItems.map((item) => {
              const cat = item.category;
              if (!cat) return null;
              const tone = STATUS_TONE[item.status];
              return (
                <li key={item.category_id}>
                  <button
                    type="button"
                    onClick={() => setSheetCategoryId(item.category_id)}
                    className="w-full text-left py-4 flex flex-col gap-3 cursor-pointer active:bg-[var(--bg-surface-hover)] transition-colors"
                  >
                    <div className="flex items-start gap-3 w-full">
                      <div className="flex-1 min-w-0">
                        <CategoryChip category={cat} className="text-base" />
                        <span className="sr-only">, details and actions</span>
                      </div>
                      <StatusChip status={item.status} className="shrink-0" />
                    </div>
                    <dl className="grid grid-cols-3 gap-2 text-sm w-full text-right">
                      <div>
                        <dt className="text-sub">Target</dt>
                        <dd className="text-main">
                          <Money value={item.planned_amount} />
                        </dd>
                      </div>
                      <div>
                        <dt className="text-sub">Spent</dt>
                        <dd className="text-main">
                          <Money value={item.actual_amount} />
                          <div className="text-sub tabular-nums">{item.usedLabel}</div>
                        </dd>
                      </div>
                      <div>
                        <dt className="text-sub">Remaining</dt>
                        <dd className="text-main">
                          <Money value={item.remaining_amount} />
                        </dd>
                      </div>
                    </dl>
                    {((item.rollover_amount !== undefined && item.rollover_amount !== 0) ||
                      (item.available_amount !== undefined && item.available_amount !== item.planned_amount)) && (
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-sub">
                        {item.rollover_amount !== undefined && item.rollover_amount !== 0 && (
                          <span>
                            <Money value={item.rollover_amount} signed />{" "}
                            rolled over
                          </span>
                        )}
                        {item.available_amount !== undefined && item.available_amount !== item.planned_amount && (
                          <span>
                            Available <Money value={item.available_amount} className="text-main" />
                          </span>
                        )}
                      </div>
                    )}
                    <div className="w-full h-1.5 rounded-full bg-surface-subtle overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ${meterClass[tone]}`}
                        style={{ width: meterWidth(item) }}
                      ></div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : viewMode === "table" ? (
          /* Tabular ledger for tablet and desktop */
          <div className="@container border-b border-subtle">
            <table className="money-stack w-full table-fixed text-left text-sm border-collapse">
              <thead>
                <tr className="border-y border-subtle text-sm text-sub">
                  {sortHeader("NAME", "Category", "ASC")}
                  <th className="hidden @2xl:table-cell h-10 px-2 sm:px-3 w-28 font-normal">Status</th>
                  {sortHeader("PLANNED", "Target", "DESC", "right", "w-28")}
                  {sortHeader("ACTUAL", "Spent", "DESC", "right", "w-24")}
                  {sortHeader("REMAINING", "Remaining", "ASC", "right", "hidden @lg:table-cell w-28")}
                  {sortHeader("PERCENT", "Used", "DESC", "left", "hidden @4xl:table-cell w-28")}
                  {/* Two buttons to a line until there is room for all four. */}
                  <th className="h-10 px-2 w-24 pointer-coarse:w-28 @5xl:w-44 @5xl:pointer-coarse:w-48 font-normal">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {filteredAndSortedItems.map((item) => {
                  const cat = item.category;
                  if (!cat) return null;
                  const isEditing = editingTargetId === item.category_id;
                  const tone = STATUS_TONE[item.status];

                  return (
                    <tr key={item.category_id} className="bg-surface-hover transition-colors group">
                      {/* Category */}
                      <td className="py-3 px-2 sm:px-3 min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                          <CategoryChip category={cat} />
                          {cat.is_rollover && (
                            <span className="text-sm text-sub" title="Envelope rollover enabled">
                              Rollover
                            </span>
                          )}
                          {/* Stands in for the Status column when it is folded away. */}
                          <StatusChip status={item.status} className="@2xl:hidden" />
                        </div>
                      </td>

                      {/* Status chip */}
                      <td className="hidden @2xl:table-cell py-3 px-2 sm:px-3">
                        <StatusChip status={item.status} />
                      </td>

                      {/* Target (inline editable) */}
                      <td className="py-3 px-2 sm:px-3 text-right">
                        {isEditing ? (
                          <div className="flex flex-wrap items-center justify-end gap-1">
                            {/* The sign stays on the line with its field. */}
                            <span className="inline-flex items-center gap-1">
                              <span className="text-sub tabular-nums" aria-hidden="true">$</span>
                              <NumberField
                                step="0.01"
                                value={targetInput}
                                onValueChange={setTargetInput}
                                aria-label={`Monthly target for ${cat.name}`}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") handleSavePlannedAmount(item.category_id, targetInput);
                                  if (e.key === "Escape") stopEditingTarget();
                                }}
                                autoFocus
                                className="w-20 h-8 px-2 rounded-lg border border-[var(--accent-primary)] bg-input text-sm text-main tabular-nums text-right focus:outline-none"
                              />
                            </span>
                            <button
                              type="button"
                              onClick={() => handleSavePlannedAmount(item.category_id, targetInput)}
                              disabled={savingTarget}
                              className="h-8 w-8 flex items-center justify-center rounded-lg bg-accent-main hover:bg-accent-main text-accent-contrast transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                              aria-label={savingTarget ? "Saving…" : `Save the ${cat.name} target`}
                              title={savingTarget ? "Saving…" : "Save target"}
                            >
                              <Save className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={stopEditingTarget}
                              className={`${iconButton} shrink-0`}
                              aria-label={`Cancel editing the ${cat.name} target`}
                              title="Cancel"
                            >
                              <X className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <>
                            {canEdit ? (
                              <button
                                type="button"
                                onClick={() => startEditingTarget(item.category_id, item.planned_amount)}
                                className="cursor-pointer flex items-center justify-end gap-1 group/edit ml-auto"
                                aria-label={`Edit the ${cat.name} target, now ${formatMoney(item.planned_amount)}`}
                                title="Click to edit target"
                              >
                                <Edit2
                                  className="w-4 h-4 text-sub opacity-0 group-hover/edit:opacity-100 group-focus-visible/edit:opacity-100 pointer-coarse:opacity-100 transition-opacity shrink-0"
                                  strokeWidth={1.5}
                                  aria-hidden="true"
                                />
                                <Money value={item.planned_amount} className="text-main" />
                              </button>
                            ) : (
                              <Money value={item.planned_amount} className="text-main" />
                            )}
                            {item.rollover_amount !== undefined && item.rollover_amount !== 0 && (
                              <div className="text-sm text-sub mt-0.5">
                                <Money value={item.rollover_amount} signed /> rollover
                              </div>
                            )}
                            {item.available_amount !== undefined && item.available_amount !== item.planned_amount && (
                              <div className="text-sm text-sub mt-0.5">
                                Available <Money value={item.available_amount} />
                              </div>
                            )}
                          </>
                        )}
                      </td>

                      {/* Spent */}
                      <td className="py-3 px-2 sm:px-3 text-right">
                        <Money value={item.actual_amount} className="text-main" />
                        <div className="text-sm text-sub tabular-nums">{item.usedLabel}</div>
                      </td>

                      {/* Remaining */}
                      <td className="hidden @lg:table-cell py-3 px-2 sm:px-3 text-right text-main">
                        <Money value={item.remaining_amount} />
                      </td>

                      {/* Progress meter */}
                      <td className="hidden @4xl:table-cell py-3 px-2 sm:px-3">
                        <span className="sr-only">
                          {item.status === "NO_TARGET" ? "No target" : `${item.percentUsed}% of ${item.rollover_amount ? "available" : "target"} used`}
                        </span>
                        <div className="w-full h-1.5 rounded-full bg-surface-subtle overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-[width] duration-300 ${meterClass[tone]}`}
                            style={{ width: meterWidth(item) }}
                          ></div>
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-2">
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => handleToggleCategoryRollover(cat)}
                              aria-pressed={cat.is_rollover}
                              aria-label={`Roll over unspent ${cat.name} budget`}
                              className={`${iconButton} ${cat.is_rollover ? "bg-accent-subtle text-accent-subtle" : ""}`}
                              title={cat.is_rollover ? "Rollover on (click to turn off)" : "Rollover off (click to turn on)"}
                            >
                              <RefreshCw className="w-4 h-4" strokeWidth={1.5} />
                            </button>
                          )}
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => setEditingCategory(cat)}
                              className={iconButton}
                              title="Edit category…"
                              aria-label={`Edit the ${cat.name} category`}
                            >
                              <Pencil className="w-4 h-4" strokeWidth={1.5} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleOpenDrilldown(cat)}
                            className={iconButton}
                            title="View category transactions"
                            aria-label={`View ${cat.name} transactions`}
                          >
                            <ExternalLink className="w-4 h-4" strokeWidth={1.5} />
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => askRemoveCategory(item.category_id, cat.name)}
                              className={`${iconButton} hover:text-negative`}
                              title="Remove category target from budget"
                              aria-label={`Remove the ${cat.name} budget`}
                            >
                              <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          /* Card / envelope view (tablet and desktop, by choice) */
          <div className="pt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-8 gap-y-10">
            {filteredAndSortedItems.map((item) => {
              const cat = item.category;
              if (!cat) return null;
              const isEditing = editingTargetId === item.category_id;
              const tone = STATUS_TONE[item.status];
              const spent = `${formatPercent(item.percentUsed)} spent`;
              const cardLabel = {
                OVER: "Over budget",
                WARNING: `Near limit · ${spent}`,
                ON_TRACK: spent,
                ON_TARGET: BUDGET_STATUS_LABEL.ON_TARGET,
                NO_TARGET: BUDGET_STATUS_LABEL.NO_TARGET,
                UNSPENT: spent,
              }[item.status];

              return (
                <div
                  key={item.category_id}
                  className={`min-w-0 pt-4 ${hairline} space-y-3 flex flex-col justify-between`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      <div className="min-w-0 flex flex-col items-start gap-1">
                        <CategoryChip category={cat} className="text-base" />
                        <span
                          className={`mt-1 inline-block rounded-md px-1.5 py-0.5 text-sm ${chipClass[tone]}`}
                        >
                          {cardLabel}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => setEditingCategory(cat)}
                          className={iconButton}
                          title="Edit category…"
                          aria-label={`Edit the ${cat.name} category`}
                        >
                          <Pencil className="w-4 h-4" strokeWidth={1.5} />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenDrilldown(cat)}
                        className={iconButton}
                        title="View transactions"
                        aria-label={`View ${cat.name} transactions`}
                      >
                        <ExternalLink className="w-4 h-4" strokeWidth={1.5} />
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => askRemoveCategory(item.category_id, cat.name)}
                          className={`${iconButton} hover:text-negative`}
                          title="Remove category"
                          aria-label={`Remove the ${cat.name} budget`}
                        >
                          <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Figures */}
                  <div className="money-stack space-y-2 text-sm text-main">
                    <div className="flex items-center justify-between">
                      <span className="text-sub">Spent</span>
                      <Money value={item.actual_amount} className="text-main" />
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-sub">Target</span>
                      {isEditing ? (
                        <div className="flex items-center gap-1">
                          <span className="text-sub tabular-nums" aria-hidden="true">$</span>
                          <NumberField
                            step="0.01"
                            value={targetInput}
                            onValueChange={setTargetInput}
                            aria-label={`Monthly target for ${cat.name}`}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleSavePlannedAmount(item.category_id, targetInput);
                              if (e.key === "Escape") stopEditingTarget();
                            }}
                            className="w-24 h-9 pointer-coarse:h-10 px-2 rounded-lg border border-[var(--accent-primary)] bg-input text-sm text-main tabular-nums text-right focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleSavePlannedAmount(item.category_id, targetInput)}
                            disabled={savingTarget}
                            className="size-9 pointer-coarse:size-10 flex items-center justify-center rounded-lg bg-accent-main hover:bg-accent-main text-accent-contrast transition-colors cursor-pointer disabled:opacity-50"
                            aria-label={savingTarget ? "Saving…" : `Save the ${cat.name} target`}
                            title={savingTarget ? "Saving…" : "Save target"}
                          >
                            <Save className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                          </button>
                        </div>
                      ) : canEdit ? (
                        <button
                          type="button"
                          onClick={() => startEditingTarget(item.category_id, item.planned_amount)}
                          aria-label={`Edit the ${cat.name} target, now ${formatMoney(item.planned_amount)}`}
                          className="text-main hover:text-accent-subtle flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          <Edit2 className="w-4 h-4 text-sub" strokeWidth={1.5} />
                          <Money value={item.planned_amount} />
                        </button>
                      ) : (
                        <Money value={item.planned_amount} />
                      )}
                    </div>

                    {item.rollover_amount !== undefined && item.rollover_amount !== 0 && (
                      <div className="flex items-center justify-between">
                        <span className="text-sub">Rollover balance</span>
                        <Money value={item.rollover_amount} signed />
                      </div>
                    )}
                    {item.available_amount !== undefined && item.available_amount !== item.planned_amount && (
                      <div className="flex items-center justify-between">
                        <span className="text-sub">Available</span>
                        <Money value={item.available_amount} className="text-main" />
                      </div>
                    )}
                    <div className="flex items-center justify-between pt-2">
                      <span className="text-sub font-semibold">Remaining</span>
                      <Money value={item.remaining_amount} />
                    </div>
                  </div>

                  {/* Progress meter */}
                  <div className="w-full h-1.5 rounded-full bg-surface-subtle overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-[width] duration-300 ${meterClass[tone]}`}
                      style={{ width: meterWidth(item) }}
                    ></div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

        </>

      )}

      {/* Phone: details and actions for one budget line */}
      {sheetItem?.category && (
        <ActionSheet
          open
          onClose={closeSheet}
          title={sheetItem.category.name}
          subtitle={`${BUDGET_STATUS_LABEL[sheetItem.status]} · ${monthName}`}
          actions={[
            ...(canEdit
              ? [
                  {
                    label: "Edit target",
                    icon: Edit2,
                    keepOpen: true,
                    onSelect: () => startEditingTarget(sheetItem.category_id, sheetItem.planned_amount),
                  },
                  {
                    label: "Roll over unspent budget",
                    icon: RefreshCw,
                    keepOpen: true,
                    detail: sheetItem.category.is_rollover ? "On" : "Off",
                    onSelect: () => handleToggleCategoryRollover(sheetItem.category!),
                  },
                  {
                    label: "Edit category…",
                    icon: Pencil,
                    onSelect: () => setEditingCategory(sheetItem.category!),
                  },
                ]
              : []),
            {
              label: "View transactions",
              icon: ExternalLink,
              onSelect: () => handleOpenDrilldown(sheetItem.category!),
            },
            ...(canEdit
              ? [
                  {
                    label: "Remove from budget",
                    icon: Trash2,
                    destructive: true,
                    onSelect: () => askRemoveCategory(sheetItem.category_id, sheetItem.category!.name),
                  },
                ]
              : []),
          ]}
        >
          {editingTargetId === sheetItem.category_id ? (
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                handleSavePlannedAmount(sheetItem.category_id, targetInput);
              }}
            >
              <div className="flex-1 min-w-0">
                <label htmlFor={ids.sheetTarget} className="block text-sm text-sub mb-1">
                  Monthly target
                </label>
                <NumberField
                  id={ids.sheetTarget}
                  min="0"
                  step="0.01"
                  value={targetInput}
                  onValueChange={setTargetInput}
                  autoFocus
                  className={`${inputClass} tabular-nums text-right`}
                />
              </div>
              <button type="submit" disabled={savingTarget} className={primaryButton}>
                <Save className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                {savingTarget ? "Saving…" : "Save"}
              </button>
              <button type="button" onClick={stopEditingTarget} className={iconButton} aria-label="Cancel">
                <X className="w-5 h-5" strokeWidth={1.5} aria-hidden="true" />
              </button>
              {targetError && (
                <p role="alert" className="w-full basis-full text-base text-negative break-words">
                  {targetError}
                </p>
              )}
            </form>
          ) : (
            <DetailList
              items={[
                ["Target", <Money key="target" value={sheetItem.planned_amount} />],
                [
                  "Spent",
                  <React.Fragment key="spent">
                    <Money value={sheetItem.actual_amount} />
                    <div className="text-sm text-sub tabular-nums">{sheetItem.usedLabel}</div>
                  </React.Fragment>,
                ],
                [
                  "Remaining",
                  <Money key="remaining" value={sheetItem.remaining_amount} />,
                ],
                sheetItem.rollover_amount !== undefined &&
                  sheetItem.rollover_amount !== 0 && [
                    "Rolled over",
                    <Money key="rollover" value={sheetItem.rollover_amount} signed />,
                  ],
                sheetItem.available_amount !== undefined &&
                  sheetItem.available_amount !== sheetItem.planned_amount && [
                    "Available",
                    <Money key="available" value={sheetItem.available_amount} />,
                  ],
              ]}
            />
          )}
        </ActionSheet>
      )}

      {/* Add or create a category */}
      {isAddModalOpen && (
        <Dialog
          title="Add category to budget"
          description={`Set a monthly spending envelope for ${monthName}`}
          onClose={() => setIsAddModalOpen(false)}
          dismissOnBackdrop={false}
          footer={
            <>
              <button type="button" onClick={() => setIsAddModalOpen(false)} className={secondaryButton}>
                Cancel
              </button>
              <button
                type="submit"
                form={ids.addForm}
                disabled={
                  isSubmittingCat ||
                  (addModalTab === "existing" && !selectedExistingCatId) ||
                  (addModalTab === "new" && !newCatName.trim())
                }
                className={primaryButton}
              >
                {isSubmittingCat
                  ? "Saving…"
                  : addModalTab === "existing"
                  ? "Add to budget"
                  : "Create and add to budget"}
              </button>
            </>
          }
        >
          <form
            id={ids.addForm}
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (addModalTab === "existing") handleAddExistingCategory();
              else handleCreateNewCategory();
            }}
          >
            <div role="group" aria-label="Add an existing or a new category" className={segmentTrack}>
              <button
                type="button"
                onClick={() => setAddModalTab("existing")}
                aria-pressed={addModalTab === "existing"}
                className={`flex-1 ${segmentButton(addModalTab === "existing")}`}
              >
                Existing category{" "}
                <span className="tabular-nums text-sub font-normal">{unbudgetedCategories.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setAddModalTab("new")}
                aria-pressed={addModalTab === "new"}
                className={`flex-1 ${segmentButton(addModalTab === "new")}`}
              >
                New category
              </button>
            </div>

            {addModalTab === "existing" ? (
              unbudgetedCategories.length === 0 ? (
                <div className={`text-center py-6 break-words ${loneText}`}>
                  All expense categories are already in your budget. Switch to “New category” to add one.
                </div>
              ) : (
                <>
                  <Picker
                    label="Category"
                    value={selectedExistingCatId}
                    onChange={setSelectedExistingCatId}
                    options={unbudgetedCategories.map((c) => ({ value: c.id, category: c }))}
                  />

                  <div>
                    <label htmlFor={ids.existingTarget} className={fieldLabel}>
                      Monthly target
                    </label>
                    <div className="relative">
                      <span
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-sub text-base md:text-sm tabular-nums"
                        aria-hidden="true"
                      >
                        $
                      </span>
                      <NumberField
                        id={ids.existingTarget}
                        min="0"
                        step="0.01"
                        value={existingCatTarget}
                        onValueChange={setExistingCatTarget}
                        className={`${inputClass} pl-7 tabular-nums`}
                      />
                    </div>
                  </div>
                </>
              )
            ) : (
              <>
                <div>
                  <label htmlFor={ids.newName} className={fieldLabel}>
                    Name
                  </label>
                  <input
                    id={ids.newName}
                    type="text"
                    placeholder="Pet care"
                    value={newCatName}
                    onChange={(e) => setNewCatName(e.target.value)}
                    className={inputClass}
                  />
                </div>

                <CategoryStylePicker
                  name={newCatName}
                  color={newCatColor}
                  icon={newCatIcon}
                  onChange={(style) => {
                    setNewCatColor(style.color);
                    setNewCatIcon(style.icon);
                  }}
                />

                <div className="flex items-start gap-3 py-2">
                  <input
                    type="checkbox"
                    id={ids.newRollover}
                    checked={newCatIsRollover}
                    onChange={(e) => setNewCatIsRollover(e.target.checked)}
                    className="mt-0.5 size-5 md:size-4 rounded-md border-default text-accent-main focus:ring-accent-main cursor-pointer"
                  />
                  <label htmlFor={ids.newRollover} className="text-base md:text-sm cursor-pointer">
                    <span className="text-main block">Roll over unspent budget</span>
                    <span className="text-sub block text-sm mt-1">
                      Surplus adds to next month's envelope; overspending reduces it
                    </span>
                  </label>
                </div>

                <div>
                  <label htmlFor={ids.newTarget} className={fieldLabel}>
                    Monthly target
                  </label>
                  <div className="relative">
                    <span
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-sub text-base md:text-sm tabular-nums"
                      aria-hidden="true"
                    >
                      $
                    </span>
                    <NumberField
                      id={ids.newTarget}
                      min="0"
                      step="0.01"
                      value={newCatTarget}
                      onValueChange={setNewCatTarget}
                      className={`${inputClass} pl-7 tabular-nums`}
                    />
                  </div>
                </div>
              </>
            )}

            {addError && (
              <p role="alert" className="text-base md:text-sm text-negative break-words">
                {addError}
              </p>
            )}
          </form>
        </Dialog>
      )}

      {/* Confirm removing a budget target */}
      {pendingRemove && (
        <Dialog
          size="sm"
          title={`Remove the ${pendingRemove.name} budget?`}
          description="The category and its transactions stay; only this month's target goes."
          onClose={() => setPendingRemove(null)}
          dismissOnBackdrop={false}
          footer={
            <>
              <button type="button" onClick={() => setPendingRemove(null)} className={secondaryButton}>
                Keep it
              </button>
              <button
                type="button"
                onClick={handleRemoveCategoryFromBudget}
                disabled={removing}
                className={primaryButton}
              >
                {removing ? "Removing…" : "Remove budget"}
              </button>
            </>
          }
        >
          {removeError ? (
            <p role="alert" className="text-base md:text-sm text-negative break-words">
              {removeError}
            </p>
          ) : (
            <p className="text-base md:text-sm text-sub break-words">
              {monthName}: {pendingRemove.name} will no longer count towards your monthly total.
            </p>
          )}
        </Dialog>
      )}

      {/* Transactions behind one category */}
      {drilldownCategory && (
        <Dialog
          size="lg"
          title={
            <>
              <CategoryChip category={drilldownCategory} className="text-base align-middle" /> transactions
            </>
          }
          description={`Transactions in ${monthName}`}
          onClose={closeDrilldown}
          footer={
            <button type="button" onClick={closeDrilldown} className={secondaryButton}>
              Close
            </button>
          }
        >
          {isLoadingTransactions ? (
            <div role="status" aria-busy="true" className={`py-12 flex items-center justify-center ${loneText}`}>
              <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)] mr-3" aria-hidden="true"></div>
              Loading transactions…
            </div>
          ) : drilldownError ? (
            <div role="alert" className="py-8 px-4 text-center">
              <p className="text-base text-negative break-words">
                Couldn't load the {drilldownCategory.name} transactions. {drilldownError}
              </p>
              <button
                type="button"
                onClick={() => handleOpenDrilldown(drilldownCategory)}
                className={`${primaryButton} mt-4`}
              >
                Retry
              </button>
            </div>
          ) : drilldownTransactions.length === 0 ? (
            <div className={`py-12 px-4 text-center break-words ${loneText}`}>
              No {drilldownCategory.name} transactions in {monthName}
            </div>
          ) : (
            <div>
              <div className="text-sm text-sub mb-2">
                <span className="tabular-nums">{drilldownTransactions.length}</span>{" "}
                {drilldownTransactions.length === 1 ? "transaction" : "transactions"}
              </div>
              <ul className="money-stack divide-y divide-subtle">
                {drilldownTransactions.map((t) => {
                  const share = categoryShare(t, drilldownCategory.id);
                  const isRefund = drilldownCategory.type !== "INCOME" && share > 0;
                  const isPart = Math.round(share * 100) !== Math.round(t.amount * 100);
                  return (
                  <li key={t.id} className="min-h-14 py-2 flex items-center justify-between gap-4">
                    <div className="min-w-0">
                      <div className={`text-base md:text-sm text-main ${wrapOnPhone}`}>
                        {t.normalized_payee || t.raw_payee}
                      </div>
                      <div className={`text-sm text-sub tabular-nums ${wrapOnPhone}`}>
                        {formatDate(t.transaction_date, "medium")} · {t.raw_payee}
                        {isPart && ` · Part of ${formatMoney(Math.abs(t.amount), { currency: t.currency })}`}
                        {isRefund && " · Refund"}
                      </div>
                    </div>
                    <Money
                      value={drilldownCategory.type === "INCOME" || isRefund ? share : -share}
                      signed={isRefund}
                      currency={t.currency}
                      className="text-base md:text-sm text-main shrink-0"
                    />
                  </li>
                  );
                })}
              </ul>
            </div>
          )}
        </Dialog>
      )}

      <CategoryDialog
        open={editingCategory !== null}
        category={editingCategory}
        onClose={() => setEditingCategory(null)}
        onSaved={handleCategorySaved}
      />
    </div>
  );
};
