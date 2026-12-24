import { isAssetAccount } from "../../constants/canadianAccountTypes";
import type {
  AccountType,
  DetectedAccountPreview,
  IngestionPreviewResponse,
  ParsedRowError,
  ParsedTransactionItem,
} from "../../types";

export interface UploadedFileSummary {
  filename: string;
  file_id?: string | null;
  file_type?: string;
  status: "ok" | "empty" | "holdings" | "error";
  parsed_count: number;
  new_count: number;
  duplicates_count: number;
  possible_duplicates_count: number;
  error_message?: string;
}

export type FilePreviewOutcome =
  | { filename: string; ok: true; preview: IngestionPreviewResponse }
  | { filename: string; ok: false; error: string };

export interface MergedIngestionState {
  preview: IngestionPreviewResponse | null;
  holdingsQueue: IngestionPreviewResponse[];
  files: UploadedFileSummary[];
}

function canonicalAccountIdentity(det: DetectedAccountPreview): string {
  if (det.matched_account_id) {
    return `matched:${det.matched_account_id}`;
  }
  const mask = (det.account_number_mask || "").trim().toUpperCase();
  if (mask) {
    return `mask:${mask}|${det.suggested_type}`;
  }
  return `key:${det.source_account_key}`;
}

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

function parseIsoDay(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

/**
 * Mirrors backend `may_pair`: a categorized row pairs only when it reads as a
 * payment onto a debt, or lands on a loan.
 */
function mayPair(
  outflow: ParsedTransactionItem,
  inflow: ParsedTransactionItem,
  inflowType: AccountType | undefined
): boolean {
  if (outflow.currency && inflow.currency && outflow.currency.toUpperCase() !== inflow.currency.toUpperCase()) {
    return false;
  }
  const owed = inflowType !== undefined && !isAssetAccount(inflowType);
  const loan = owed && inflowType !== "CREDIT_CARD" && inflowType !== "LINE_OF_CREDIT";
  return [outflow, inflow].every(({ transfer_pairing: pairing = "ANY" }) =>
    pairing === "ANY" || (pairing === "PAYMENT" ? owed : loan)
  );
}

/**
 * Mirrors backend `annotate_in_batch_transfers` for cross-file previews so
 * offsetting payments (e.g. Chequing PDF -> Visa PDF) show transfer badges
 * before commit.
 */
function annotateCrossFileTransfers(
  items: ParsedTransactionItem[],
  accountLabels: Map<string, string>,
  accountTypes: Map<string, AccountType>,
  windowDays = 3
): void {
  const byCents = new Map<number, Array<{ idx: number; key: string; day: number }>>();

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const key = item.source_account_key;
    const cents = toCents(item.amount);
    if (!key || cents === 0) continue;
    const day = parseIsoDay(item.transaction_date);
    if (day === null) continue;
    const bucket = byCents.get(cents);
    if (bucket) {
      bucket.push({ idx, key, day });
    } else {
      byCents.set(cents, [{ idx, key, day }]);
    }
  }

  for (const bucket of byCents.values()) {
    bucket.sort((a, b) => a.day - b.day || a.idx - b.idx);
  }

  const paired = new Set<number>();

  for (let idxA = 0; idxA < items.length; idxA++) {
    if (paired.has(idxA)) continue;
    const a = items[idxA];
    const keyA = a.source_account_key;
    const centsA = toCents(a.amount);
    if (!keyA || centsA >= 0) continue;
    const dayA = parseIsoDay(a.transaction_date);
    if (dayA === null) continue;

    const opposites = byCents.get(-centsA);
    if (!opposites) continue;

    for (const cand of opposites) {
      if (cand.day < dayA - windowDays) continue;
      if (cand.day > dayA + windowDays) break;
      if (paired.has(cand.idx) || cand.key === keyA) continue;

      const b = items[cand.idx];
      if (!mayPair(a, b, accountTypes.get(cand.key))) continue;
      if (!a.potential_transfer_account_name) {
        a.potential_transfer_account_name = accountLabels.get(cand.key) ?? b.account_label ?? null;
        if (!a.potential_transfer_account_id && b.account_id) {
          a.potential_transfer_account_id = b.account_id;
        }
      }
      if (!b.potential_transfer_account_name) {
        b.potential_transfer_account_name = accountLabels.get(keyA) ?? a.account_label ?? null;
        if (!b.potential_transfer_account_id && a.account_id) {
          b.potential_transfer_account_id = a.account_id;
        }
      }
      paired.add(idxA);
      paired.add(cand.idx);
      break;
    }
  }
}

/**
 * Merge 1..N file preview outcomes into a single unified review state.
 *
 * Single-file uploads preserve original row ordering, filename, file_type,
 * file_id, and detected_accounts verbatim.
 */
export function mergePreviewResults(results: FilePreviewOutcome[]): MergedIngestionState {
  const files: UploadedFileSummary[] = [];
  const holdingsQueue: IngestionPreviewResponse[] = [];
  const txnOutcomes: Array<{ filename: string; preview: IngestionPreviewResponse }> = [];

  for (const outcome of results) {
    if (!outcome.ok) {
      files.push({
        filename: outcome.filename,
        status: "error",
        parsed_count: 0,
        new_count: 0,
        duplicates_count: 0,
        possible_duplicates_count: 0,
        error_message: outcome.error,
      });
      continue;
    }

    const { preview } = outcome;
    if (preview.kind === "HOLDINGS") {
      holdingsQueue.push(preview);
      files.push({
        filename: preview.filename || outcome.filename,
        file_id: preview.file_id,
        file_type: preview.file_type,
        status: "holdings",
        parsed_count: preview.total_parsed,
        new_count: preview.new_count,
        duplicates_count: preview.duplicates_count,
        possible_duplicates_count: preview.possible_duplicates_count ?? 0,
      });
      continue;
    }

    const possibleCount = preview.possible_duplicates_count ?? 0;
    files.push({
      filename: preview.filename || outcome.filename,
      file_id: preview.file_id,
      file_type: preview.file_type,
      status: preview.items.length === 0 ? "empty" : "ok",
      parsed_count: preview.total_parsed,
      new_count: preview.new_count,
      duplicates_count: preview.duplicates_count,
      possible_duplicates_count: possibleCount,
    });
    txnOutcomes.push({ filename: preview.filename || outcome.filename, preview });
  }

  // Single holdings file alone: open HoldingsImportReview directly.
  if (results.length === 1 && holdingsQueue.length === 1) {
    return {
      preview: holdingsQueue[0],
      holdingsQueue: [],
      files,
    };
  }

  // No transaction previews succeeded.
  if (txnOutcomes.length === 0) {
    return {
      preview: null,
      holdingsQueue,
      files,
    };
  }

  // Single transaction file alone: preserve exact shape and item order.
  if (txnOutcomes.length === 1 && results.length === 1) {
    const single = txnOutcomes[0].preview;
    const singleFilename = txnOutcomes[0].filename;
    const items = single.items.map((item) => ({
      ...item,
      statement_file_id: item.statement_file_id ?? single.file_id ?? null,
      source_filename: item.source_filename ?? singleFilename,
    }));
    const rowErrors = (single.row_errors ?? []).map((err) => ({
      ...err,
      source_filename: err.source_filename ?? singleFilename,
    }));
    return {
      preview: {
        ...single,
        items,
        row_errors: rowErrors,
      },
      holdingsQueue,
      files,
    };
  }

  // Multi-file merge: consolidate detected accounts, dedup across files, annotate transfers.
  const accountByIdentity = new Map<string, DetectedAccountPreview>();
  const accountLabels = new Map<string, string>();
  const seenExactHashes = new Set<string>();
  const seenDateAmount = new Map<string, Array<{ fileIdx: number; payee: string }>>();
  const mergedItems: ParsedTransactionItem[] = [];
  const mergedErrors: ParsedRowError[] = [];
  const fileTypes: string[] = [];
  const fileTypeSet = new Set<string>();

  for (let fileIdx = 0; fileIdx < txnOutcomes.length; fileIdx++) {
    const { filename, preview } = txnOutcomes[fileIdx];
    const typeUpper = (preview.file_type || "").trim().toUpperCase();
    if (typeUpper && !fileTypeSet.has(typeUpper)) {
      fileTypeSet.add(typeUpper);
      fileTypes.push(typeUpper);
    }

    const keyRemap = new Map<string, string>();
    const identityByLocalKey = new Map<string, string>();

    for (const det of preview.detected_accounts ?? []) {
      const identity = canonicalAccountIdentity(det);
      const existing = accountByIdentity.get(identity);
      if (existing) {
        keyRemap.set(det.source_account_key, existing.source_account_key);
        identityByLocalKey.set(det.source_account_key, identity);
        if (!existing.institution && det.institution) {
          existing.institution = det.institution;
        }
        if (!existing.account_number_mask && det.account_number_mask) {
          existing.account_number_mask = det.account_number_mask;
        }
      } else {
        const clone: DetectedAccountPreview = {
          ...det,
          transaction_count: 0,
          new_count: 0,
          duplicates_count: 0,
          possible_duplicates_count: 0,
        };
        accountByIdentity.set(identity, clone);
        keyRemap.set(det.source_account_key, clone.source_account_key);
        identityByLocalKey.set(det.source_account_key, identity);
        accountLabels.set(
          clone.source_account_key,
          clone.matched_account_name || clone.suggested_name
        );
      }
    }

    for (const err of preview.row_errors ?? []) {
      mergedErrors.push({
        ...err,
        source_filename: err.source_filename ?? filename,
      });
    }

    for (const rawItem of preview.items) {
      const localKey = rawItem.source_account_key ?? "";
      const remappedKey = localKey ? keyRemap.get(localKey) ?? localKey : undefined;
      const acctScope = remappedKey || rawItem.account_id || "__default__";

      let isDuplicate = Boolean(rawItem.is_duplicate);
      let isPossibleDuplicate = Boolean(rawItem.is_possible_duplicate);
      let possibleDupPayee = rawItem.possible_duplicate_payee ?? null;

      // Cross-file exact duplicate detection
      if (rawItem.import_hash) {
        const exactKey = `${acctScope}::${rawItem.import_hash}`;
        if (seenExactHashes.has(exactKey)) {
          isDuplicate = true;
        } else {
          seenExactHashes.add(exactKey);
        }
      }

      // Cross-file possible duplicate detection (different files, same account/date/amount)
      const cents = toCents(rawItem.amount);
      const daKey = `${acctScope}::${rawItem.transaction_date}::${cents}`;
      const priorEntries = seenDateAmount.get(daKey);
      if (!isDuplicate && !isPossibleDuplicate && priorEntries) {
        const fromOtherFile = priorEntries.find((entry) => entry.fileIdx !== fileIdx);
        if (fromOtherFile) {
          isPossibleDuplicate = true;
          possibleDupPayee = fromOtherFile.payee;
        }
      }
      const payeeLabel = rawItem.normalized_payee || rawItem.raw_payee;
      if (priorEntries) {
        priorEntries.push({ fileIdx, payee: payeeLabel });
      } else {
        seenDateAmount.set(daKey, [{ fileIdx, payee: payeeLabel }]);
      }

      const identity = localKey ? identityByLocalKey.get(localKey) : undefined;
      const canonicalAcct = identity ? accountByIdentity.get(identity) : undefined;

      const item: ParsedTransactionItem = {
        ...rawItem,
        is_duplicate: isDuplicate,
        is_possible_duplicate: isDuplicate ? false : isPossibleDuplicate,
        possible_duplicate_payee: isDuplicate ? null : possibleDupPayee,
        source_account_key: remappedKey,
        account_label: canonicalAcct
          ? canonicalAcct.matched_account_name || canonicalAcct.suggested_name
          : rawItem.account_label,
        statement_file_id: rawItem.statement_file_id ?? preview.file_id ?? null,
        source_filename: rawItem.source_filename ?? filename,
      };

      if (canonicalAcct) {
        canonicalAcct.transaction_count += 1;
        if (item.is_duplicate) {
          canonicalAcct.duplicates_count += 1;
        } else {
          canonicalAcct.new_count += 1;
          if (item.is_possible_duplicate) {
            canonicalAcct.possible_duplicates_count =
              (canonicalAcct.possible_duplicates_count ?? 0) + 1;
          }
        }
      }

      mergedItems.push(item);
    }
  }

  const detectedAccounts = Array.from(accountByIdentity.values());
  if (detectedAccounts.length > 1) {
    const accountTypes = new Map(detectedAccounts.map((det) => [det.source_account_key, det.suggested_type]));
    annotateCrossFileTransfers(mergedItems, accountLabels, accountTypes);
  }

  // Chronological descending sort (stable by original insertion order).
  const indexed = mergedItems.map((item, idx) => ({ item, idx }));
  indexed.sort((a, b) => {
    const cmp = (b.item.transaction_date || "").localeCompare(a.item.transaction_date || "");
    return cmp !== 0 ? cmp : a.idx - b.idx;
  });
  const sortedItems = indexed.map((entry) => entry.item);

  const duplicatesCount = sortedItems.filter((it) => it.is_duplicate).length;
  const possibleDuplicatesCount = sortedItems.filter(
    (it) => !it.is_duplicate && it.is_possible_duplicate
  ).length;
  const newCount = sortedItems.length - duplicatesCount;

  const singleTxnOnly = txnOutcomes.length === 1;
  const topAccountId = singleTxnOnly
    ? txnOutcomes[0].preview.account_id ?? (detectedAccounts.length === 1 ? detectedAccounts[0].matched_account_id : null)
    : detectedAccounts.length === 1
      ? detectedAccounts[0].matched_account_id ?? null
      : null;

  return {
    preview: {
      kind: "TRANSACTIONS",
      file_id: singleTxnOnly ? txnOutcomes[0].preview.file_id : null,
      filename: singleTxnOnly ? txnOutcomes[0].filename : `${txnOutcomes.length} files`,
      file_type: fileTypes.join(" + ") || "CSV",
      account_id: topAccountId,
      is_multi_account: detectedAccounts.length > 1,
      detected_accounts: detectedAccounts,
      total_parsed: sortedItems.length,
      duplicates_count: duplicatesCount,
      possible_duplicates_count: possibleDuplicatesCount,
      new_count: newCount,
      items: sortedItems,
      row_errors: mergedErrors,
    },
    holdingsQueue,
    files,
  };
}
