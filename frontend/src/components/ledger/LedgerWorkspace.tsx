import React, { useState, useEffect, useId, useMemo, useRef } from "react";
import { Plus, Split, Trash2, Layers, Sparkles, Pencil, CheckCircle2, Lock, Link2, Unlink, Paperclip } from "lucide-react";
import type { Account, Category, HouseholdMember, Transaction } from "../../types";
import { api, ApiError, reportError } from "../../services/api";
import { onWriteConflict } from "../../services/notifications";
import { useIsPhone } from "../../hooks/useMediaQuery";
import {
  checkboxClass,
  fieldLabel,
  dangerIconButton,
  hairline,
  inputClass,
  loneText,
  pageStack,
  primaryButton,
  secondaryButton,
  section,
} from "../common/ui";
import { Dialog } from "../common/Dialog";
import { ActionSheet, DetailList } from "../common/ActionSheet";
import { Money } from "../common/Money";
import { NumberField } from "../common/NumberField";
import { DataTable, type Column, type RowAction, type RowId } from "../common/DataTable";
import { Picker, type PickerOption } from "../common/Picker";
import { CategoryChip } from "../common/CategoryChip";
import { MemberName } from "../common/MemberName";
import { ListRow } from "../common/ListRow";
import { ToggleChip } from "../common/FilterChips";
import { formatDate, formatMoney, formatNumber, formatPercent, todayIsoDate } from "../../utils/format";
import { setShownColumns, useShownColumns } from "../../utils/tableColumnsPref";
import { useCanEdit, useSession } from "../../hooks/useSession";
import { attributionLine, getSession, isClosedDate } from "../../utils/session";
import { ClosedYearsModal } from "./ClosedYearsModal";
import { InlineError } from "./InlineError";
import { failureText } from "./failureText";
import { LedgerFilterBar } from "./LedgerFilterBar";
import { accountOptionName } from "../../utils/accounts";
import { TransferDialog } from "./TransferDialog";
import { BulkTagFields } from "../tags/BulkTagFields";
import { RowMarks, receiptsLabel } from "../tags/RowMarks";
import { TagChip } from "../tags/TagChip";
import { TagField } from "../tags/TagField";
import { useTags } from "../tags/useTags";
import { ReceiptsSection } from "../receipts/ReceiptsSection";
import { useLedgerRoute } from "./useLedgerRoute";
import { LedgerTools } from "./LedgerTools";
import { ReconciledConfirm } from "./ReconciledConfirm";
import { ReconciledMark } from "./ReconciledMark";
import { changesStatement } from "./reconciled";
import {
  JOINT,
  NO_FILTERS,
  editStaysInPlace,
  nextSort,
  readFilters,
  readSort,
  sortParams,
  toQuery,
  type SortKey,
} from "./ledgerFilters";

export { editStaysInPlace, type LedgerFilters } from "./ledgerFilters";

/**
 * What a ledger change touched. "transactions" (the default) means balances and
 * analytics may have moved but categories and members did not; "all" (sample
 * data load) means everything should be reloaded.
 */
export type LedgerRefreshScope = "transactions" | "all";

interface LedgerWorkspaceProps {
  /** Open accounts, the ones a transaction can be added to. */
  accounts: Account[];
  /** Closed ones: still named and filterable, never a new choice. */
  closedAccounts?: Account[];
  categories: Category[];
  householdMembers?: HouseholdMember[];
  onDataModified: (scope?: LedgerRefreshScope) => void;
  /** Whether this person can load the sample data here. */
  demoDataAvailable?: boolean;
  /** The server's upload limit; larger pictures are scaled down first. */
  maxUploadMb?: number;
  /** Receipts that are pictures can be made searchable. */
  readsPhotos?: boolean;
}

const PAGE_SIZE = 50;

/** The date part of an ISO timestamp. */
const isoDate = (value?: string | null) => value?.split("T")[0] ?? "";

/** A transaction's date for people to read, in their language. */
const shownDate = (txn: Transaction) => formatDate(txn.transaction_date);

/** Money out or money in: the form takes a positive amount and this choice. */
export type TxnDirection = "expense" | "income";

/** The stored amount for what was typed: spending is negative, income positive. */
export const signedAmount = (amount: number | null, direction: TxnDirection): number => {
  const size = Math.abs(amount ?? 0);
  return direction === "expense" ? -size : size;
};

const segmentButton = (on: boolean) =>
  `min-h-11 md:min-h-9 px-4 rounded-md text-base md:text-sm transition-colors cursor-pointer ${
    on ? "bg-surface text-main font-semibold shadow-sm" : "text-sub hover:text-main"
  }`;

const payeeOf = (txn: Transaction) => txn.normalized_payee || txn.raw_payee;

/** The raw bank descriptor, when it differs from the payee shown. */
const bankTextOf = (txn: Transaction) =>
  txn.normalized_payee && txn.normalized_payee !== txn.raw_payee ? txn.raw_payee : null;

const isSplitTxn = (txn: Transaction) => Boolean(txn.splits && txn.splits.length > 1);

const LockMark: React.FC = () => (
  <span role="img" aria-label="In a closed year" title="In a closed year" className="inline-flex text-sub">
    <Lock size={14} strokeWidth={1.5} aria-hidden="true" />
  </span>
);

export const LedgerWorkspace: React.FC<LedgerWorkspaceProps> = ({
  accounts,
  closedAccounts = [],
  categories,
  householdMembers,
  onDataModified,
  demoDataAvailable = false,
  maxUploadMb = 25,
  readsPhotos = false,
}) => {
  const canEdit = useCanEdit();
  const session = useSession();
  const ids = {
    txnForm: useId(),
    splitForm: useId(),
    txnAccount: useId(),
    txnDate: useId(),
    txnAmount: useId(),
    txnPayee: useId(),
    txnNotes: useId(),
    confidence: useId(),
    useAi: useId(),
  };

  useEffect(() => {
    const previous = document.title;
    document.title = "Ledger · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  // A row can change when you may edit and its year is not closed.
  const isRowLocked = (txn: Transaction) => isClosedDate(txn.transaction_date, session);
  const canEditRow = (txn: Transaction) => canEdit && !isRowLocked(txn);
  const [isClosedYearsOpen, setIsClosedYearsOpen] = useState(false);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  // The address holds the filters and sort; only the page number lives here.
  const route = useLedgerRoute();
  const filters = readFilters(route.params);
  const sort = readSort(route.params);
  const query = toQuery(filters, sort);
  const queryKey = JSON.stringify(query);
  const [page, setPage] = useState(1);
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
  const memberFor = (txn: Transaction): HouseholdMember | undefined =>
    householdMembers?.find((m) => m.id === txn.assigned_member_id);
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
      reportError(err, "Couldn't load the sample ledger. Try again in a moment.");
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

  // New filters or order: back to page 1, and drop a selection that may no
  // longer be on screen. Adjusted during render, so only one request is made.
  const [seenQueryKey, setSeenQueryKey] = useState(queryKey);
  if (queryKey !== seenQueryKey) {
    setSeenQueryKey(queryKey);
    setPage(1);
    setSelectedTxnIds(new Set());
    setIsLoading(true);
  }

  const tagList = useTags();
  const [isMakingTag, setIsMakingTag] = useState(false);
  const [batchAddTags, setBatchAddTags] = useState<string[]>([]);
  const [batchRemoveTags, setBatchRemoveTags] = useState<string[]>([]);
  // A row that can't be edited, opened to look at its receipts.
  const [receiptsTxn, setReceiptsTxn] = useState<Transaction | null>(null);
  const setReceiptCount = (id: string, count: number) =>
    setTransactions((rows) => rows.map((row) => (row.id === id ? { ...row, receipt_count: count } : row)));

  // Link or unlink a transfer.
  const [transferTxn, setTransferTxn] = useState<Transaction | null>(null);

  // Split Modal State
  const [splitModalTxn, setSplitModalTxn] = useState<Transaction | null>(null);
  // Split lines are positive amounts; the transaction's sign is applied on save.
  const [modalSplits, setModalSplits] = useState<Array<{ category_id: string; amount: number | null; memo: string }>>([]);
  const [splitError, setSplitError] = useState<string | null>(null);
  const [isSavingSplits, setIsSavingSplits] = useState(false);

  // Batch Categorize State
  const [batchCategory, setBatchCategory] = useState<string>("");
  const [batchPayee, setBatchPayee] = useState<string>("");
  const [createRuleWithBatch, setCreateRuleWithBatch] = useState(false);
  const [isApplyingBatch, setIsApplyingBatch] = useState(false);

  // Transaction Modal State (Create / Edit)
  const [isTxnModalOpen, setIsTxnModalOpen] = useState(false);
  const [editingTxn, setEditingTxn] = useState<Transaction | null>(null);
  const [txnError, setTxnError] = useState<string | null>(null);
  const [isSavingTxn, setIsSavingTxn] = useState(false);
  // Waiting on "Change anyway" for a reconciled transaction.
  const [askReconciled, setAskReconciled] = useState(false);
  // The question came from the Save button, which gets focus back after it.
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const refocusSave = useRef(false);
  useEffect(() => {
    if (!refocusSave.current || askReconciled || isSavingTxn) return;
    refocusSave.current = false;
    saveButtonRef.current?.focus();
  }, [askReconciled, isSavingTxn]);

  // One save at a time: state updates land after a fast second click.
  const savingRef = useRef(false);
  const runOnce = async (setBusy: (busy: boolean) => void, work: () => Promise<void>) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setBusy(true);
    try {
      await work();
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };

  // Auto-Classify Uncategorized State
  const [autoClassifyModalOpen, setAutoClassifyModalOpen] = useState(false);
  const [autoClassifyMinConfidence, setAutoClassifyMinConfidence] = useState(0.75);
  const [autoClassifyEnableBedrock, setAutoClassifyEnableBedrock] = useState(false);
  const [isAutoClassifying, setIsAutoClassifying] = useState(false);
  const [autoClassifySummary, setAutoClassifySummary] = useState<string | null>(null);
  const [autoClassifyError, setAutoClassifyError] = useState<string | null>(null);

  const handleConfirmAutoClassify = async () => {
    setIsAutoClassifying(true);
    setAutoClassifySummary(null);
    setAutoClassifyError(null);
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
    } catch (err) {
      setAutoClassifyError(failureText("Couldn't classify the transactions.", err));
    } finally {
      setIsAutoClassifying(false);
    }
  };

  const [txnFormData, setTxnFormData] = useState<{
    account_id: string;
    transaction_date: string;
    raw_payee: string;
    normalized_payee: string;
    /** What was typed: never negative; `direction` carries the sign. */
    amount: number | null;
    direction: TxnDirection;
    category_id: string;
    notes: string;
    assigned_member_id: string;
    tag_ids: string[];
  }>({
    account_id: accounts[0]?.id || "",
    transaction_date: todayIsoDate(),
    raw_payee: "",
    normalized_payee: "",
    amount: null,
    direction: "expense",
    category_id: "",
    notes: "",
    assigned_member_id: "",
    tag_ids: [],
  });

  const handleOpenCreateTxn = () => {
    setEditingTxn(null);
    setTxnFormData({
      account_id: accounts[0]?.id || "",
      transaction_date: todayIsoDate(),
      raw_payee: "",
      normalized_payee: "",
      amount: null,
      direction: "expense",
      category_id: "",
      notes: "",
      // New entries are yours, when you have linked yourself to a member.
      assigned_member_id: getSession().me?.member_id ?? "",
      tag_ids: [],
    });
    setTxnError(null);
    setIsTxnModalOpen(true);
  };

  const handleOpenEditTxn = (txn: Transaction) => {
    setEditingTxn(txn);
    setTxnFormData({
      account_id: txn.account_id,
      transaction_date: txn.transaction_date ? isoDate(txn.transaction_date) : todayIsoDate(),
      raw_payee: txn.raw_payee,
      normalized_payee: txn.normalized_payee || "",
      amount: Math.abs(txn.amount),
      direction: txn.amount < 0 ? "expense" : "income",
      category_id: txn.splits?.[0]?.category_id || "",
      notes: txn.notes || "",
      assigned_member_id: txn.assigned_member_id || "",
      tag_ids: (txn.tags ?? []).map((t) => t.id),
    });
    setTxnError(null);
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
        ...query,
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
      setLoadError(failureText("Couldn't load your transactions.", err));
    } finally {
      if (loadControllerRef.current === controller) {
        loadControllerRef.current = null;
        setIsLoading(false);
      }
    }
  };

  // The ref keeps timers and conflict handlers on the latest filters.
  const loadTransactionsRef = useRef(loadTransactions);
  loadTransactionsRef.current = loadTransactions;
  useEffect(() => {
    // A tick later, so changes made together become one request.
    const handle = window.setTimeout(() => void loadTransactionsRef.current(), 0);
    return () => {
      window.clearTimeout(handle);
      // The filters changed: the in-flight response is already stale.
      loadControllerRef.current?.abort();
    };
  }, [queryKey, page]);

  // Reload after a write conflict (the server has the newer data) and abort any
  // in-flight request on unmount. The ref keeps the handler on the latest filters.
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
    if (!editStaysInPlace(before, after, filters, sort) || !transactions.some((t) => t.id === before.id)) {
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
    } catch (err) {
      reportError(err, `Couldn't change the category of ${payeeOf(txn)}. Try again in a moment.`);
    }
  };

  const canApplyBatch = Boolean(batchCategory) || batchAddTags.length > 0 || batchRemoveTags.length > 0;

  const handleExecuteBatchCategorize = () => {
    if (!canApplyBatch) return;
    return runOnce(setIsApplyingBatch, async () => {
      try {
        await api.batchCategorize({
          transaction_ids: Array.from(selectedTxnIds),
          category_id: batchCategory || undefined,
          add_tag_ids: batchAddTags.length ? batchAddTags : undefined,
          remove_tag_ids: batchRemoveTags.length ? batchRemoveTags : undefined,
          normalized_payee: batchPayee || undefined,
          // A rule files a payee under a category, so it needs one.
          create_rule: Boolean(batchCategory) && createRuleWithBatch,
        });
        setBatchAddTags([]);
        setBatchRemoveTags([]);
        setSelectedTxnIds(new Set());
        setBatchCategory("");
        setBatchPayee("");
        setCreateRuleWithBatch(false);
        loadTransactions();
        onDataModified();
      } catch (err) {
        reportError(err, "Couldn't change the selected transactions. Try again in a moment.");
      }
    });
  };

  const handleOpenSplitModal = (txn: Transaction) => {
    setSplitModalTxn(txn);
    setSplitError(null);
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

  const handleSaveSplits = (e?: React.FormEvent) => {
    e?.preventDefault();
    const txn = splitModalTxn;
    if (!txn) return;
    // Lines are entered as positive amounts and take the transaction's sign,
    // so they always add up to the signed amount.
    const totalSplit = modalSplits.reduce((acc, s) => acc + Math.abs(Number(s.amount) || 0), 0);
    const expected = Math.abs(txn.amount);

    if (Math.abs(totalSplit - expected) > 0.009) {
      setSplitError(
        `The splits add up to ${formatMoney(totalSplit)}, but the transaction is ${formatMoney(expected)}. Make them match to save.`
      );
      return;
    }

    return runOnce(setIsSavingSplits, async () => {
      setSplitError(null);
      try {
        const direction: TxnDirection = txn.amount < 0 ? "expense" : "income";
        const updated = await api.updateTransaction(txn.id, {
          splits: modalSplits.map((s) => ({
            // An uncategorized line is null; the server refuses an empty id.
            category_id: s.category_id || null,
            amount: signedAmount(s.amount, direction),
            memo: s.memo || undefined,
          })),
        });
        setSplitModalTxn(null);
        applyEditedRow(txn, updated);
        onDataModified();
      } catch (err) {
        setSplitError(failureText("Couldn't save the splits.", err));
      }
    });
  };

  const askAboutStatement = () => {
    refocusSave.current = true;
    setAskReconciled(true);
  };

  const handleSaveTransaction = (e: React.FormEvent) => {
    e.preventDefault();
    const knownReconciled =
      editingTxn &&
      !moneyLocked &&
      changesStatement(editingTxn, {
        account_id: txnFormData.account_id,
        transaction_date: txnFormData.transaction_date,
        amount: signedAmount(txnFormData.amount, txnFormData.direction),
      });
    if (knownReconciled) return askAboutStatement();
    return runOnce(setIsSavingTxn, () => saveTransaction(false));
  };

  const confirmStatementChange = () => {
    setAskReconciled(false);
    return runOnce(setIsSavingTxn, () => saveTransaction(true));
  };

  // A closed account stays at zero, so its transactions keep their money as is.
  const closedTxnAccount = editingTxn ? closedAccounts.find((a) => a.id === editingTxn.account_id) : undefined;
  const moneyLocked = closedTxnAccount !== undefined;
  const closedHintId = useId();

  const saveTransaction = async (confirmed: boolean) => {
    setTxnError(null);
    const amount = signedAmount(txnFormData.amount, txnFormData.direction);
    try {
      if (editingTxn) {
        // Splits are sent only when the category changed (clearing it included).
        // Otherwise the server keeps them, carrying a single split along to a
        // new amount; a split transaction needs the Split dialog for that.
        const categoryChanged = txnFormData.category_id !== (editingTxn.splits?.[0]?.category_id || "");
        // Expense switched to income (or back) at the same size: the split
        // lines follow the new sign so they still add up.
        const onlySignFlipped =
          isSplitTxn(editingTxn) && amount !== editingTxn.amount && Math.abs(amount + editingTxn.amount) < 0.005;
        const before = (editingTxn.tags ?? []).map((t) => t.id);
        const tagsChanged =
          before.length !== txnFormData.tag_ids.length || txnFormData.tag_ids.some((id) => !before.includes(id));
        const updated = await api.updateTransaction(editingTxn.id, {
          // Left out when untouched, so someone else's tagging isn't undone.
          ...(tagsChanged ? { tag_ids: txnFormData.tag_ids } : {}),
          ...(confirmed ? { confirm_reconciled: true } : {}),
          ...(moneyLocked
            ? {}
            : { account_id: txnFormData.account_id, transaction_date: txnFormData.transaction_date, amount }),
          raw_payee: txnFormData.raw_payee,
          normalized_payee: txnFormData.normalized_payee || txnFormData.raw_payee,
          notes: txnFormData.notes || null,
          assigned_member_id: txnFormData.assigned_member_id || null,
          splits: categoryChanged
            ? [{ category_id: txnFormData.category_id || null, amount }]
            : onlySignFlipped
              ? editingTxn.splits.map((s) => ({
                  category_id: s.category_id || null,
                  amount: signedAmount(s.amount, txnFormData.direction),
                  memo: s.memo || undefined,
                }))
              : undefined,
        });
        applyEditedRow(editingTxn, updated);
      } else {
        await api.createTransaction({
          account_id: txnFormData.account_id,
          transaction_date: txnFormData.transaction_date,
          raw_payee: txnFormData.raw_payee,
          normalized_payee: txnFormData.normalized_payee || txnFormData.raw_payee,
          amount,
          notes: txnFormData.notes || null,
          assigned_member_id: txnFormData.assigned_member_id || undefined,
          splits: txnFormData.category_id ? [{ category_id: txnFormData.category_id, amount }] : [],
          ...(txnFormData.tag_ids.length ? { tag_ids: txnFormData.tag_ids } : {}),
        });
        loadTransactions();
      }
      setIsTxnModalOpen(false);
      onDataModified();
    } catch (err) {
      if (!confirmed && err instanceof ApiError && err.code === "reconciled") return askAboutStatement();
      setTxnError(failureText("Couldn't save the transaction.", err));
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  const hasNoFilters = !Object.values(filters).some(Boolean);
  const isLedgerEmpty = totalCount === 0 && hasNoFilters;

  const spinner = (
    <div className="animate-spin rounded-full h-5 w-5 border-2 border-subtle border-t-[var(--accent-primary)] mx-auto mb-3"></div>
  );

  const closeAutoClassify = () => {
    setAutoClassifyModalOpen(false);
    setAutoClassifySummary(null);
    setAutoClassifyError(null);
  };

  /* ---------- Table ---------- */

  const accountName = (txn: Transaction) =>
    [...accounts, ...closedAccounts].find((a) => a.id === txn.account_id)?.name || "Account";

  const renderCategoryCell = (txn: Transaction) => (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
      {isSplitTxn(txn) ? (
        <button
          type="button"
          onClick={() => handleOpenSplitModal(txn)}
          aria-label={`${txn.splits.length} splits for ${payeeOf(txn)}`}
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
    </span>
  );

  const columns: Column<Transaction>[] = [
    {
      key: "date",
      label: "Date",
      nowrap: true,
      sortable: true,
      render: (txn) => (
        <span className="inline-flex items-center gap-1.5 tabular-nums text-sub">
          {shownDate(txn)}
          {isRowLocked(txn) ? <LockMark /> : null}
        </span>
      ),
    },
    {
      key: "account",
      label: "Account",
      priority: 3,
      render: (txn) => <span className="text-sub">{accountName(txn)}</span>,
    },
    {
      key: "payee",
      label: "Payee",
      sortable: true,
      render: (txn, shown) => {
        const bank = shown.bank ? bankTextOf(txn) : null;
        return (
          <span className="flex flex-col">
            <span className="text-main break-words">
              {payeeOf(txn)}
              {txn.status === "RECONCILED" ? (
                <>
                  {" "}
                  <ReconciledMark />
                </>
              ) : null}
            </span>
            {bank ? <span className="font-mono text-sm text-muted break-words">{bank}</span> : null}
            <RowMarks txn={txn} className="mt-1" />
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
      sortable: true,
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
    {
      // One action for both, so the button (and focus) survives the change.
      icon: Link2,
      iconFor: (txn) => (txn.transfer_transaction_id ? Unlink : Link2),
      label: (txn) =>
        txn.transfer_transaction_id ? `Unlink transfer for ${payeeOf(txn)}` : `Link ${payeeOf(txn)} as a transfer`,
      onSelect: setTransferTxn,
      hidden: (txn) => !canEditRow(txn),
    },
    {
      icon: Paperclip,
      label: (txn) => `View receipts for ${payeeOf(txn)}`,
      onSelect: setReceiptsTxn,
      // Rows that can be edited show them in the edit dialog.
      hidden: (txn) => canEditRow(txn) || !txn.receipt_count,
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
      <button
        type="button"
        onClick={handleExecuteBatchCategorize}
        disabled={!canApplyBatch || isApplyingBatch || isMakingTag}
        className={primaryButton}
      >
        {isApplyingBatch ? "Saving…" : "Apply"}
      </button>
      <BulkTagFields
        list={tagList}
        add={batchAddTags}
        onAddChange={setBatchAddTags}
        remove={batchRemoveTags}
        onRemoveChange={setBatchRemoveTags}
        onBusyChange={setIsMakingTag}
      />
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
        {demoDataAvailable
          ? "Load Canadian household sample entries to try auto-classification, budget tracking and cash flow forecasting"
          : "Import a statement or add a transaction to get started"}
      </div>
      {demoDataAvailable && (
        <button type="button" onClick={handleSeedLedger} disabled={isSeedingDemo} className={`mt-4 ${primaryButton}`}>
          {isSeedingDemo ? "Loading sample…" : "Load Canadian sample ledger"}
        </button>
      )}
    </div>
  ) : (
    <span className="inline-flex flex-col items-center gap-3">
      <span className={loneText}>No transactions match these filters</span>
      {!hasNoFilters && (
        <button type="button" onClick={() => route.commit(NO_FILTERS)} className={secondaryButton}>
          Clear filters
        </button>
      )}
    </span>
  );

  // A reload (page, filter, search) keeps the current rows on screen, dimmed,
  // until the new ones arrive, so the table never collapses and regrows.
  const rows = transactions;
  const isRefreshing = isLoading && rows.length > 0;

  return (
    <div className={`max-w-7xl mx-auto ${pageStack}`}>
      <div className="flex flex-col gap-6">
      <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main break-words">Ledger</h1>
      {loadError && (
        <div role="alert" className="px-4 py-3 rounded-lg bg-negative-subtle text-base text-negative flex flex-wrap items-center justify-between gap-3">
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
        <LedgerFilterBar
          filters={filters}
          sort={sort}
          route={route}
          accounts={accounts}
          closedAccounts={closedAccounts}
          categoryOptions={categoryOptions.filter((o) => o.value)}
          householdMembers={householdMembers}
          tags={tagList.tags}
        />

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

      <LedgerTools
        route={route}
        total={totalCount}
        isLoading={isLoading}
        canReconcile={canEdit}
        accountId={accounts.find((a) => a.id === filters.accountId)?.id}
      />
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
                      meta={[shownDate(txn)]}
                      category={isSplitTxn(txn) ? undefined : categoryOf(txn)}
                      member={member ?? undefined}
                      extra={
                        <>
                          {isSplitTxn(txn) ? <span>{txn.splits.length} splits</span> : null}
                          {isRowLocked(txn) ? <LockMark /> : null}
                          {txn.status === "RECONCILED" ? <ReconciledMark /> : null}
                          <RowMarks txn={txn} />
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
                            aria-label={`Select ${payeeOf(txn)}, ${shownDate(txn)}`}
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
            rowLabel={(txn) => `Select ${payeeOf(txn)}, ${shownDate(txn)}`}
            rowActions={rowActions}
            toListRow={(txn, shown) => {
              const member = memberFor(txn);
              return {
                title: payeeOf(txn),
                amount: txn.amount,
                signed: true,
                meta: [shownDate(txn)],
                category: shown.category && !isSplitTxn(txn) ? categoryOf(txn) : undefined,
                member: shown.member && member ? member : undefined,
                extra: (
                  <>
                    {shown.category && isSplitTxn(txn) ? <span>{txn.splits.length} splits</span> : null}
                    {isRowLocked(txn) ? <LockMark /> : null}
                    {txn.status === "RECONCILED" ? <ReconciledMark /> : null}
                    <RowMarks txn={txn} />
                  </>
                ),
                onClick: canEditRow(txn)
                  ? () => handleOpenEditTxn(txn)
                  : txn.receipt_count
                    ? () => setReceiptsTxn(txn)
                    : undefined,
              };
            }}
            emptyMessage={emptyState}
            sortKey={sort.key}
            sortDirection={sort.order}
            onSortChange={(key) => route.commit(sortParams(nextSort(sort, key as SortKey)))}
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

      {/* Split transaction dialog */}
      {splitModalTxn && (
        <Dialog
          title="Split transaction"
          description={
            <>
              {payeeOf(splitModalTxn)} · {splitModalTxn.amount < 0 ? "Expense" : "Income"} of{" "}
              <Money value={Math.abs(splitModalTxn.amount)} tone="plain" />
            </>
          }
          onClose={() => setSplitModalTxn(null)}
          dismissOnBackdrop={false}
          footer={
            <>
              <div className="mr-auto text-base md:text-sm text-sub">
                Split total{" "}
                <Money
                  value={modalSplits.reduce((sum, s) => sum + Math.abs(Number(s.amount) || 0), 0)}
                  tone="plain"
                />
              </div>
              <button type="button" onClick={() => setSplitModalTxn(null)} className={secondaryButton}>
                Cancel
              </button>
              <button type="submit" form={ids.splitForm} disabled={isSavingSplits} className={primaryButton}>
                {isSavingSplits ? "Saving…" : "Save splits"}
              </button>
            </>
          }
        >
          <form id={ids.splitForm} onSubmit={handleSaveSplits} className="space-y-3">
            <p className="text-sm text-sub">
              Enter each part as a positive amount; together they make up the{" "}
              {splitModalTxn.amount < 0 ? "expense" : "income"}.
            </p>
            {modalSplits.map((split, idx) => (
              <div key={idx} className="flex flex-wrap items-center gap-2">
                <Picker
                  className="flex-1 basis-40 min-w-0"
                  variant="inline"
                  ariaLabel={`Category for split ${idx + 1}`}
                  options={categoryOptions}
                  value={split.category_id}
                  onChange={(val) => {
                    setModalSplits((prev) => prev.map((s, i) => (i === idx ? { ...s, category_id: val } : s)));
                  }}
                />

                <NumberField
                  step="0.01"
                  min="0"
                  placeholder="0.00"
                  aria-label={`Amount for split ${idx + 1}`}
                  value={split.amount}
                  onValueChange={(val) => {
                    const size = val === null ? null : Math.abs(val);
                    setModalSplits((prev) => prev.map((s, i) => (i === idx ? { ...s, amount: size } : s)));
                  }}
                  className={`w-28 shrink-0 tabular-nums text-right ${inputClass}`}
                />

                {modalSplits.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalSplits(modalSplits.filter((_, i) => i !== idx));
                    }}
                    aria-label={`Remove split ${idx + 1}${
                      split.category_id ? ` (${categoryById.get(split.category_id)?.name ?? "category"})` : ""
                    }`}
                    className={dangerIconButton}
                  >
                    <Trash2 className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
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
              <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add split
            </button>
            <InlineError message={splitError} />
          </form>
        </Dialog>
      )}

      {isTxnModalOpen && askReconciled && (
        <ReconciledConfirm onKeep={() => setAskReconciled(false)} onChange={confirmStatementChange} />
      )}

      {/* Transaction create / edit dialog */}
      {isTxnModalOpen && (
        <Dialog
          title={editingTxn ? "Edit transaction" : "Add transaction"}
          description={editingTxn ? attributionLine(editingTxn.created_by, editingTxn.updated_by) || undefined : undefined}
          onClose={() => setIsTxnModalOpen(false)}
          dismissOnBackdrop={false}
          footer={
            <>
              <button type="button" onClick={() => setIsTxnModalOpen(false)} className={secondaryButton}>
                Cancel
              </button>
              <button ref={saveButtonRef} type="submit" form={ids.txnForm} disabled={isSavingTxn || isMakingTag} className={primaryButton}>
                {isSavingTxn ? "Saving…" : editingTxn ? "Save changes" : "Save transaction"}
              </button>
            </>
          }
        >
          <form id={ids.txnForm} onSubmit={handleSaveTransaction} className="space-y-4">
            <div>
              <label htmlFor={ids.txnAccount} className={fieldLabel}>
                Account
              </label>
              <select
                id={ids.txnAccount}
                value={txnFormData.account_id}
                onChange={(e) => setTxnFormData({ ...txnFormData, account_id: e.target.value })}
                className={`w-full ${inputClass}`}
                required
                disabled={moneyLocked}
                aria-describedby={moneyLocked ? closedHintId : undefined}
              >
                {(closedTxnAccount ? [closedTxnAccount] : accounts).map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountOptionName(a)} ({a.institution})
                  </option>
                ))}
              </select>
              {moneyLocked && (
                <p id={closedHintId} className="mt-1.5 text-sm text-sub break-words">
                  This account is closed, so its amount, date and account can’t change. Reopen it first.
                </p>
              )}
            </div>

            <div>
              <label htmlFor={ids.txnAmount} className={fieldLabel}>
                Amount
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Expense or income"
                  className="inline-flex gap-1 p-1 rounded-lg bg-surface-subtle"
                >
                  {(["expense", "income"] as const).map((direction) => (
                    <button
                      key={direction}
                      type="button"
                      aria-pressed={txnFormData.direction === direction}
                      disabled={moneyLocked}
                      onClick={() => setTxnFormData({ ...txnFormData, direction })}
                      className={segmentButton(txnFormData.direction === direction)}
                    >
                      {direction === "expense" ? "Expense" : "Income"}
                    </button>
                  ))}
                </div>
                <NumberField
                  id={ids.txnAmount}
                  step="0.01"
                  min="0"
                  placeholder="0.00"
                  value={txnFormData.amount}
                  onValueChange={(v) =>
                    // A minus typed on a keyboard means spending: keep the size, mark it an expense.
                    setTxnFormData({
                      ...txnFormData,
                      amount: v === null ? null : Math.abs(v),
                      direction: v !== null && v < 0 ? "expense" : txnFormData.direction,
                    })
                  }
                  className={`flex-1 basis-28 min-w-0 tabular-nums ${inputClass} disabled:opacity-60`}
                  required
                  disabled={moneyLocked}
                />
              </div>
            </div>

            <div>
              <label htmlFor={ids.txnDate} className={fieldLabel}>
                Date
              </label>
              <input
                id={ids.txnDate}
                type="date"
                value={txnFormData.transaction_date}
                onChange={(e) => setTxnFormData({ ...txnFormData, transaction_date: e.target.value })}
                className={`w-full ${inputClass} disabled:opacity-60`}
                required
                disabled={moneyLocked}
              />
            </div>

            <div>
              <label htmlFor={ids.txnPayee} className={fieldLabel}>
                Payee
              </label>
              <input
                id={ids.txnPayee}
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
              <label htmlFor={ids.txnNotes} className={fieldLabel}>
                Notes (optional)
              </label>
              <input
                id={ids.txnNotes}
                type="text"
                placeholder="Memo"
                value={txnFormData.notes}
                onChange={(e) => setTxnFormData({ ...txnFormData, notes: e.target.value })}
                className={`w-full ${inputClass}`}
              />
            </div>

            <TagField
              label="Tags"
              list={tagList}
              value={txnFormData.tag_ids}
              // From the latest form: a new tag arrives after other fields may have changed.
              onChange={(change) => setTxnFormData((data) => ({ ...data, tag_ids: change(data.tag_ids) }))}
              known={editingTxn?.tags}
              canCreate
              onBusyChange={setIsMakingTag}
            />

            <InlineError message={txnError} />
          </form>
          <div className={`mt-6 pt-4 ${hairline}`}>
            {editingTxn ? (
              <ReceiptsSection
                transactionId={editingTxn.id}
                maxUploadMb={maxUploadMb}
                onCountChange={setReceiptCount}
                readsPhotos={readsPhotos}
                amount={editingTxn.amount}
                currency={editingTxn.currency}
                category={
                  canEditRow(editingTxn) && !isSplitTxn(editingTxn) && !editingTxn.splits?.[0]?.category_id
                    ? {
                        categoryId: txnFormData.category_id,
                        onUse: (category_id) => setTxnFormData((data) => ({ ...data, category_id })),
                      }
                    : undefined
                }
              />
            ) : (
              <p className="text-sm text-sub">You can add receipts once the transaction is saved.</p>
            )}
          </div>
        </Dialog>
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
                  {
                    label: sheetTxn.transfer_transaction_id ? "Unlink transfer" : "Link as transfer",
                    icon: sheetTxn.transfer_transaction_id ? Unlink : Link2,
                    onSelect: () => setTransferTxn(sheetTxn),
                  },
                ]
              : []
          }
        >
          <DetailList
            items={[
              ["Amount", <Money key="amount" value={sheetTxn.amount} signed />],
              ["Date", <span key="date" className="tabular-nums">{shownDate(sheetTxn)}</span>],
              ["Account", accountName(sheetTxn)],
              ["Person", sheetMember ? <MemberName member={sheetMember} /> : JOINT],
              !!sheetTxn.notes && ["Notes", sheetTxn.notes],
              !!sheetTxn.tags?.length && [
                "Tags",
                <span key="tags" className="flex flex-wrap justify-end gap-1">
                  {sheetTxn.tags.map((tag) => (
                    <TagChip key={tag.id} tag={tag} />
                  ))}
                </span>,
              ],
              !!sheetTxn.receipt_count && ["Receipts", receiptsLabel(sheetTxn.receipt_count)],
              isSplitTxn(sheetTxn) && [
                "Splits",
                <span key="splits" className="block space-y-1">
                  {sheetTxn.splits.map((sp, i) => (
                    <span key={i} className="flex flex-wrap items-center gap-2">
                      <CategoryChip category={(sp.category_id && categoryById.get(sp.category_id)) || null} />
                      <Money value={sp.amount} />
                    </span>
                  ))}
                </span>,
              ],
              !!sheetTxn.transfer_transaction_id && ["Transfer", "Linked to another account"],
              sheetTxn.status === "RECONCILED" && ["Statement", "Reconciled"],
              isRowLocked(sheetTxn) && ["Status", "In a closed year"],
            ]}
          />
          {!canEditRow(sheetTxn) && !!sheetTxn.receipt_count && (
            <div className="mt-4">
              <ReceiptsSection
                transactionId={sheetTxn.id}
                maxUploadMb={maxUploadMb}
                amount={sheetTxn.amount}
                currency={sheetTxn.currency}
                readOnly
              />
            </div>
          )}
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
            </div>
          )}
        </ActionSheet>
      )}

      {receiptsTxn && (
        <Dialog title={payeeOf(receiptsTxn)} onClose={() => setReceiptsTxn(null)}>
          <ReceiptsSection
            transactionId={receiptsTxn.id}
            maxUploadMb={maxUploadMb}
            amount={receiptsTxn.amount}
            currency={receiptsTxn.currency}
            readOnly
          />
        </Dialog>
      )}

      {transferTxn && (
        <TransferDialog
          txn={transferTxn}
          accountName={accountName}
          onClose={() => setTransferTxn(null)}
          onDone={() => {
            setTransferTxn(null);
            // The filters may have changed since this render.
            void loadTransactionsRef.current();
            onDataModified();
          }}
        />
      )}

      {isClosedYearsOpen && (
        <ClosedYearsModal onClose={() => setIsClosedYearsOpen(false)} onChanged={() => onDataModified("all")} />
      )}

      {/* Auto-classify uncategorized confirmation */}
      {autoClassifyModalOpen && (
        <Dialog
          title="Auto-classify uncategorized"
          onClose={closeAutoClassify}
          footer={
            autoClassifySummary ? (
              <button type="button" onClick={closeAutoClassify} className={primaryButton}>
                Done
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={closeAutoClassify}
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
                      <span
                        aria-hidden="true"
                        className="w-4 h-4 border-2 border-current/30 border-t-current rounded-full animate-spin"
                      />
                      <span>Classifying…</span>
                    </>
                  ) : (
                    <span>Classify uncategorized</span>
                  )}
                </button>
              </>
            )
          }
        >
          {autoClassifySummary ? (
            <div role="status" className="p-4 rounded-lg bg-positive-subtle flex items-start gap-3">
              <CheckCircle2 className="w-5 h-5 mt-0.5 text-positive shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <div className="min-w-0">
                <div className="text-base font-semibold text-positive">Auto-classification complete</div>
                <div className="mt-1 text-sm text-main break-words">{autoClassifySummary}</div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-base text-sub leading-relaxed">
                Folio checks every uncategorized transaction against the four-tier engine (rules, history,
                heuristics, then AI) and assigns categories that meet the threshold
              </p>

              <div className={`pt-4 ${hairline} space-y-3`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={ids.confidence} className="text-base md:text-sm text-main">
                    Confidence threshold
                  </label>
                  <span className="text-base md:text-sm tabular-nums text-main" aria-hidden="true">
                    {formatPercent(Math.round(autoClassifyMinConfidence * 100))}
                  </span>
                </div>
                <input
                  id={ids.confidence}
                  type="range"
                  min="0.50"
                  max="0.95"
                  step="0.05"
                  value={autoClassifyMinConfidence}
                  aria-valuetext={formatPercent(Math.round(autoClassifyMinConfidence * 100))}
                  onChange={(e) => setAutoClassifyMinConfidence(parseFloat(e.target.value))}
                  className="w-full accent-accent-main cursor-pointer"
                />
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id={ids.useAi}
                    checked={autoClassifyEnableBedrock}
                    onChange={(e) => setAutoClassifyEnableBedrock(e.target.checked)}
                    className={checkboxClass}
                  />
                  <label htmlFor={ids.useAi} className="text-base md:text-sm text-sub cursor-pointer select-none">
                    Use AI for ambiguous items
                  </label>
                </div>
              </div>
              <InlineError message={autoClassifyError} />
            </div>
          )}
        </Dialog>
      )}
    </div>
  );
};
