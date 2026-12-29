import React, { useEffect, useRef, useState } from "react";
import { api } from "../../services/api";
import type { ReceiptSuggestion } from "../../types";
import { secondaryButton } from "../common/ui";

export interface CategoryTarget {
  /** The category now chosen in the form, "" for none. */
  categoryId: string;
  /** Sets the form's category; the person still saves. */
  onUse: (categoryId: string) => void;
}

interface Props extends CategoryTarget {
  transactionId: string;
  /** Changes with the set of read receipts; "" when none is read. */
  readKey: string;
  /** The buttons are going: the owner takes focus. */
  onDismiss: () => void;
}

export const CategorySuggestion: React.FC<Props> = ({ transactionId, readKey, categoryId, onUse, onDismiss }) => {
  const [found, setFound] = useState<ReceiptSuggestion | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (!readKey) {
      setFound(null);
      return;
    }
    let current = true;
    // A suggestion is a bonus: a failure shows nothing.
    api.getReceiptSuggestion(transactionId).then(
      (next) => current && setFound(next),
      () => current && setFound(null),
    );
    return () => {
      current = false;
    };
  }, [transactionId, readKey]);

  const offered = found && !dismissed && !categoryId ? found : null;
  const used = found && !dismissed && categoryId === found.category_id ? found : null;

  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <p ref={textRef} role="status" tabIndex={-1} className="min-w-0 break-words text-sm text-main">
        {offered && `${offered.category_name}, from this receipt`}
        {used && `Category set to ${used.category_name}. Save changes to keep it.`}
      </p>
      {offered && (
        <span className="flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => {
              textRef.current?.focus();
              onUse(offered.category_id);
            }}
            className={secondaryButton}
          >
            Use this category
          </button>
          <button
            type="button"
            onClick={() => {
              setDismissed(true);
              onDismiss();
            }}
            className={secondaryButton}
          >
            Dismiss
          </button>
        </span>
      )}
    </div>
  );
};
