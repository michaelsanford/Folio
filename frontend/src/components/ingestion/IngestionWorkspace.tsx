import React, { useState, useRef, useMemo, useEffect, useId } from "react";
import {
  UploadCloud,
  FileText,
  CheckCircle2,
  ArrowRight,
  RefreshCw,
  AlertCircle,
} from "lucide-react";
import type {
  Account,
  Category,
  IngestionAccountResolution,
  IngestionPreviewResponse,
  ParsedTransactionItem,
} from "../../types";
import { api, ApiError, errorMessage } from "../../services/api";
import { Money } from "../common/Money";
import { HoldingsImportReview } from "./HoldingsImportReview";
import { Picker, type PickerOption } from "../common/Picker";
import { formatDate, formatMoney } from "../../utils/format";
import {
  type AccountResolutionDraft,
  DestinationSelect,
  DiscardPrompt,
  NewAccountFields,
} from "./AccountDraftFields";
import {
  checkboxClass,
  chipTab,
  inputClass,
  pageStack,
  primaryButton,
  secondaryButton,
  section,
  sectionHeader,
  sectionTitle,
} from "../common/ui";

// Width is set where it is used.
const selectClass = inputClass.replace("w-full ", "");
const chip = "inline-flex items-center rounded-md px-2 py-0.5 text-sm";

interface IngestionWorkspaceProps {
  accounts: Account[];
  categories: Category[];
  onCommitSuccess: () => void;
  /** Largest upload the server accepts, from the bootstrap limits (5 MB on AWS). */
  maxUploadMb?: number;
}

/** Backend default when the server has not reported its limit. */
export const DEFAULT_MAX_UPLOAD_MB = 25;

const formatMegabytes = (bytes: number) => {
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
};

const fileTooLargeMessage = (fileName: string, maxUploadMb: number, size?: number) =>
  `${fileName}${size !== undefined ? ` is ${formatMegabytes(size)}, which` : ""} is over the ${maxUploadMb} MB upload limit. ` +
  "Export a shorter date range or split the statement into smaller files, then try again.";

/** The lead sentence plus the reason, unless the API layer already showed it. */
const failure = (lead: string, err: unknown) =>
  err instanceof ApiError && err.reported ? lead : `${lead} ${errorMessage(err)}`.trim();

/** A touch screen has no drag and drop to speak of: say "Choose". */
const usePrimaryTouch = (): boolean => {
  const query = "(pointer: coarse)";
  const read = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [coarse, setCoarse] = useState(read);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    const onChange = () => setCoarse(mql.matches);
    onChange();
    mql.addEventListener?.("change", onChange);
    return () => mql.removeEventListener?.("change", onChange);
  }, []);
  return coarse;
};

function makeRowKey(item: ParsedTransactionItem, idx: number): string {
  return `${item.import_hash}::${idx}`;
}

const GENERIC_BANK_PAYEES = new Set([
  "MISC PAYMENT",
  "MISCELLANEOUS PAYMENT",
  "PAYMENT",
  "PAIEMENT",
  "ONLINE PAYMENT",
  "BILL PAYMENT",
  "BILL PMT",
  "SCHEDULED PAYMENT",
  "TRANSFER",
  "TRANSFERT",
  "VIREMENT",
  "EMAIL TRFS",
  "E-TRANSFER",
  "INTERAC E-TRANSFER",
  "DEPOSIT",
  "DEPOT",
  "DÉPÔT",
  "WITHDRAWAL",
  "RETRAIT",
  "CASH WITHDRAWAL",
  "LOAN",
  "LOAN PMT",
  "LOAN PAYMENT",
  "MORTGAGE",
  "INTEREST PAYMENT",
  "DEBIT",
  "CREDIT",
  "PURCHASE",
  "POS PURCHASE",
  "C-IDP PURCHASE",
  "IDP PURCHASE",
  "BR TO BR",
  "CHEQUE",
  "CHECK",
  "ATM",
  "ABM",
]);

const GENERIC_BANK_PAYEE_PREFIXES = [
  "WWW TRF",
  "WWW TFR",
  "WWW TRANSFER",
  "WWW PMT",
  "BR TO BR",
  "C-IDP PURCHASE",
  "IDP PURCHASE",
  "EMAIL TRF",
  "E-TRANSFER",
];

function isGenericPayee(rawPayee: string | null | undefined): boolean {
  const collapsed = (rawPayee || "").replace(/\s+/g, " ").trim().toUpperCase();
  if (!collapsed) return true;
  const stripped = collapsed
    .replace(/(?:\s*#\s*\d+|\s*-\s*\d+|\s+\d{3,})+$/g, "")
    .replace(/^[\s-]+|[\s-]+$/g, "");
  if (!stripped || GENERIC_BANK_PAYEES.has(collapsed) || GENERIC_BANK_PAYEES.has(stripped)) {
    return true;
  }
  return GENERIC_BANK_PAYEE_PREFIXES.some(
    (prefix) => collapsed.startsWith(prefix) || stripped.startsWith(prefix)
  );
}

function resolveCategoryId(
  suggestedId: string | null | undefined,
  suggestedName: string | null | undefined,
  categories: Category[]
): string {
  if (suggestedId && categories.some((c) => c.id === suggestedId)) {
    return suggestedId;
  }
  if (suggestedName) {
    const targetName = suggestedName.trim().toLowerCase();
    const matched = categories.find((c) => c.name.trim().toLowerCase() === targetName);
    if (matched) {
      return matched.id;
    }
  }
  return suggestedId || "";
}

/**
 * The category choices for a row: Uncategorized, then every category. A
 * suggestion the household's categories don't know is kept as its own option,
 * so the row still shows what the statement suggested.
 */
function categoryOptions(
  assignedCat: string,
  item: ParsedTransactionItem,
  categories: Category[]
): PickerOption[] {
  const options: PickerOption[] = [
    { value: "", category: null },
    ...categories.map((c) => ({ value: c.id, category: c })),
  ];
  if (assignedCat && !categories.some((c) => c.id === assignedCat) && item.suggested_category_name) {
    options.splice(1, 0, {
      value: assignedCat,
      category: { name: item.suggested_category_name, color: item.suggested_category_color },
    });
  }
  return options;
}

function getEffectiveCategory(
  rowKey: string,
  item: ParsedTransactionItem,
  rowCategories: Record<string, string>,
  categories: Category[]
): string {
  if (Object.prototype.hasOwnProperty.call(rowCategories, rowKey)) {
    const val = rowCategories[rowKey] ?? "";
    if (!val) return "";
    if (categories.some((c) => c.id === val)) {
      return val;
    }
    return resolveCategoryId(val, item.suggested_category_name, categories);
  }
  return resolveCategoryId(item.suggested_category_id, item.suggested_category_name, categories);
}

export const IngestionWorkspace: React.FC<IngestionWorkspaceProps> = ({
  accounts,
  categories,
  onCommitSuccess,
  maxUploadMb = DEFAULT_MAX_UPLOAD_MB,
}) => {
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [preview, setPreview] = useState<IngestionPreviewResponse | null>(null);
  const [selectedRowKeys, setSelectedRowKeys] = useState<Set<string>>(new Set());
  const [rowCategories, setRowCategories] = useState<Record<string, string>>({});
  const [accountResolutions, setAccountResolutions] = useState<
    Record<string, AccountResolutionDraft>
  >({});
  const [activeAccountFilter, setActiveAccountFilter] = useState<string>("ALL");
  const [autoDetectTransfers, setAutoDetectTransfers] = useState<boolean>(true);
  const [propagationNote, setPropagationNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const dropTitleId = useId();
  const dropHelpId = useId();
  const isTouch = usePrimaryTouch();
  // Anything in the review changed by hand: ask before throwing it away.
  const [isEdited, setIsEdited] = useState(false);
  const [askDiscard, setAskDiscard] = useState(false);

  useEffect(() => {
    const previous = document.title;
    document.title = "Import · Folio";
    return () => {
      document.title = previous;
    };
  }, []);

  const closeReview = () => {
    setPreview(null);
    setError(null);
    setPropagationNote(null);
    setIsEdited(false);
    setAskDiscard(false);
  };
  const requestCancel = () => (isEdited ? setAskDiscard(true) : closeReview());

  const activeAccount = accounts.find((a) => a.id === selectedAccountId);
  const detectedAccounts = preview?.detected_accounts ?? [];

  const indexedItems = useMemo(() => {
    if (!preview) return [];
    return preview.items.map((item, idx) => ({
      item,
      idx,
      rowKey: makeRowKey(item, idx),
    }));
  }, [preview]);

  const visibleItems = useMemo(() => {
    if (activeAccountFilter === "ALL") return indexedItems;
    return indexedItems.filter(
      ({ item }) => item.source_account_key === activeAccountFilter
    );
  }, [indexedItems, activeAccountFilter]);

  const getResolvedAccountLabel = (item: ParsedTransactionItem): string => {
    if (item.source_account_key && accountResolutions[item.source_account_key]) {
      const draft = accountResolutions[item.source_account_key];
      if (draft.mode === "existing" && draft.existing_account_id) {
        const existing = accounts.find((a) => a.id === draft.existing_account_id);
        if (existing) return existing.name;
      }
      if (draft.name.trim()) return draft.name.trim();
    }
    return item.account_label || activeAccount?.name || "Imported Account";
  };

  const handleFileUpload = async (file: File) => {
    setSuccessMessage(null);
    setError(null);
    setPropagationNote(null);
    // Check the size before sending: an oversized body is rejected by the
    // gateway after the whole file has been uploaded.
    if (file.size > maxUploadMb * 1024 * 1024) {
      setError(fileTooLargeMessage(file.name, maxUploadMb, file.size));
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      return;
    }
    setIsLoading(true);
    try {
      const resp = await api.uploadStatementPreview(selectedAccountId || null, file);
      setPreview(resp);
      setIsEdited(false);
      setAskDiscard(false);
      setActiveAccountFilter("ALL");

      const initialSelected = new Set<string>();
      const initialCats: Record<string, string> = {};

      resp.items.forEach((item, idx) => {
        const rk = makeRowKey(item, idx);
        if (!item.is_duplicate && !item.in_closed_period) {
          initialSelected.add(rk);
        }
        const resolvedCatId = resolveCategoryId(
          item.suggested_category_id,
          item.suggested_category_name,
          categories
        );
        if (resolvedCatId) {
          initialCats[rk] = resolvedCatId;
        }
      });

      const initialResolutions: Record<string, AccountResolutionDraft> = {};
      (resp.detected_accounts || []).forEach((det) => {
        const matched = Boolean(det.matched_account_id);
        initialResolutions[det.source_account_key] = {
          mode: matched ? "existing" : "create",
          existing_account_id: det.matched_account_id || "",
          name: det.suggested_name,
          type: det.suggested_type,
          institution: det.institution || "",
          account_number_mask: det.account_number_mask || "",
          currency: det.currency || "CAD",
        };
      });

      setSelectedRowKeys(initialSelected);
      setRowCategories(initialCats);
      setAccountResolutions(initialResolutions);
    } catch (err: any) {
      if (err?.status === 413) {
        setError(fileTooLargeMessage(file.name, maxUploadMb));
      } else {
        setError(failure("Couldn't read the statement.", err));
      }
    } finally {
      setIsLoading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = () => {
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  };

  const handleToggleSelectAll = () => {
    if (!preview || visibleItems.length === 0) return;
    setIsEdited(true);
    const allVisibleSelected = visibleItems.every(({ rowKey }) =>
      selectedRowKeys.has(rowKey)
    );
    const next = new Set(selectedRowKeys);
    if (allVisibleSelected) {
      visibleItems.forEach(({ rowKey }) => next.delete(rowKey));
    } else {
      visibleItems.forEach(({ rowKey }) => next.add(rowKey));
    }
    setSelectedRowKeys(next);
  };

  const handleToggleRowKey = (rowKey: string) => {
    setIsEdited(true);
    const next = new Set(selectedRowKeys);
    if (next.has(rowKey)) {
      next.delete(rowKey);
    } else {
      next.add(rowKey);
    }
    setSelectedRowKeys(next);
  };

  const handleToggleAccountItems = (sourceKey: string) => {
    const accountItems = indexedItems.filter(
      ({ item }) => item.source_account_key === sourceKey
    );
    if (accountItems.length === 0) return;
    setIsEdited(true);

    const anySelected = accountItems.some(({ rowKey }) =>
      selectedRowKeys.has(rowKey)
    );
    const next = new Set(selectedRowKeys);
    if (anySelected) {
      accountItems.forEach(({ rowKey }) => next.delete(rowKey));
    } else {
      const nonDuplicates = accountItems.filter(({ item }) => !item.is_duplicate);
      const targets = nonDuplicates.length > 0 ? nonDuplicates : accountItems;
      targets.forEach(({ rowKey }) => next.add(rowKey));
    }
    setSelectedRowKeys(next);
  };

  const handleCategoryChange = (rowKey: string, categoryId: string) => {
    setIsEdited(true);
    const targetEntry = indexedItems.find((entry) => entry.rowKey === rowKey);

    if (!categoryId || !targetEntry) {
      setPropagationNote(null);
      setRowCategories((prev) => ({
        ...prev,
        [rowKey]: categoryId,
      }));
      return;
    }

    const targetRaw = targetEntry.item.raw_payee.trim().toUpperCase();
    const targetNotes = (targetEntry.item.notes || "").trim().toUpperCase();
    const targetNorm = targetEntry.item.normalized_payee.trim().toUpperCase();
    const generic = isGenericPayee(targetRaw);

    const matchingKeys = indexedItems
      .filter((other) => {
        if (other.rowKey === rowKey) return false;
        if (getEffectiveCategory(other.rowKey, other.item, rowCategories, categories)) return false;

        const otherRaw = other.item.raw_payee.trim().toUpperCase();
        const otherNotes = (other.item.notes || "").trim().toUpperCase();
        const otherNorm = other.item.normalized_payee.trim().toUpperCase();

        const sameRawAndNotes =
          otherRaw === targetRaw &&
          otherNotes === targetNotes &&
          (!generic || targetNotes.length > 0);
        const sameNonGenericNormalized =
          !generic && targetNorm.length >= 3 && otherNorm === targetNorm;

        return sameRawAndNotes || sameNonGenericNormalized;
      })
      .map((other) => other.rowKey);

    setRowCategories((prev) => {
      const next: Record<string, string> = {
        ...prev,
        [rowKey]: categoryId,
      };
      for (const matchKey of matchingKeys) {
        next[matchKey] = categoryId;
      }
      return next;
    });

    setPropagationNote(
      matchingKeys.length > 0
        ? `Applied to ${matchingKeys.length + 1} matching rows`
        : null
    );
  };

  const updateAccountResolution = (
    sourceKey: string,
    patch: Partial<AccountResolutionDraft>
  ) => {
    setIsEdited(true);
    setAccountResolutions((prev) => ({
      ...prev,
      [sourceKey]: {
        ...prev[sourceKey],
        ...patch,
      },
    }));
  };

  const handleCommit = async () => {
    if (!preview || selectedRowKeys.size === 0 || isCommitting) return;
    setError(null);

    const chosenEntries = indexedItems.filter(({ rowKey }) =>
      selectedRowKeys.has(rowKey)
    );
    if (chosenEntries.length === 0) return;

    const hasDetectedAccounts = detectedAccounts.length > 0;
    const referencedKeys = new Set(
      chosenEntries
        .map(({ item }) => item.source_account_key)
        .filter((k): k is string => Boolean(k))
    );

    let accountsPayload: IngestionAccountResolution[] | undefined;
    if (hasDetectedAccounts) {
      accountsPayload = [];
      for (const det of detectedAccounts) {
        if (!referencedKeys.has(det.source_account_key)) continue;
        const draft = accountResolutions[det.source_account_key];
        if (!draft) continue;

        if (draft.mode === "existing" && draft.existing_account_id) {
          accountsPayload.push({
            source_account_key: det.source_account_key,
            existing_account_id: draft.existing_account_id,
            type: draft.type,
            currency: (draft.currency || "CAD").trim().toUpperCase() || "CAD",
          });
        } else {
          if (!draft.name.trim()) {
            setError(
              `Please enter a name for "${det.suggested_name}" before importing.`
            );
            return;
          }
          accountsPayload.push({
            source_account_key: det.source_account_key,
            name: draft.name.trim(),
            type: draft.type,
            institution: draft.institution.trim() || null,
            account_number_mask: draft.account_number_mask || null,
            currency: (draft.currency || "CAD").trim().toUpperCase() || "CAD",
          });
        }
      }
    }

    setIsCommitting(true);
    try {
      const itemsToCommit = chosenEntries.map(({ item, rowKey }) => {
        const effectiveCatId = getEffectiveCategory(
          rowKey,
          item,
          rowCategories,
          categories
        );
        const effectiveCatName = effectiveCatId
          ? categories.find((c) => c.id === effectiveCatId)?.name ||
            item.suggested_category_name ||
            undefined
          : undefined;
        return {
          transaction_date: item.transaction_date,
          raw_payee: item.raw_payee,
          normalized_payee: item.normalized_payee,
          amount: item.amount,
          currency: item.currency,
          category_id: effectiveCatId || undefined,
          category_name: effectiveCatName,
          notes: item.notes || undefined,
          import_hash: item.import_hash,
          source_account_key: item.source_account_key || undefined,
          account_id: hasDetectedAccounts
            ? undefined
            : item.account_id || selectedAccountId || undefined,
        };
      });

      const res = await api.commitIngestionBatch({
        account_id: hasDetectedAccounts
          ? undefined
          : preview.account_id || selectedAccountId || undefined,
        statement_file_id: preview.file_id ?? undefined,
        accounts: accountsPayload,
        auto_detect_transfers: autoDetectTransfers,
        items: itemsToCommit,
      });

      const parts: string[] = [`Imported ${res.committed_count} transactions`];
      if (res.accounts && res.accounts.length > 1) {
        const createdNote =
          res.accounts_created_count > 0
            ? ` (${res.accounts_created_count} created)`
            : "";
        parts.push(`across ${res.accounts.length} accounts${createdNote}`);
      } else if (res.accounts && res.accounts.length === 1) {
        const acc = res.accounts[0];
        const createdNote = acc.created ? " (new account)" : "";
        parts.push(
          `to ${acc.account_name}${createdNote} · new balance ${formatMoney(acc.new_account_balance)}`
        );
      } else if (activeAccount) {
        parts.push(
          `to ${activeAccount.name} · new balance ${formatMoney(res.new_account_balance)}`
        );
      }

      if (res.transfers_linked_count > 0) {
        const label = res.transfers_linked_count === 1 ? "transfer" : "transfers";
        parts.push(`· ${res.transfers_linked_count} ${label} paired`);
      }
      if (res.skipped_closed_count) {
        parts.push(`· ${res.skipped_closed_count} skipped (closed year)`);
      }

      setSuccessMessage(parts.join(" "));
      setPreview(null);
      setIsEdited(false);
      setAskDiscard(false);
      setSelectedRowKeys(new Set());
      setRowCategories({});
      setAccountResolutions({});
      setActiveAccountFilter("ALL");
      setPropagationNote(null);
      onCommitSuccess();
    } catch (err: any) {
      setError(failure("Couldn't import the transactions.", err));
    } finally {
      setIsCommitting(false);
    }
  };

  const matchedCount = detectedAccounts.filter((det) => {
    const draft = accountResolutions[det.source_account_key];
    return draft ? draft.mode === "existing" && Boolean(draft.existing_account_id) : Boolean(det.matched_account_id);
  }).length;
  const newAccountsCount = detectedAccounts.length - matchedCount;
  const showAccountColumn = detectedAccounts.length > 1;
  const allVisibleChecked =
    visibleItems.length > 0 &&
    visibleItems.every(({ rowKey }) => selectedRowKeys.has(rowKey));

  return (
    <div className={`${pageStack} max-w-7xl mx-auto`}>
      {/* Header & account selection */}
      <header className="flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl md:text-4xl leading-tight font-semibold text-main break-words">Import statements</h1>
          <p className="mt-1 text-sm text-sub">
            Upload CSV exports, PDF statements, OFX/QFX downloads, or a broker holdings export.
            Accounts are detected and created automatically when needed.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center gap-2 shrink-0 min-w-0">
          <label htmlFor="ingestionAccount" className="text-sm text-sub">
            Account
          </label>
          <select
            id="ingestionAccount"
            value={selectedAccountId}
            onChange={(e) => setSelectedAccountId(e.target.value)}
            disabled={Boolean(preview)}
            className={`w-full sm:w-auto sm:max-w-[260px] ${selectClass} disabled:opacity-60`}
          >
            <option value="">Auto-detect from file</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name} · {formatMoney(acc.current_balance)}
              </option>
            ))}
          </select>
        </div>
      </header>

      {/* Error notification */}
      {error && (
        <div
          role="alert"
          className="px-4 py-3 rounded-lg bg-negative-subtle flex items-center justify-between gap-3 text-base md:text-sm animate-in fade-in"
        >
          <div className="flex items-center gap-2 text-main">
            <AlertCircle className="w-4 h-4 text-negative shrink-0" strokeWidth={1.5} />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="min-h-11 md:min-h-0 text-sub hover:text-main text-base md:text-sm transition-colors cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Success notification */}
      {successMessage && (
        <div className="px-4 py-3 rounded-lg bg-positive-subtle flex items-center justify-between gap-3 text-base md:text-sm animate-in fade-in">
          <div className="flex items-center gap-2 text-main">
            <CheckCircle2 className="w-4 h-4 text-positive shrink-0" strokeWidth={1.5} />
            <span>{successMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMessage(null)}
            className="min-h-11 md:min-h-0 text-sub hover:text-main text-base md:text-sm transition-colors cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Upload dropzone */}
      {!preview && (
        <div role="presentation" onDragOver={handleDragOver} onDragLeave={handleDragLeave} onDrop={handleDrop}>
        <label
          htmlFor={inputId}
          className={`relative block cursor-pointer border border-dashed rounded-xl p-6 sm:p-12 text-center transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--accent-primary)] ${
            isDragging ? "border-accent-main bg-accent-subtle" : "border-default bg-surface-hover"
          }`}
        >
          <input
            id={inputId}
            type="file"
            ref={fileInputRef}
            className="sr-only"
            accept=".csv,.pdf,.ofx,.qfx,.qbo,.txt"
            disabled={isLoading}
            aria-labelledby={dropTitleId}
            aria-describedby={dropHelpId}
            onChange={(e) => {
              if (e.target.files && e.target.files[0]) {
                handleFileUpload(e.target.files[0]);
              }
            }}
          />

          <div className="flex flex-col items-center justify-center gap-4">
            {isLoading ? (
              <RefreshCw className="w-7 h-7 text-sub animate-spin" strokeWidth={1.5} />
            ) : (
              <UploadCloud className="w-7 h-7 text-sub" strokeWidth={1.5} />
            )}

            <div className="space-y-1">
              <p id={dropTitleId} className="text-lg font-medium text-main">
                {isLoading ? "Reading statement…" : isTouch ? "Choose a statement" : "Drop a statement here, or browse"}
              </p>
              <p id={dropHelpId} className="text-base text-sub">
                Single or multi-account CSV exports, PDF statements, and OFX, QFX or QBO files,
                or a broker holdings export (CSV) to load an investment account
              </p>
              <p className="text-sm text-sub">Up to {maxUploadMb} MB per file</p>
            </div>

            <p className="text-sm text-sub">
              Missing accounts are detected for review, duplicates are flagged, and transfers can be paired automatically
            </p>
          </div>
        </label>
        </div>
      )}

      {/* Holdings export: positions, cash and destination */}
      {preview?.kind === "HOLDINGS" && preview.holdings && (
        <HoldingsImportReview
          holdings={preview.holdings}
          filename={preview.filename}
          fileId={preview.file_id}
          accounts={accounts}
          onCancel={closeReview}
          onError={setError}
          onCommitted={(message) => {
            setError(null);
            setSuccessMessage(message);
            setPreview(null);
            onCommitSuccess();
          }}
        />
      )}

      {/* Parse preview table & reconciliation */}
      {preview && preview.kind !== "HOLDINGS" && (
        <div className={`${pageStack} animate-in fade-in`}>
          {/* Summary strip */}
          <div className="flex flex-col sm:flex-row flex-wrap items-start sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-5 h-5 text-sub shrink-0" strokeWidth={1.5} />
                <span className="text-base font-medium text-main break-all md:break-words min-w-0">
                  {preview.filename}
                </span>
                <span className={`${chip} bg-surface-subtle text-sub`}>
                  {preview.file_type.toUpperCase()}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-sm text-sub">
                <span>
                  <span className="tabular-nums text-main">{preview.total_parsed}</span> parsed
                </span>
                <span>·</span>
                <span>
                  <span className="tabular-nums text-main">{preview.new_count}</span> new
                </span>
                {preview.duplicates_count > 0 && (
                  <>
                    <span>·</span>
                    <span className="text-warning">
                      <span className="tabular-nums">{preview.duplicates_count}</span> duplicates
                    </span>
                  </>
                )}
                {propagationNote && (
                  <>
                    <span>·</span>
                    <span className="text-positive whitespace-normal break-words">
                      {propagationNote}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={requestCancel}
                className={`flex-1 sm:flex-none ${secondaryButton}`}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCommit}
                disabled={selectedRowKeys.size === 0 || isCommitting}
                className={`flex-1 sm:flex-none ${primaryButton}`}
              >
                {isCommitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" strokeWidth={1.5} /> Importing…
                  </>
                ) : (
                  <>
                    Import {selectedRowKeys.size} <ArrowRight className="w-4 h-4" strokeWidth={1.5} />
                  </>
                )}
              </button>
            </div>
          </div>

          {askDiscard && <DiscardPrompt onDiscard={closeReview} onKeep={() => setAskDiscard(false)} />}

          {/* Rows the parser could not read: shown so nothing is skipped silently */}
          {(preview.row_errors?.length ?? 0) > 0 && (
            <details className="text-base md:text-sm">
              <summary className="min-h-11 md:min-h-0 cursor-pointer text-warning font-medium">
                {preview.row_errors!.length === 1
                  ? "1 row skipped because it couldn't be read"
                  : `${preview.row_errors!.length} rows skipped because they couldn't be read`}
              </summary>
              <ul className="mt-3 space-y-1 text-sm text-sub">
                {preview.row_errors!.map((rowError, idx) => (
                  <li key={`${rowError.row_number ?? "x"}-${idx}`} className="break-words">
                    {rowError.row_number != null && (
                      <span className="tabular-nums text-sub">Row {rowError.row_number}: </span>
                    )}
                    {rowError.message}
                    {rowError.value ? (
                      <span className="text-sub"> ({rowError.field} “{rowError.value}”)</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {/* Detected accounts review */}
          {detectedAccounts.length > 0 && (
            <section className={section}>
              <div className={`${sectionHeader} flex flex-col sm:flex-row sm:items-end justify-between gap-2`}>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <h2 className={sectionTitle}>
                    Accounts in this statement
                  </h2>
                  <span className="text-sm text-sub">
                    {detectedAccounts.length} detected
                    {matchedCount > 0 ? ` · ${matchedCount} matched` : ""}
                    {newAccountsCount > 0 ? ` · ${newAccountsCount} new` : ""}
                  </span>
                </div>

                <label className="inline-flex items-center gap-2 min-h-11 md:min-h-0 text-sm text-sub cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoDetectTransfers}
                    onChange={(e) => {
                      setIsEdited(true);
                      setAutoDetectTransfers(e.target.checked);
                    }}
                    className={checkboxClass}
                  />
                  Auto-link offsetting transfers
                </label>
              </div>

              <div className="border-y border-subtle divide-y divide-subtle">
                {detectedAccounts.map((det) => {
                  const draft = accountResolutions[det.source_account_key];
                  if (!draft) return null;

                  const accountItems = indexedItems.filter(
                    ({ item }) => item.source_account_key === det.source_account_key
                  );
                  const selectedForAccount = accountItems.filter(({ rowKey }) =>
                    selectedRowKeys.has(rowKey)
                  ).length;

                  return (
                    <div
                      key={det.source_account_key}
                      className="py-4 flex flex-col gap-3"
                    >
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <input
                            type="checkbox"
                            checked={selectedForAccount > 0}
                            onChange={() =>
                              handleToggleAccountItems(det.source_account_key)
                            }
                            aria-label={`Include ${det.suggested_name}`}
                            className={checkboxClass}
                          />
                          <span className="text-base font-medium text-main whitespace-normal break-words">
                            {draft.mode === "existing" && draft.existing_account_id
                              ? accounts.find((a) => a.id === draft.existing_account_id)?.name ||
                                det.suggested_name
                              : draft.name || det.suggested_name}
                          </span>
                          {det.account_number_mask && (
                            <span className={`${chip} bg-surface-subtle text-sub font-mono`}>
                              {det.account_number_mask}
                            </span>
                          )}
                          <span
                            className={`${chip} ${
                              draft.mode === "existing"
                                ? "bg-positive-subtle text-positive"
                                : "bg-accent-subtle text-accent-subtle"
                            }`}
                          >
                            {draft.mode === "existing" ? "Existing" : "New account"}
                          </span>
                          <span className="text-sm text-sub tabular-nums">
                            {selectedForAccount}/{det.transaction_count} selected
                          </span>
                        </div>

                        <DestinationSelect
                          id={`target-${det.source_account_key}`}
                          draft={draft}
                          accounts={accounts}
                          onChange={(patch) => updateAccountResolution(det.source_account_key, patch)}
                        />
                      </div>

                      {draft.mode === "create" && (
                        <NewAccountFields
                          draft={draft}
                          label={det.suggested_name}
                          onChange={(patch) => updateAccountResolution(det.source_account_key, patch)}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Account filter pills for multi-account previews */}
          {detectedAccounts.length > 1 && (
            <div className="flex flex-wrap items-end gap-x-1 border-b border-subtle">
              <button
                type="button"
                onClick={() => setActiveAccountFilter("ALL")}
                className={chipTab(activeAccountFilter === "ALL")}
              >
                All ({preview.items.length})
              </button>
              {detectedAccounts.map((det) => {
                const draft = accountResolutions[det.source_account_key];
                const label =
                  draft?.mode === "existing" && draft.existing_account_id
                    ? accounts.find((a) => a.id === draft.existing_account_id)?.name ||
                      det.suggested_name
                    : draft?.name || det.suggested_name;
                return (
                  <button
                    key={det.source_account_key}
                    type="button"
                    onClick={() => setActiveAccountFilter(det.source_account_key)}
                    className={`max-w-full whitespace-normal break-words text-left ${chipTab(activeAccountFilter === det.source_account_key)}`}
                  >
                    {label} ({det.transaction_count})
                  </button>
                );
              })}
            </div>
          )}

          {/* Review container */}
          <div className="border-y border-subtle">
            {/* Phone rows (< md) */}
            <div className="block md:hidden divide-y divide-subtle">
              {visibleItems.map(({ item, rowKey }) => {
                const isChecked = selectedRowKeys.has(rowKey);
                const assignedCat = getEffectiveCategory(rowKey, item, rowCategories, categories);

                return (
                  <div
                    key={rowKey}
                    className={`py-4 flex items-start gap-3 transition-colors ${
                      item.is_duplicate ? "text-sub" : isChecked ? "" : "opacity-60"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => handleToggleRowKey(rowKey)}
                      aria-label={`Include ${item.normalized_payee} on ${formatDate(item.transaction_date)}`}
                      className={`mt-0.5 shrink-0 ${checkboxClass}`}
                    />

                    <div className="flex-1 min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 leading-snug">
                          <div className="text-base text-main whitespace-normal break-words">
                            {item.normalized_payee}
                          </div>
                          <div className="text-sm text-sub font-mono whitespace-normal break-all">
                            {item.raw_payee}
                          </div>
                          {item.notes && (
                            <div className="text-sm text-sub whitespace-normal break-words">
                              {item.notes}
                            </div>
                          )}
                        </div>
                        <Money
                          value={item.amount}
                          signed
                          className={`text-base shrink-0 ${
                            item.amount >= 0 ? "text-positive" : "text-main"
                          }`}
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-2 mt-2 text-sm">
                        <span className="text-sub tabular-nums">
                          {formatDate(item.transaction_date)}
                        </span>
                        {showAccountColumn && (
                          <>
                            <span className="text-sub">·</span>
                            <span className={`${chip} max-w-full whitespace-normal break-words bg-surface-subtle text-sub`}>
                              {getResolvedAccountLabel(item)}
                            </span>
                          </>
                        )}
                        <span className="text-sub">·</span>

                        <Picker
                          variant="field"
                          label={
                            <>
                              Category<span className="sr-only"> for {item.normalized_payee} on {formatDate(item.transaction_date)}</span>
                            </>
                          }
                          value={assignedCat}
                          onChange={(v) => handleCategoryChange(rowKey, v)}
                          options={categoryOptions(assignedCat, item, categories)}
                          className="basis-full"
                        />

                        {item.in_closed_period ? (
                          <span className={`${chip} bg-surface-subtle text-sub`} title="This year is closed; the row is skipped">
                            Closed year
                          </span>
                        ) : item.is_duplicate ? (
                          <span className={`${chip} bg-warning-subtle text-warning`}>
                            Duplicate
                          </span>
                        ) : (
                          <span className={`${chip} bg-positive-subtle text-positive`}>
                            New
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Review list (tablet and desktop, >= md); date and account fold into
                the payee cell below lg */}
            <div className="hidden md:block" data-testid="ingestion-desktop-review">
              <div className="flex items-center gap-3 px-3 py-2.5 text-sm text-sub border-b border-subtle">
                <div className="w-6 shrink-0 flex justify-center">
                  <input
                    type="checkbox"
                    checked={allVisibleChecked}
                    onChange={handleToggleSelectAll}
                    aria-label="Include all transactions"
                    className={checkboxClass}
                  />
                </div>
                <div className="hidden lg:block w-[100px] shrink-0">Date</div>
                {showAccountColumn && (
                  <div className="hidden lg:block w-[16%] min-w-[120px] shrink-0">Account</div>
                )}
                <div className="flex-1 min-w-0">Payee</div>
                <div className="w-[132px] lg:w-[156px] shrink-0">Category</div>
                <div className="w-[100px] lg:w-[14%] shrink-0">Status</div>
                <div className="w-[96px] shrink-0 text-right">Amount</div>
              </div>

              <div className="divide-y divide-subtle">
                {visibleItems.map(({ item, rowKey }) => {
                  const isChecked = selectedRowKeys.has(rowKey);
                  const assignedCat = getEffectiveCategory(rowKey, item, rowCategories, categories);
                  const accountLabel = getResolvedAccountLabel(item);
                  const showDetailLine =
                    item.raw_payee !== item.normalized_payee || Boolean(item.notes);

                  return (
                    <div
                      key={rowKey}
                      className={`flex items-start gap-3 px-3 py-2.5 text-sm transition-colors ${
                        item.is_duplicate
                          ? "text-sub"
                          : isChecked
                          ? "text-main"
                          : "text-sub opacity-60"
                      }`}
                    >
                      <div className="w-6 shrink-0 pt-0.5 flex justify-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleToggleRowKey(rowKey)}
                          aria-label={`Include ${item.normalized_payee} on ${formatDate(item.transaction_date)}`}
                          className={checkboxClass}
                        />
                      </div>

                      <div className="hidden lg:block w-[100px] shrink-0 tabular-nums text-sub pt-0.5">
                        {formatDate(item.transaction_date)}
                      </div>

                      {showAccountColumn && (
                        <div className="hidden lg:block w-[16%] min-w-[120px] shrink-0 text-sm text-sub leading-snug whitespace-normal break-words">
                          {accountLabel}
                        </div>
                      )}

                      <div className="flex-1 min-w-0 leading-snug">
                        <div className="text-main whitespace-normal break-words">
                          {item.normalized_payee}
                        </div>
                        <div className="lg:hidden text-sm text-sub whitespace-normal break-words">
                          <span className="tabular-nums">{formatDate(item.transaction_date)}</span>
                          {showAccountColumn && <> · {accountLabel}</>}
                        </div>
                        {showDetailLine && (
                          <div className="text-sm text-sub whitespace-normal break-words">
                            <span className="font-mono break-all">{item.raw_payee}</span>
                            {item.notes && (
                              <span className="text-sub"> · {item.notes}</span>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="w-[132px] lg:w-[156px] shrink-0">
                        <Picker
                          variant="inline"
                          ariaLabel={`Category for ${item.normalized_payee} on ${formatDate(item.transaction_date)}`}
                          value={assignedCat}
                          onChange={(v) => handleCategoryChange(rowKey, v)}
                          options={categoryOptions(assignedCat, item, categories)}
                        />
                      </div>

                      <div className="w-[100px] lg:w-[14%] shrink-0">
                        {item.in_closed_period ? (
                          <span
                            className="inline-block rounded-md px-2 py-0.5 text-sm leading-snug whitespace-normal break-words bg-surface-subtle text-sub"
                            title="This year is closed; the row is skipped"
                          >
                            Closed year
                          </span>
                        ) : item.is_duplicate ? (
                          <span className="inline-block rounded-md px-2 py-0.5 text-sm leading-snug whitespace-normal break-words bg-warning-subtle text-warning">
                            Duplicate
                          </span>
                        ) : item.potential_transfer_account_name ? (
                          <span className="inline-block rounded-md px-2 py-0.5 text-sm leading-snug whitespace-normal break-words bg-surface-subtle text-sub">
                            Transfer · {item.potential_transfer_account_name}
                          </span>
                        ) : (
                          <span className="inline-block rounded-md px-2 py-0.5 text-sm leading-snug whitespace-normal break-words bg-positive-subtle text-positive">
                            New
                          </span>
                        )}
                      </div>

                      <div className="w-[96px] shrink-0 text-right tabular-nums pt-0.5">
                        <Money
                          value={item.amount}
                          signed
                          className={
                            item.amount >= 0 ? "text-positive" : "text-main"
                          }
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
