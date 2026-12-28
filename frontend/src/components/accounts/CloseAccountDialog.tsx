import React, { useEffect, useId, useState } from "react";
import type { Account } from "../../types";
import { api, errorMessage } from "../../services/api";
import { isAssetAccount, isInvestmentAccount } from "../../constants/canadianAccountTypes";
import { formatMoney, todayIsoDate } from "../../utils/format";
import { Dialog } from "../common/Dialog";
import { inputClass, primaryButton, secondaryButton } from "../common/ui";

/** What still has to leave the account before it can be closed, or null. */
function whatIsLeft(account: Account, holdings: number): string | null {
  if (holdings > 0) {
    return holdings === 1 ? "1 holding is still in it." : `${holdings} holdings are still in it.`;
  }
  const cents = Math.round(account.current_balance * 100);
  if (cents === 0) return null;
  const amount = formatMoney(Math.abs(cents) / 100, { currency: account.currency });
  if (!isAssetAccount(account.type)) {
    return cents > 0
      ? `${amount} is still owed on it. Pay it off or set the balance to zero first.`
      : `It is ${amount} in credit. Move it out or set the balance to zero first.`;
  }
  if (cents < 0) return `It is overdrawn by ${amount}. Bring the balance to zero first.`;
  return `${amount} is still in it. Move it out or set the balance to zero first.`;
}

interface Props {
  account: Account;
  onClose: () => void;
  onClosed: () => void;
}

export const CloseAccountDialog: React.FC<Props> = ({ account, onClose, onClosed }) => {
  const dateId = useId();
  const blockedId = useId();
  const [closedOn, setClosedOn] = useState(todayIsoDate());
  const [holdings, setHoldings] = useState<number | null>(isInvestmentAccount(account.type) ? null : 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isInvestmentAccount(account.type)) return;
    let cancelled = false;
    api
      .getHoldings(account.id)
      .then((list) => !cancelled && setHoldings(list.filter((h) => Number(h.quantity) > 0).length))
      // The server checks again, so not knowing doesn't block.
      .catch(() => !cancelled && setHoldings(0));
    return () => {
      cancelled = true;
    };
  }, [account.id, account.type]);

  const blocked = holdings === null ? null : whatIsLeft(account, holdings);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || blocked || holdings === null || !closedOn) return;
    setSaving(true);
    setError(null);
    try {
      await api.closeAccount(account.id, closedOn);
      onClosed();
    } catch (err) {
      setError(errorMessage(err, "The account could not be closed."));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={`Close ${account.name}?`}
      description="It leaves your lists and totals. Its history stays, and you can reopen it."
      onClose={onClose}
      size="sm"
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button
            type="submit"
            form={`${dateId}-form`}
            disabled={saving || holdings === null || blocked !== null || !closedOn}
            aria-busy={saving}
            aria-describedby={blocked ? blockedId : undefined}
            className={`${primaryButton} disabled:opacity-50 disabled:cursor-default`}
          >
            {saving ? "Closing…" : "Close account"}
          </button>
        </>
      }
    >
      <form id={`${dateId}-form`} onSubmit={handleSubmit} className="space-y-4 text-base">
        {blocked && (
          <p id={blockedId} className="rounded-lg bg-warning-subtle px-4 py-3 text-main break-words">
            {blocked}
          </p>
        )}
        <div>
          <label htmlFor={dateId} className="block text-sm text-sub mb-2">
            Closed on
          </label>
          <input
            id={dateId}
            type="date"
            required
            max={todayIsoDate()}
            value={closedOn}
            onChange={(e) => setClosedOn(e.target.value)}
            className={`${inputClass} tabular-nums`}
          />
        </div>
        {error && (
          <p role="alert" className="text-negative break-words">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
};
