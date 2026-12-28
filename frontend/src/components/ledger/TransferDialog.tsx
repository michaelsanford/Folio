import React, { useEffect, useId, useRef, useState } from "react";
import type { Transaction } from "../../types";
import { api } from "../../services/api";
import { Dialog } from "../common/Dialog";
import { Money } from "../common/Money";
import { checkboxClass, primaryButton, secondaryButton } from "../common/ui";
import { formatDate } from "../../utils/format";
import { InlineError } from "./InlineError";
import { failureText } from "./failureText";

interface Props {
  /** Unlinked: choose its other side. Linked: confirm unlinking. */
  txn: Transaction;
  accountName: (txn: Transaction) => string;
  onClose: () => void;
  /** The link changed on the server. */
  onDone: () => void;
}

const payeeOf = (txn: Transaction) => txn.normalized_payee || txn.raw_payee;

export const TransferDialog: React.FC<Props> = ({ txn, accountName, onClose, onDone }) => {
  // Fixed at opening: a reload behind the dialog must not switch its purpose.
  const [isLinked] = useState(Boolean(txn.transfer_transaction_id));
  const name = useId();
  const [candidates, setCandidates] = useState<Transaction[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // State updates land after a fast second click.
  const saving = useRef(false);

  useEffect(() => {
    if (isLinked) return;
    const controller = new AbortController();
    api
      .getTransferCandidates(txn.id, controller.signal)
      .then((found) => {
        if (!controller.signal.aborted) setCandidates(found);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setLoadError(failureText("Couldn't look for matching transactions.", err));
      });
    return () => controller.abort();
  }, [txn.id, isLinked, attempt]);

  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    setIsSaving(true);
    setSaveError(null);
    try {
      if (isLinked) await api.unlinkTransfer(txn.id);
      else await api.linkTransfer({ source_transaction_id: txn.id, target_transaction_id: chosen });
      onDone();
    } catch (err) {
      setSaveError(failureText(isLinked ? "Couldn't unlink the transfer." : "Couldn't link the transfer.", err));
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  const canSave = isLinked || Boolean(chosen);

  return (
    <Dialog
      title={isLinked ? "Unlink transfer" : "Link as transfer"}
      description={
        <>
          {payeeOf(txn)} · {accountName(txn)} · {formatDate(txn.transaction_date)} ·{" "}
          <Money value={txn.amount} signed />
        </>
      }
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="button" onClick={save} disabled={!canSave || isSaving} className={primaryButton}>
            {isSaving ? "Saving…" : isLinked ? "Unlink" : "Link"}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        {isLinked ? (
          <p className="text-base text-sub">
            Unlink this transfer? Both sides can count as income or spending again.
          </p>
        ) : loadError ? (
          <>
            <InlineError message={loadError} />
            <button
              type="button"
              onClick={() => {
                setLoadError(null);
                setAttempt((n) => n + 1);
              }}
              className={secondaryButton}
            >
              Try again
            </button>
          </>
        ) : candidates === null ? (
          <p role="status" className="text-base text-sub">
            Looking for the other side…
          </p>
        ) : candidates.length === 0 ? (
          <p className="text-base text-sub">No matching transaction within 14 days in another account.</p>
        ) : (
          <fieldset>
            <legend className="mb-2 text-sm text-sub">Choose the other side of this transfer</legend>
            <div className="divide-y divide-subtle border-y border-subtle">
              {candidates.map((c) => (
                <label key={c.id} className="flex min-h-11 items-start gap-3 py-2.5 cursor-pointer">
                  <input
                    type="radio"
                    name={name}
                    value={c.id}
                    checked={chosen === c.id}
                    onChange={() => setChosen(c.id)}
                    className={`mt-1 shrink-0 ${checkboxClass}`}
                  />
                  <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-3 gap-y-1">
                    <span className="min-w-0">
                      <span className="block text-base text-main break-words">{payeeOf(c)}</span>
                      <span className="block text-sm text-sub break-words">
                        {accountName(c)} · {formatDate(c.transaction_date)}
                      </span>
                    </span>
                    <Money value={c.amount} signed />
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <InlineError message={saveError} />
      </div>
    </Dialog>
  );
};
