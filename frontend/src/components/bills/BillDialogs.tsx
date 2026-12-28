import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, errorMessage } from "../../services/api";
import type { Account, Bill, BillCadence, Category } from "../../types";
import { isOpenAccount } from "../../utils/accounts";
import { todayIsoDate } from "../../utils/format";
import { Dialog } from "../common/Dialog";
import { NumberField } from "../common/NumberField";
import { Picker } from "../common/Picker";
import { fieldLabel, inputClass, primaryButton, secondaryButton } from "../common/ui";
import { CADENCE_LABEL, sortBillAccounts } from "./billText";

const MAX_NAME = 255;

const Failure: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <p role="alert" className="text-base md:text-sm text-negative break-words">
      {message}
    </p>
  ) : null;

/** False once the dialog has closed, so a late reply can't act on another one. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

interface SaveProps {
  onClose: () => void;
  /** Saved while the dialog was still open: close it and reload. */
  onSaved: (message: string) => void;
  /** Saved after the dialog was closed: only reload. */
  onLateSave: () => void;
}

/** Add a bill by hand (`bill` null), or change one that was confirmed or entered. */
export const BillDialog: React.FC<SaveProps & { bill: Bill | null; categories: Category[] }> = ({
  bill,
  categories,
  onClose,
  onSaved,
  onLateSave,
}) => {
  // A confirmed bill's amount and dates come from the history.
  const byHand = !bill || bill.status === "MANUAL";
  const formId = useId();
  const nameId = useId();
  const amountId = useId();
  const dateId = useId();
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [accountsError, setAccountsError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState("");
  const [name, setName] = useState(bill?.name ?? "");
  const [amount, setAmount] = useState<number | null>(bill?.amount ?? null);
  const [cadence, setCadence] = useState<BillCadence>(bill?.cadence ?? "MONTHLY");
  const [nextDate, setNextDate] = useState(bill ? (bill.next_date ?? "").slice(0, 10) : todayIsoDate());
  const [categoryId, setCategoryId] = useState(bill?.category_id ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const alive = useAlive();
  const adding = !bill;

  const loadAccounts = useCallback(async () => {
    setAccountsError(null);
    try {
      const all = await api.getAccounts(true);
      if (!alive.current) return;
      const open = sortBillAccounts(all.filter(isOpenAccount));
      setAccounts(open);
      setAccountId((current) => current || (open[0]?.id ?? ""));
    } catch (err) {
      if (alive.current) setAccountsError(`Couldn't load your accounts. ${errorMessage(err)}`);
    }
  }, [alive]);

  useEffect(() => {
    if (adding) void loadAccounts();
  }, [adding, loadAccounts]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending.current) return;
    const trimmed = name.trim();
    const problem =
      adding && !accountId
        ? "Choose an account."
        : !trimmed
          ? "Give the bill a name."
          : byHand && !(amount !== null && amount > 0)
            ? "Enter an amount greater than zero."
            : byHand && !nextDate
              ? "Enter the next date."
              : null;
    if (problem) {
      setError(problem);
      return;
    }
    sending.current = true;
    setSaving(true);
    setError(null);
    const shared = { name: trimmed, category_id: categoryId || null, cadence };
    try {
      if (!bill) {
        await api.createBill({ ...shared, account_id: accountId, amount: amount!, next_date: nextDate });
      } else {
        // The date shown may be moved by a short month or a late payment: sent
        // back untouched, it would become the bill's own due day.
        const moved = nextDate !== (bill.next_date ?? "").slice(0, 10);
        await api.updateBill(
          bill.id!,
          byHand ? { ...shared, amount: amount!, ...(moved ? { next_date: nextDate } : {}) } : shared,
        );
      }
      if (alive.current) onSaved(bill ? `Saved ${trimmed}.` : `Added ${trimmed}.`);
      else onLateSave();
    } catch (err) {
      if (!alive.current) return;
      setError(`Couldn't save the bill. ${errorMessage(err)}`);
      setSaving(false);
      sending.current = false;
    }
  };

  const expenseCategories = categories.filter((c) => c.type === "EXPENSE" || c.id === bill?.category_id);

  return (
    <Dialog
      title={bill ? "Edit bill" : "Add bill"}
      description={byHand ? undefined : "The amount and next date come from your history."}
      size="md"
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="submit" form={formId} disabled={saving} className={primaryButton}>
            {saving ? "Saving…" : bill ? "Save changes" : "Add bill"}
          </button>
        </>
      }
    >
      {/* Room for the lists to open inside the dialog. */}
      <form id={formId} onSubmit={submit} noValidate className="space-y-5 min-h-80">
        <Failure message={error} />
        {adding &&
          (accountsError ? (
            <div className="space-y-2">
              <Failure message={accountsError} />
              <button type="button" onClick={() => void loadAccounts()} className={secondaryButton}>
                Retry
              </button>
            </div>
          ) : accounts === null ? (
            <p role="status" className="text-base text-sub">
              Loading accounts…
            </p>
          ) : accounts.length === 0 ? (
            <p className="text-base text-sub break-words">Add an account first: a bill is paid from one.</p>
          ) : (
            <Picker
              label="Account"
              value={accountId}
              onChange={setAccountId}
              options={accounts.map((a) => ({ value: a.id, label: a.name }))}
            />
          ))}
        <div>
          <label htmlFor={nameId} className={fieldLabel}>
            Name
          </label>
          <input
            id={nameId}
            type="text"
            maxLength={MAX_NAME}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </div>
        {byHand && (
          <div>
            <label htmlFor={amountId} className={fieldLabel}>
              Amount
            </label>
            <NumberField
              id={amountId}
              min="0"
              step="0.01"
              value={amount}
              onValueChange={setAmount}
              className={inputClass}
            />
          </div>
        )}
        <Picker
          label="How often"
          value={cadence}
          onChange={(value) => setCadence(value as BillCadence)}
          options={Object.entries(CADENCE_LABEL).map(([value, label]) => ({ value, label }))}
        />
        {byHand && (
          <div>
            <label htmlFor={dateId} className={fieldLabel}>
              Next date
            </label>
            <input
              id={dateId}
              type="date"
              value={nextDate}
              onChange={(e) => setNextDate(e.target.value)}
              className={inputClass}
            />
          </div>
        )}
        <Picker
          label="Category (optional)"
          value={categoryId}
          onChange={setCategoryId}
          options={[
            { value: "", category: null, label: "No category" },
            ...expenseCategories.map((c) => ({ value: c.id, category: c })),
          ]}
        />
      </form>
    </Dialog>
  );
};

export const DeleteBillDialog: React.FC<SaveProps & { bill: Bill }> = ({ bill, onClose, onSaved, onLateSave }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const alive = useAlive();

  const confirm = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await api.deleteBill(bill.id!);
      if (alive.current) onSaved(`Deleted ${bill.name}.`);
      else onLateSave();
    } catch (err) {
      if (!alive.current) return;
      setError(`Couldn't delete the bill. ${errorMessage(err)}`);
      setBusy(false);
      sending.current = false;
    }
  };

  return (
    <Dialog
      title={`Delete ${bill.name}?`}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Keep it
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={busy}
            className={`${primaryButton} h-auto md:h-auto min-h-11 py-1 break-words`}
          >
            {busy ? "Deleting…" : "Delete bill"}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-base text-sub break-words">
        <p className="text-main">It comes out of the totals and the forecast. Your transactions stay as they are.</p>
        <p>This can't be undone.</p>
        <Failure message={error} />
      </div>
    </Dialog>
  );
};
