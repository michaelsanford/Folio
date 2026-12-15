import React, { useState, useEffect, useMemo, useRef } from "react";
import { Search, Plus, Split, Trash2, Layers, Sparkles, Pencil, CheckCircle2, X, Lock } from "lucide-react";
import type { Account, Category, HouseholdMember, Transaction } from "../../types";
import { api } from "../../services/api";
import { onWriteConflict } from "../../services/notifications";
import { useIsPhone } from "../../hooks/useMediaQuery";
import {
  checkboxClass,
  fieldLabel,
  dangerIconButton,
  iconButton,
  hairline,
  inputClass,
  loneText,
  modalOverlay,
  modalPanel,
  pageStack,
  primaryButton,
  secondaryButton,
  section,
  sectionSub,
  sectionTitle,
} from "../common/ui";
import { ActionSheet, DetailList } from "../common/ActionSheet";
import { Money } from "../common/Money";
import { NumberField } from "../common/NumberField";
import { DataTable, type Column, type RowAction, type RowId } from "../common/DataTable";
import { Picker, type PickerOption } from "../common/Picker";
import { CategoryChip } from "../common/CategoryChip";
import { MemberName } from "../common/MemberName";
import { ListRow } from "../common/ListRow";
import { ToggleChip } from "../common/FilterChips";
import { formatMoney, formatNumber, todayIsoDate } from "../../utils/format";
import { setShownColumns, useShownColumns } from "../../utils/tableColumnsPref";
import { useCanEdit, useSession } from "../../hooks/useSession";
import { attributionLine, getSession, isClosedDate } from "../../utils/session";
import { ClosedYearsModal } from "./ClosedYearsModal";

/**
 * What a ledger change touched. "transactions" (the default) means balances and
 * analytics may have moved but categories and members did not; "all" (sample
 * data load) means everything should be reloaded.
 */
export type LedgerRefreshScope = "transactions" | "all";

interface LedgerWorkspaceProps {
  accounts: Account[];
  categories: Category[];
  householdMembers?: HouseholdMember[];
  onDataModified: (scope?: LedgerRefreshScope) => void;
}

const PAGE_SIZE = 50;

const JOINT = "Joint or unassigned";

/** The date part of an ISO timestamp. */
const isoDate = (value?: string | null) => value?.split("T")[0] ?? "";

const payeeOf = (txn: Transaction) => txn.normalized_payee || txn.raw_payee;

/** The raw bank descriptor, when it differs from the payee shown. */
const bankTextOf = (txn: Transaction) =>
  txn.normalized_payee && txn.normalized_payee !== txn.raw_payee ? txn.raw_payee : null;

const isSplitTxn = (txn: Transaction) => Boolean(txn.splits && txn.splits.length > 1);

/** The list filters a row is shown under. */
export interface LedgerFilters {
  categoryId: string;
  memberId: string;
  search: string;
}

/**
 * Whether an edited row can be put back where it was from the server's copy,
 * instead of reloading the page. Only when it surely still matches the filters
 * and keeps its place in the date order: same account, same date and time, and
 * (under a search) the same payee and notes the server searched.
 */
export const editStaysInPlace = (
  before: Transaction,
  after: Transaction | null | undefined,
  filters: LedgerFilters,
): after is Transaction => {
  if (!after || after.id !== before.id) return false;
  if (after.account_id !== before.account_id) return false;
  if (after.transaction_date !== before.transaction_date) return false;
  if (filters.categoryId && !after.splits?.some((s) => s.category_id === filters.categoryId)) return false;
  if (filters.memberId) {
    const member = after.assigned_member_id ?? null;
    if (filters.memberId === "unassigned" ? member !== null : member !== filters.memberId) return false;
  }
  if (
    filters.search &&
    (after.raw_payee !== before.raw_payee ||
      (after.normalized_payee ?? null) !== (before.normalized_payee ?? null) ||
      (after.notes ?? null) !== (before.notes ?? null))
  ) {
    return false;
  }
  return true;
};

const LockMark: React.FC = () => (
  <span role="img" aria-label="In a closed year" title="In a closed year" className="inline-flex text-sub">
    <Lock size={14} strokeWidth={1.5} aria-hidden="true" />
  </span>
);

export const LedgerWorkspace: React.FC<LedgerWorkspaceProps> = ({
  accounts,
  categories,
  householdMembers,
  onDataModified,
}) => {
  const canEdit = useCanEdit();
  const session = useSession();
  // A row can change when you may edit and its year is not closed.
  const isRowLocked = (txn: Transaction) => isClosedDate(txn.transaction_date, session);
  const canEditRow = (txn: Transaction) => canEdit && !isRowLocked(txn);
  const [isClosedYearsOpen, setIsClosedYearsOpen] = useState(false);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [page, setPage] = useState(1);
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("");
  const [selectedMemberId, setSelectedMemberId] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  // True from the start: the first paint says loading, never "No transactions".
  const [isLoading, setIsLoading] = useState(true);
  const [totalCount, setTotalCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isSeedingDemo, setIsSeedingDemo] = useState(false);
  // Only one layout is mounted: a read-only feed on phones (below `md`), the
  // table on tablets and desktops.
  const isPhone = useIsPhone();
  // Phones: the row opens a sheet.
  const [sheetTxnId, setSheetTxnId] = useState<string | null>(null);
  // Looked up by id so the sheet shows the row as reloaded after a change.
  const sheetTxn = sheetTxnId ? transactions.find((t) => t.id === sheetTxnId) ?? null : null;

  // Which optional columns and details each person has switched on.
  const shownColumns = useShownColumns("ledger");

  const categoryById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);
  const memberFor = (txn: Transaction): HouseholdMember | Transaction["assigned_member"] | undefined =>
    householdMembers?.find((m) => m.id === txn.assigned_member_id) || txn.assigned_member || undefined;
  const sheetMember = sheetTxn ? memberFor(sheetTxn) : undefined;
  const categoryOf = (txn: Transaction): Category | null => {
    const id = txn.splits?.[0]?.category_id;
    return (id && categoryById.get(id)) || null;
  };

  // Category options: Uncategorized first, then each category as a chip.
  const categoryOptions: PickerOption[] = useMemo(
    () => [{ value: "", category: null }, ...categories.map((c) => ({ value: c.id, category: c }))],
    [categories],
  );
  const memberOptions: PickerOption[] = useMemo(
    () => (householdMembers ?? []).map((m) => ({ value: m.id, member: m })),
    [householdMembers],
  );

  const handleSeedLedger = async () => {
    try {
      setIsSeedingDemo(true);
      await api.seedDemoData(false);
      await loadTransactions();
      onDataModified("all");
    } catch (err) {
      console.error("Failed to seed demo transactions:", err);
    } finally {
      setIsSeedingDemo(false);
    }
  };

  // Bulk edit: one mode for the table and the phone feed. Checkboxes appear
  // only while it is on; turning it off clears the selection.
  const [bulkEdit, setBulkEditState] = useState(false);
  const [selectedTxnIds, setSelectedTxnIds] = useState<Set<string>>(new Set());
  const setBulkEdit = (on: boolean) => {
    setBulkEditState(on);
    if (!on) setSelectedTxnIds(new Set());
  };

  // Split Modal State
  const [splitModalTxn, setSplitModalTxn] = useState<Transaction | null>(null);
  const [modalSplits, setModalSplits] = useState<Array<{ category_id: string; amount: number | null; memo: string }>>([]);

  // Batch Categorize State
  const [batchCategory, setBatchCategory] = useState<string>("");
  const [batchPayee, setBatchPayee] = useState<string>("");
  const [createRuleWithBatch, setCreateRuleWithBatch] = useState(false);

  // Transaction Modal State (Create / Edit)
  const [isTxnModalOpen, setIsTxnModalOpen] = useState(false);
  const [editingTxn, setEditingTxn] = useState<Transaction | null>(null);

  // Auto-Classify Uncategorized State
  const [autoClassifyModalOpen, setAutoClassifyModalOpen] = useState(false);
  const [autoClassifyMinConfidence, setAutoClassifyMinConfidence] = useState(0.75);
  const [autoClassifyEnableBedrock, setAutoClassifyEnableBedrock] = useState(false);
  const [isAutoClassifying, setIsAutoClassifying] = useState(false);
  const [autoClassifySummary, setAutoClassifySummary] = useState<string | null>(null);

  const handleConfirmAutoClassify = async () => {
    setIsAutoClassifying(true);
    setAutoClassifySummary(null);
    try {
      const res = await api.classification.autoClassifyUncategorized({
        min_confidence: autoClassifyMinConfidence,
        enable_bedrock: autoClassifyEnableBedrock,
        dry_run: false,
      });
      const classified = res.classified_count ?? res.updated_count ?? 0;
      const remaining = res.remaining_count ?? 0;
      setAutoClassifySummary(`${classified} transactions classified, ${remaining} remaining uncategorized`);
      loadTransactions();
      onDataModified();
    } catch (err: any) {
      alert(`Auto-classification error: ${err.message}`);
    } finally {
      setIsAutoClassifying(false);
    }
  };

  const renderConfidenceBadge = (txn: Transaction) => {
    const confidence = txn.confidence_score;
    const tier = txn.classification_tier;
    const reason = txn.classification_reason;

    if (confidence === undefined || confidence === null) {
      if (!tier) return null;
    }

    const score = confidence ?? 0.85;
    const isHigh = score >= 0.85;
    const isMed = score >= 0.65 && score < 0.85;

    let dotColor: string;
    let label: string;

    if (tier === "BEDROCK_AI") {
      dotColor = "bg-accent-main";
      label = "AI";
    } else if (isHigh) {
      dotColor = "bg-positive";
      label = "High confidence";
    } else if (isMed) {
      dotColor = "bg-warning";
      label = "Medium confidence";
    } else {
      dotColor = "bg-[var(--text-muted)]";
      label = "Low confidence";
    }

    const tooltip = reason
      ? `${label} (${Math.round(score * 100)}%): ${reason}`
      : `${label} (${Math.round(score * 100)}% confidence)`;

    return (
      <span
        className="inline-flex items-center gap-1 text-sm tabular-nums text-sub cursor-help shrink-0"
        title={tooltip}
      >
        <span className={`w-1.5 h-1.5 rounded-full ${dotColor}`} />
        <span>{Math.round(score * 100)}%</span>
      </span>
    );
  };
  const [txnFormData, setTxnFormData] = useState<{
    account_id: string;
    transaction_date: string;
    raw_payee: string;
    normalized_payee: string;
    amount: number | null;
    category_id: string;
    notes: string;
    assigned_member_id: string;
  }>({
    account_id: accounts[0]?.id || "",
    transaction_date: todayIsoDate(),
    raw_payee: "",
    normalized_payee: "",
    amount: null,
    category_id: "",
    notes: "",
    assigned_member_id: "",
  });

  const handleOpenCreateTxn = () => {
    setEditingTxn(null);
    setTxnFormData({
      account_id: accounts[0]?.id || "",
      transaction_date: todayIsoDate(),
      raw_payee: "",
      normalized_payee: "",
      amount: null,
      category_id: "",
      notes: "",
      // New entries are yours, when you have linked yourself to a member.
      assigned_member_id: getSession().me?.member_id ?? "",
    });
    setIsTxnModalOpen(true);
  };

  const handleOpenEditTxn = (txn: Transaction) => {
    setEditingTxn(txn);
    setTxnFormData({
      account_id: txn.account_id,
      transaction_date: txn.transaction_date
        ? txn.transaction_date.split("T")[0]
        : todayIsoDate(),
      raw_payee: txn.raw_payee,
      normalized_payee: txn.normalized_payee || "",
      amount: txn.amount,
      category_id: txn.splits?.[0]?.category_id || "",
      notes: txn.notes || "",
      assigned_member_id: txn.assigned_member_id || "",
    });
    setIsTxnModalOpen(true);
  };

  // The in-flight list request. A newer load aborts it, so a slow response for an
  // old search or filter can never overwrite the results of a newer one.
  const loadControllerRef = useRef<AbortController | null>(null);

  const loadTransactions = async () => {
    loadControllerRef.current?.abort();
    const controller = new AbortController();
    loadControllerRef.current = controller;
    setIsLoading(true);
    try {
      const resp = await api.getTransactions({
        account_id: selectedAccountId || undefined,
        category_id: selectedCategoryId || undefined,
        assigned_member_id: selectedMemberId || undefined,
        search: searchQuery || undefined,
        page,
        page_size: PAGE_SIZE,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setTransactions(resp.items);
      setTotalCount(resp.total);
      setLoadError(null);
    } catch (err: any) {
      if (controller.signal.aborted) return;
      console.error(err);
      setLoadError(err?.message || "Could not load transactions.");
    } finally {
      if (loadControllerRef.current === controller) {
        loadControllerRef.current = null;
        setIsLoading(false);
      }
    }
  };

  useEffect(() => {
    const handle = window.setTimeout(loadTransactions, searchQuery ? 300 : 0);
    return () => {
      window.clearTimeout(handle);
      // The filters changed: the in-flight response is already stale.
      loadControllerRef.current?.abort();
    };
  }, [selectedAccountId, selectedCategoryId, selectedMemberId, searchQuery, page]);

  // Reload after a write conflict (the server has the newer data) and abort any
  // in-flight request on unmount. The ref keeps the handler on the latest filters.
  const loadTransactionsRef = useRef(loadTransactions);
  loadTransactionsRef.current = loadTransactions;
  useEffect(() => {
    const unsubscribe = onWriteConflict(() => void loadTransactionsRef.current());
    return () => {
      unsubscribe();
      loadControllerRef.current?.abort();
    };
  }, []);

  // After an edit: patch the row in place from the server's copy when it keeps
  // its place, otherwise reload the page it may have left or moved within.
  const applyEditedRow = (before: Transaction, after: Transaction | null | undefined) => {
    const filters = {
      categoryId: selectedCategoryId,
      memberId: selectedMemberId,
      search: searchQuery,
    };
    if (!editStaysInPlace(before, after, filters) || !transactions.some((t) => t.id === before.id)) {
      void loadTransactions();
      return;
    }
    setTransactions((rows) => rows.map((row) => (row.id === after.id ? { ...row, ...after } : row)));
  };

  const handleToggleSelectRow = (id: string) => {
    const next = new Set(selectedTxnIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedTxnIds(next);
  };

  const handleInlineCategoryChange = async (txn: Transaction, categoryId: string) => {
    try {
      const updated = await api.updateTransaction(txn.id, {
        splits: categoryId ? [{ category_id: categoryId, amount: txn.amount }] : [],
      });
      applyEditedRow(txn, updated);
      onDataModified();
    } catch (err: any) {
      alert(`Failed to update category: ${err.message}`);
    }
  };

  const handleExecuteBatchCategorize = async () => {
    if (!batchCategory) return;
    try {
      await api.batchCategorize({
        transaction_ids: Array.from(selectedTxnIds),
        category_id: batchCategory,
        normalized_payee: batchPayee || undefined,
        create_rule: createRuleWithBatch,
      });
      setSelectedTxnIds(new Set());
      setBatchCategory("");
      setBatchPayee("");
      setCreateRuleWithBatch(false);
      loadTransactions();
      onDataModified();
    } catch (err: any) {
      alert(`Batch update failed: ${err.message}`);
    }
  };

  const handleOpenSplitModal = (txn: Transaction) => {
    setSplitModalTxn(txn);
    if (txn.splits && txn.splits.length > 0) {
      setModalSplits(
        txn.splits.map((s) => ({
          category_id: s.category_id || "",
          amount: Math.abs(s.amount),
          memo: s.memo || "",
        }))
      );
    } else {
      setModalSplits([
        {
          category_id: "",
          amount: Math.abs(txn.amount),
          memo: "",
        },
      ]);
    }
  };

  const handleSaveSplits = async () => {
    if (!splitModalTxn) return;
    const totalSplit = modalSplits.reduce((acc, s) => acc + (Number(s.amount) || 0), 0);
    const expected = Math.abs(splitModalTxn.amount);

    if (Math.abs(totalSplit - expected) > 0.009) {
      alert(
        `Splits total ${formatMoney(totalSplit)} but the transaction is ${formatMoney(expected)}. They must match.`
      );
      return;
    }

    try {
      const isNeg = splitModalTxn.amount < 0;
      const updated = await api.updateTransaction(splitModalTxn.id, {
        splits: modalSplits.map((s) => ({
          // An uncategorized line is null; the server refuses an empty id.
          category_id: s.category_id || null,
          amount: isNeg ? -Math.abs(s.amount ?? 0) : Math.abs(s.amount ?? 0),
          memo: s.memo || undefined,
        })),
      });
      setSplitModalTxn(null);
      applyEditedRow(splitModalTxn, updated);
      onDataModified();
    } catch (err: any) {
      alert(`Failed to save splits: ${err.message}`);
    }
  };

  const handleSaveTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingTxn) {
        // Splits are sent only when the category changed (clearing it included).
        // Otherwise the server keeps them, carrying a single split along to a
        // new amount; a split transaction needs the Split dialog for that.
        const categoryChanged = txnFormData.category_id !== (editingTxn.splits?.[0]?.category_id || "");
        const updated = await api.updateTransaction(editingTxn.id, {
          account_id: txnFormData.account_id,
          transaction_date: txnFormData.transaction_date,
          raw_payee: txnFormData.raw_payee,
          normalized_payee: txnFormData.normalized_payee || txnFormData.raw_payee,
          amount: (txnFormData.amount ?? 0),
          notes: txnFormData.notes || null,
          assigned_member_id: txnFormData.assigned_member_id || null,
          splits: categoryChanged
            ? [{ category_id: txnFormData.category_id || null, amount: (txnFormData.amount ?? 0) }]
            : undefined,
        });
        applyEditedRow(editingTxn, updated);
      } else {
        await api.createTransaction({
          account_id: txnFormData.account_id,
          transaction_date: txnFormData.transaction_date,
          raw_payee: txnFormData.raw_payee,
          normalized_payee: txnFormData.normalized_payee || txnFormData.raw_payee,
          amount: (txnFormData.amount ?? 0),
          notes: txnFormData.notes || null,
          assigned_member_id: txnFormData.assigned_member_id || undefined,
          splits: txnFormData.category_id
            ? [{ category_id: txnFormData.category_id, amount: (txnFormData.amount ?? 0) }]
            : [],
        });
        loadTransactions();
      }
      setIsTxnModalOpen(false);
      onDataModified();
    } catch (err: any) {
      alert(`Failed to save transaction: ${err.message}`);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  const hasNoFilters = !searchQuery && !selectedAccountId && !selectedCategoryId && !selectedMemberId;
  const isLedgerEmpty = totalCount === 0 && hasNoFilters;

  const spinner = (
    <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)] mx-auto mb-3"></div>
  );

  const closeAutoClassify = () => {
    setAutoClassifyModalOpen(false);
    setAutoClassifySummary(null);
  };

  /* ---------- Table ---------- */

  const accountName = (txn: Transaction) => accounts.find((a) => a.id === txn.account_id)?.name || "Account";

  const renderCategoryCell = (txn: Transaction) => (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
      {isSplitTxn(txn) ? (
        <button
          type="button"
          onClick={() => handleOpenSplitModal(txn)}
          className="inline-flex items-center gap-1 min-h-9 px-2 rounded-lg bg-surface-subtle text-sm text-sub bg-surface-hover transition-colors cursor-pointer"
        >
          <Layers className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> {txn.splits.length} splits
        </button>
      ) : (
        <Picker
          variant="inline"
          ariaLabel={`Category for ${payeeOf(txn)}`}
          options={categoryOptions}
          value={txn.splits?.[0]?.category_id || ""}
          onChange={(value) => handleInlineCategoryChange(txn, value)}
          disabled={!canEditRow(txn)}
        />
      )}
      {renderConfidenceBadge(txn)}
    </span>
  );

  const columns: Column<Transaction>[] = [
    {
      key: "date",
      label: "Date",
      nowrap: true,
      render: (txn) => (
        <span className="inline-flex items-center gap-1.5 tabular-nums text-sub">
          {isoDate(txn.transaction_date)}
          {isRowLocked(txn) ? <LockMark /> : null}
        </span>
      ),
    },
    {
      key: "account",
      label: "Account",
      priority: 3,
      nowrap: true,
      render: (txn) => <span className="text-sub">{accountName(txn)}</span>,
    },
    {
      key: "payee",
      label: "Payee",
      render: (txn, shown) => {
        const bank = shown.bank ? bankTextOf(txn) : null;
        return (
          <span className="flex flex-col">
            <span className="text-main break-words">{payeeOf(txn)}</span>
            {bank ? <span className="font-mono text-sm text-muted break-words">{bank}</span> : null}
          </span>
        );
      },
    },
    {
      key: "member",
      label: "Person",
      optional: true,
      render: (txn) => {
        const member = memberFor(txn);
        return member ? <MemberName member={member} /> : <span className="text-sub">{JOINT}</span>;
      },
    },
    {
      key: "category",
      label: "Category",
      optional: true,
      render: renderCategoryCell,
    },
    {
      key: "notes",
      label: "Notes",
      optional: true,
      defaultShown: false,
      priority: 3,
      width: "w-[28ch]",
      render: (txn) => <span className="text-sub break-words">{txn.notes || "—"}</span>,
    },
    {
      key: "amount",
      label: "Amount",
      align: "right",
      render: (txn) => <Money value={txn.amount} signed />,
    },
  ];

  const rowActions: RowAction<Transaction>[] = [
    {
      icon: Pencil,
      label: (txn) => `Edit ${payeeOf(txn)}`,
      onSelect: handleOpenEditTxn,
      hidden: (txn) => !canEditRow(txn),
    },
    {
      icon: Split,
      label: (txn) => `${isSplitTxn(txn) ? "Edit splits for" : "Split"} ${payeeOf(txn)}`,
      onSelect: handleOpenSplitModal,
      hidden: (txn) => !canEditRow(txn),
    },
  ];

  const bulkActions = canEdit ? (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Picker
        variant="inline"
        ariaLabel="Category for selected transactions"
        placeholder="Set category"
        options={categoryOptions.filter((o) => o.value)}
        value={batchCategory}
        onChange={setBatchCategory}
      />
      <input
        type="text"
        placeholder="Payee override"
        aria-label="Payee override"
        value={batchPayee}
        onChange={(e) => setBatchPayee(e.target.value)}
        className={`flex-1 basis-32 min-w-0 md:h-9 ${inputClass}`}
      />
      <label className="flex items-center gap-2 text-sm text-sub cursor-pointer">
        <input
          type="checkbox"
          checked={createRuleWithBatch}
          onChange={(e) => setCreateRuleWithBatch(e.target.checked)}
          className={checkboxClass}
        />
        Save as rule
      </label>
      <button type="button" onClick={handleExecuteBatchCategorize} disabled={!batchCategory} className={primaryButton}>
        Apply
      </button>
    </div>
  ) : null;

  // Shown only before the first rows arrive; tall enough that they don't push the footer.
  const emptyState = isLoading ? (
    <div role="status" className={`min-h-[60vh] flex flex-col items-center justify-center ${loneText}`}>
      {spinner}
      Loading…
    </div>
  ) : isLedgerEmpty ? (
    <div className="max-w-md mx-auto">
      <div className="text-lg font-semibold text-main">No transactions yet</div>
      <div className={`mt-1 ${loneText}`}>
        Load Canadian household sample entries to try auto-classification, budget tracking and cash flow forecasting
      </div>
      <button type="button" onClick={handleSeedLedger} disabled={isSeedingDemo} className={`mt-4 ${primaryButton}`}>
        {isSeedingDemo ? "Loading sample…" : "Load Canadian sample ledger"}
      </button>
    </div>
  ) : (
    <span className={loneText}>No transactions match these filters</span>
  );

  // A reload (page, filter, search) keeps the current rows on screen, dimmed,
  // until the new ones arrive, so the table never collapses and regrows.
  const rows = transactions;
  const isRefreshing = isLoading && rows.length > 0;

  return (
    <div className={`max-w-7xl mx-auto ${pageStack}`}>
      {loadError && (
        <div className="px-4 py-3 rounded-lg bg-negative-subtle text-base text-negative flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-words">{loadError}</span>
          <button
            type="button"
            onClick={() => {
              setLoadError(null);
              loadTransactions();
            }}
            className={secondaryButton}
          >
            Retry
          </button>
        </div>
      )}

      {/* Top filter bar */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4">
        {/* Search & filters */}
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3 flex-1 w-full">
          <div className="flex-1 basis-48 min-w-0">
            <span className={fieldLabel} aria-hidden="true">
              Search
            </span>
            <div className="relative">
              <Search
                className="w-4 h-4 text-sub absolute left-3 top-1/2 -translate-y-1/2"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <input
                type="text"
                placeholder="Payees, notes and amounts"
                aria-label="Search payees, notes and amounts"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                className={`w-full pl-9 ${inputClass}`}
              />
            </div>
          </div>

          <div className="flex-1 basis-40 min-w-0">
            <label htmlFor="ledger-account-filter" className={fieldLabel}>
              Account
            </label>
            <select
              id="ledger-account-filter"
              value={selectedAccountId}
              onChange={(e) => {
                setSelectedAccountId(e.target.value);
                setPage(1);
              }}
              className={inputClass}
            >
              <option value="">All accounts</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>

          <Picker
            className="flex-1 basis-40"
            label="Category"
            options={[{ value: "", label: "All categories" }, ...categoryOptions.filter((o) => o.value)]}
            value={selectedCategoryId}
            onChange={(value) => {
              setSelectedCategoryId(value);
              setPage(1);
            }}
          />

          {householdMembers && householdMembers.length > 0 && (
            <Picker
              className="flex-1 basis-40"
              label="Person"
              options={[
                { value: "", label: "All members" },
                ...memberOptions,
                { value: "unassigned", label: JOINT },
              ]}
              value={selectedMemberId}
              onChange={(value) => {
                setSelectedMemberId(value);
                setPage(1);
              }}
            />
          )}
        </div>

        {/* Action buttons */}
        <div className="flex flex-wrap items-center justify-end gap-2 w-full xl:w-auto xl:shrink-0">
          <button
            type="button"
            onClick={() => setIsClosedYearsOpen(true)}
            className={`w-full sm:w-auto ${secondaryButton}`}
            title="Lock finished years and keep an archived copy"
          >
            <Lock className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Closed years</span>
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => setAutoClassifyModalOpen(true)}
                className={`w-full sm:w-auto ${secondaryButton}`}
                title="Auto-classify all uncategorized transactions using the multi-tier engine"
              >
                <Sparkles className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                <span>Auto-classify uncategorized</span>
              </button>

              <button type="button" onClick={handleOpenCreateTxn} className={`w-full sm:w-auto ${primaryButton}`}>
                <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add transaction
              </button>
            </>
          )}
        </div>
      </div>

      {/* Transactions */}
      <section
        className={`${section} transition-opacity ${isRefreshing ? "opacity-60" : ""}`}
        aria-busy={isLoading}
      >
        {/* Phone feed (< md): read-only rows; a tap opens the details sheet */}
        {isPhone && (
          <>
            {canEdit && (
              <div className="mb-3 flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
                {bulkEdit && selectedTxnIds.size > 0 && (
                  <>
                    <span className="text-sm text-main font-semibold" role="status">
                      {selectedTxnIds.size} selected
                    </span>
                    {bulkActions}
                  </>
                )}
                <ToggleChip pressed={bulkEdit} onChange={setBulkEdit}>
                  Bulk edit
                </ToggleChip>
              </div>
            )}
            {rows.length === 0 ? (
              <div className="px-4 py-12 text-center border-y border-subtle">{emptyState}</div>
            ) : (
              <ul className="money-stack border-t border-subtle" aria-label="Transactions">
                {rows.map((txn) => {
                  const selecting = bulkEdit && canEditRow(txn);
                  const isChecked = selectedTxnIds.has(txn.id);
                  const member = memberFor(txn);
                  return (
                    <ListRow
                      key={txn.id}
                      title={payeeOf(txn)}
                      amount={txn.amount}
                      signed
                      meta={[isoDate(txn.transaction_date)]}
                      category={isSplitTxn(txn) ? undefined : categoryOf(txn)}
                      member={member ?? undefined}
                      extra={
                        <>
                          {isSplitTxn(txn) ? <span>{txn.splits.length} splits</span> : null}
                          {isRowLocked(txn) ? <LockMark /> : null}
                        </>
                      }
                      selected={isChecked}
                      chevron={!bulkEdit}
                      leading={
                        selecting ? (
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => handleToggleSelectRow(txn.id)}
                            aria-label={`Select ${payeeOf(txn)}, ${isoDate(txn.transaction_date)}`}
                            className={checkboxClass}
                          />
                        ) : undefined
                      }
                      onClick={
                        bulkEdit
                          ? selecting
                            ? () => handleToggleSelectRow(txn.id)
                            : undefined
                          : () => setSheetTxnId(txn.id)
                      }
                    />
                  );
                })}
              </ul>
            )}
          </>
        )}

        {/* Table (tablet and desktop, >= md) */}
        {!isPhone && (
          <DataTable
            caption="Transactions"
            columns={columns}
            rows={rows}
            details={[{ id: "bank", label: "Bank text" }]}
            shown={shownColumns}
            onShownChange={(ids) => setShownColumns("ledger", ids)}
            selectable={canEdit}
            bulkEdit={bulkEdit}
            onBulkEditChange={setBulkEdit}
            selected={selectedTxnIds}
            onSelectionChange={(ids: Set<RowId>) => setSelectedTxnIds(new Set([...ids].map(String)))}
            canSelectRow={canEditRow}
            bulkActions={bulkActions}
            rowLabel={(txn) => `Select ${payeeOf(txn)}, ${isoDate(txn.transaction_date)}`}
            rowActions={rowActions}
            toListRow={(txn, shown) => {
              const member = memberFor(txn);
              return {
                title: payeeOf(txn),
                amount: txn.amount,
                signed: true,
                meta: [isoDate(txn.transaction_date)],
                category: shown.category && !isSplitTxn(txn) ? categoryOf(txn) : undefined,
                member: shown.member && member ? member : undefined,
                extra: (
                  <>
                    {shown.category && isSplitTxn(txn) ? <span>{txn.splits.length} splits</span> : null}
                    {isRowLocked(txn) ? <LockMark /> : null}
                  </>
                ),
                onClick: canEditRow(txn) ? () => handleOpenEditTxn(txn) : undefined,
              };
            }}
            emptyMessage={emptyState}
          />
        )}

        {/* Pagination */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3">
          <div className="text-sm text-sub tabular-nums">
            {totalCount === 0
              ? isLoading
                ? "Loading…"
                : "No transactions"
              : `${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, totalCount)} of ${formatNumber(totalCount)}`}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1 || isLoading}
              className={`${secondaryButton} disabled:opacity-40 disabled:cursor-not-allowed`}
            >
              Previous
            </button>
            <span className="text-sm text-sub tabular-nums">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages || isLoading}
              className={`${secondaryButton} disabled:opacity-40 disabled:cursor-not-allowed`}
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {/* Split transaction modal */}
      {splitModalTxn && (
        <div className={modalOverlay}>
          <div className={`md:max-w-lg space-y-5 ${modalPanel}`}>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h3 className={sectionTitle}>Split transaction</h3>
                <p className={`${sectionSub} break-words`}>
                  {payeeOf(splitModalTxn)} · Total{" "}
                  <Money value={Math.abs(splitModalTxn.amount)} tone="plain" />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSplitModalTxn(null)}
                aria-label="Close"
                className={iconButton}
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="space-y-3">
              {modalSplits.map((split, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <Picker
                    className="flex-1"
                    variant="inline"
                    ariaLabel={`Category for split ${idx + 1}`}
                    options={categoryOptions}
                    value={split.category_id}
                    onChange={(val) => {
                      setModalSplits((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, category_id: val } : s))
                      );
                    }}
                  />

                  <NumberField
                    step="0.01"
                    placeholder="Amount"
                    aria-label={`Amount for split ${idx + 1}`}
                    value={split.amount}
                    onValueChange={(val) => {
                      setModalSplits((prev) =>
                        prev.map((s, i) => (i === idx ? { ...s, amount: val } : s))
                      );
                    }}
                    className={`w-28 shrink-0 tabular-nums text-right ${inputClass}`}
                  />

                  {modalSplits.length > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setModalSplits(modalSplits.filter((_, i) => i !== idx));
                      }}
                      aria-label="Remove split"
                      className={dangerIconButton}
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.5} />
                    </button>
                  )}
                </div>
              ))}

              <button
                type="button"
                onClick={() => {
                  setModalSplits([...modalSplits, { category_id: "", amount: null, memo: "" }]);
                }}
                className={`${secondaryButton} -ml-4`}
              >
                <Plus className="w-4 h-4" strokeWidth={1.5} /> Add split
              </button>
            </div>

            <div className={`flex flex-wrap items-center justify-between gap-3 pt-4 ${hairline}`}>
              <div className="text-base md:text-sm text-sub">
                Split total{" "}
                <Money value={modalSplits.reduce((sum, s) => sum + (Number(s.amount) || 0), 0)} tone="plain" />
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setSplitModalTxn(null)} className={secondaryButton}>
                  Cancel
                </button>
                <button type="button" onClick={handleSaveSplits} className={primaryButton}>
                  Save splits
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Transaction create / edit modal */}
      {isTxnModalOpen && (
        <div className={modalOverlay}>
          <form onSubmit={handleSaveTransaction} className={`md:max-w-md space-y-4 ${modalPanel}`}>
            <div className="flex items-start justify-between gap-4">
              <h3 className={`${sectionTitle} min-w-0`}>
                {editingTxn ? "Edit transaction" : "Add transaction"}
                {editingTxn && attributionLine(editingTxn.created_by, editingTxn.updated_by) && (
                  <span className="block font-sans text-sm font-normal text-sub mt-1">
                    {attributionLine(editingTxn.created_by, editingTxn.updated_by)}
                  </span>
                )}
              </h3>
              <button
                type="button"
                onClick={() => setIsTxnModalOpen(false)}
                aria-label="Close"
                className={iconButton}
              >
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label htmlFor="txn-account" className={fieldLabel}>
                  Account
                </label>
                <select
                  id="txn-account"
                  value={txnFormData.account_id}
                  onChange={(e) => setTxnFormData({ ...txnFormData, account_id: e.target.value })}
                  className={`w-full ${inputClass}`}
                  required
                >
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.institution})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="txn-date" className={fieldLabel}>
                    Date
                  </label>
                  <input
                    id="txn-date"
                    type="date"
                    value={txnFormData.transaction_date}
                    onChange={(e) =>
                      setTxnFormData({ ...txnFormData, transaction_date: e.target.value })
                    }
                    className={`w-full ${inputClass}`}
                    required
                  />
                </div>
                <div>
                  <label className={fieldLabel}>Amount, negative for expenses</label>
                  <NumberField
                    step="0.01"
                    placeholder="-50.00"
                    value={txnFormData.amount}
                    onValueChange={(v) => setTxnFormData({ ...txnFormData, amount: v })}
                    className={`w-full tabular-nums ${inputClass}`}
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="txn-payee" className={fieldLabel}>
                  Payee
                </label>
                <input
                  id="txn-payee"
                  type="text"
                  placeholder="Tim Hortons"
                  value={txnFormData.raw_payee}
                  onChange={(e) => setTxnFormData({ ...txnFormData, raw_payee: e.target.value })}
                  className={`w-full ${inputClass}`}
                  required
                />
              </div>

              <Picker
                label="Category"
                options={categoryOptions}
                value={txnFormData.category_id}
                onChange={(value) => setTxnFormData({ ...txnFormData, category_id: value })}
              />

              {/* Household member assignment */}
              <Picker
                label="Household member"
                options={[{ value: "", label: JOINT }, ...memberOptions]}
                value={txnFormData.assigned_member_id}
                onChange={(value) => setTxnFormData({ ...txnFormData, assigned_member_id: value })}
              />

              <div>
                <label htmlFor="txn-notes" className={fieldLabel}>
                  Notes (optional)
                </label>
                <input
                  id="txn-notes"
                  type="text"
                  placeholder="Memo"
                  value={txnFormData.notes}
                  onChange={(e) => setTxnFormData({ ...txnFormData, notes: e.target.value })}
                  className={`w-full ${inputClass}`}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setIsTxnModalOpen(false)} className={secondaryButton}>
                Cancel
              </button>
              <button type="submit" className={primaryButton}>
                {editingTxn ? "Save changes" : "Save transaction"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Phone: a transaction's full details and its actions */}
      {isPhone && sheetTxn && (
        <ActionSheet
          open
          onClose={() => setSheetTxnId(null)}
          title={payeeOf(sheetTxn)}
          subtitle={
            bankTextOf(sheetTxn) ? (
              <span className="font-mono text-sm text-muted break-all">{bankTextOf(sheetTxn)}</span>
            ) : undefined
          }
          actions={
            canEditRow(sheetTxn)
              ? [
                  { label: "Edit transaction", icon: Pencil, onSelect: () => handleOpenEditTxn(sheetTxn) },
                  {
                    label: isSplitTxn(sheetTxn) ? "Edit splits" : "Split transaction",
                    icon: Split,
                    onSelect: () => handleOpenSplitModal(sheetTxn),
                  },
                ]
              : []
          }
        >
          <DetailList
            items={[
              ["Amount", <Money value={sheetTxn.amount} signed />],
              ["Date", <span className="tabular-nums">{isoDate(sheetTxn.transaction_date)}</span>],
              ["Account", accountName(sheetTxn)],
              ["Person", sheetMember ? <MemberName member={sheetMember} /> : JOINT],
              !!sheetTxn.notes && ["Notes", sheetTxn.notes],
              isSplitTxn(sheetTxn) && [
                "Splits",
                <span className="block space-y-1">
                  {sheetTxn.splits.map((sp, i) => (
                    <span key={i} className="flex flex-wrap items-center gap-2">
                      <CategoryChip category={(sp.category_id && categoryById.get(sp.category_id)) || null} />
                      <Money value={sp.amount} />
                    </span>
                  ))}
                </span>,
              ],
              isRowLocked(sheetTxn) && ["Status", "In a closed year"],
            ]}
          />
          {!isSplitTxn(sheetTxn) && (
            <div className="mt-4 flex flex-wrap items-end gap-2">
              <Picker
                className="flex-1"
                label="Category"
                options={categoryOptions}
                value={sheetTxn.splits?.[0]?.category_id || ""}
                onChange={(value) => handleInlineCategoryChange(sheetTxn, value)}
                disabled={!canEditRow(sheetTxn)}
              />
              {renderConfidenceBadge(sheetTxn)}
            </div>
          )}
        </ActionSheet>
      )}

      {isClosedYearsOpen && (
        <ClosedYearsModal onClose={() => setIsClosedYearsOpen(false)} onChanged={() => onDataModified("all")} />
      )}

      {/* Auto-classify uncategorized confirmation modal */}
      {autoClassifyModalOpen && (
        <div className={modalOverlay}>
          <div className={`md:max-w-md space-y-4 ${modalPanel}`}>
            <div className="flex items-start justify-between gap-4">
              <h3 className={`${sectionTitle} min-w-0`}>Auto-classify uncategorized</h3>
              <button type="button" onClick={closeAutoClassify} aria-label="Close" className={iconButton}>
                <X className="w-4 h-4" strokeWidth={1.5} />
              </button>
            </div>

            {autoClassifySummary ? (
              <div className="space-y-4">
                <div className="p-4 rounded-lg bg-positive-subtle flex items-start gap-3">
                  <CheckCircle2 className="w-5 h-5 mt-0.5 text-positive shrink-0" strokeWidth={1.5} />
                  <div className="min-w-0">
                    <div className="text-base font-semibold text-positive">Auto-classification complete</div>
                    <div className="mt-1 text-sm text-main break-words">{autoClassifySummary}</div>
                  </div>
                </div>
                <div className="flex justify-end">
                  <button type="button" onClick={closeAutoClassify} className={primaryButton}>
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-base text-sub leading-relaxed">
                  Folio checks every uncategorized transaction against the four-tier engine (rules,
                  history, heuristics, then AI) and assigns categories that meet the threshold
                </p>

                <div className={`pt-4 ${hairline} space-y-3`}>
                  <div className="flex items-center justify-between">
                    <label htmlFor="confirmMinConfidence" className="text-base md:text-sm text-main">
                      Confidence threshold
                    </label>
                    <span className="text-base md:text-sm tabular-nums text-main">
                      {Math.round(autoClassifyMinConfidence * 100)}%
                    </span>
                  </div>
                  <input
                    id="confirmMinConfidence"
                    type="range"
                    min="0.50"
                    max="0.95"
                    step="0.05"
                    value={autoClassifyMinConfidence}
                    onChange={(e) => setAutoClassifyMinConfidence(parseFloat(e.target.value))}
                    className="w-full accent-accent-main cursor-pointer"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="confirmEnableBedrock"
                      checked={autoClassifyEnableBedrock}
                      onChange={(e) => setAutoClassifyEnableBedrock(e.target.checked)}
                      className={checkboxClass}
                    />
                    <label htmlFor="confirmEnableBedrock" className="text-base md:text-sm text-sub cursor-pointer select-none">
                      Use AI for ambiguous items
                    </label>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setAutoClassifyModalOpen(false)}
                    disabled={isAutoClassifying}
                    className={secondaryButton}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmAutoClassify}
                    disabled={isAutoClassifying}
                    className={primaryButton}
                  >
                    {isAutoClassifying ? (
                      <>
                        <div className="w-4 h-4 border-2 border-current/30 border-t-current rounded-full animate-spin" />
                        <span>Classifying…</span>
                      </>
                    ) : (
                      <span>Classify uncategorized</span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
