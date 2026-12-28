import React from "react";
import { Paperclip } from "lucide-react";
import type { Transaction } from "../../types";
import { TagChip } from "./TagChip";

export const receiptsLabel = (n: number) => `${n} ${n === 1 ? "receipt" : "receipts"}`;

/** A ledger row's tags and receipt count. Spans only: it sits inside row buttons. */
export const RowMarks: React.FC<{ txn: Transaction; className?: string }> = ({ txn, className }) => {
  const tags = txn.tags ?? [];
  const receipts = txn.receipt_count ?? 0;
  if (tags.length === 0 && receipts === 0) return null;
  return (
    <span className={`flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 ${className ?? ""}`}>
      {tags.map((tag) => (
        <TagChip key={tag.id} tag={tag} />
      ))}
      {receipts > 0 && (
        <span role="img" aria-label={receiptsLabel(receipts)} className="inline-flex items-center gap-1 text-sm text-sub">
          <Paperclip size={14} strokeWidth={1.5} aria-hidden="true" />
          <span aria-hidden="true" className="tabular-nums">
            {receipts}
          </span>
        </span>
      )}
    </span>
  );
};
