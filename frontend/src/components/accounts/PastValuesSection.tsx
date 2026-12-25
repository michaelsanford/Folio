import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { Dialog } from "../common/Dialog";
import { Money } from "../common/Money";
import { NumberField } from "../common/NumberField";
import { formatDate, formatMoney, todayIsoDate } from "../../utils/format";
import { LoanField } from "../loans/LoanField";
import type { Account, AccountValuation } from "../../types";
import { dangerIconButton, inputClass, primaryButton, secondaryButton } from "../common/ui";

interface PastValuesSectionProps {
  account: Pick<Account, "id" | "currency">;
  canEdit: boolean;
  /** Called after a value is added or deleted, with the new current value if it changed. */
  onChanged: (current: AccountValuation | null) => void;
}

/** What a home, vehicle or other asset was worth on past dates, which the net worth chart is drawn from. */
export const PastValuesSection: React.FC<PastValuesSectionProps> = ({ account, canEdit, onChanged }) => {
  const { id: accountId, currency } = account;
  const baseId = useId();
  const formId = `${baseId}-form`;
  const headingId = `${baseId}-heading`;

  const [values, setValues] = useState<AccountValuation[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const latestLoad = useRef(0);

  const [formOpen, setFormOpen] = useState(false);
  const [date, setDate] = useState("");
  const [value, setValue] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const [valueError, setValueError] = useState<string | null>(null);

  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const turn = ++latestLoad.current;
    setLoadError(null);
    try {
      const loaded = await api.getAccountValuations(accountId);
      if (turn === latestLoad.current) setValues(loaded);
    } catch (err) {
      if (turn === latestLoad.current) setLoadError(`Couldn't load past values. ${errorMessage(err)}`);
    }
  }, [accountId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** "the $440,000 value on Mar 1, 2021": names a value in a sentence. */
  const describe = (v: AccountValuation) =>
    `the ${formatMoney(v.value, { cents: !Number.isInteger(v.value), currency })} value on ${formatDate(v.as_of_date)}`;

  const openForm = () => {
    setDate("");
    setValue(null);
    setNote("");
    setSaveError(null);
    setDateError(null);
    setValueError(null);
    setFormOpen(true);
  };

  const cancelDelete = (valuationId: string) => {
    setConfirmingId(null);
    setDeleteError(null);
    requestAnimationFrame(() => document.getElementById(`${baseId}-delete-${valuationId}`)?.focus());
  };

  const handleDelete = async (valuationId: string) => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteAccountValuation(accountId, valuationId);
      setConfirmingId(null);
      setValues((prev) => prev?.filter((v) => v.id !== valuationId) ?? null);
      void load();
      onChanged(null);
    } catch (err) {
      setDeleteError(`Couldn't delete the value. ${errorMessage(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    setSaveError(null);
    const badDate = !date ? "Enter the date." : date > todayIsoDate() ? "The date can't be in the future." : null;
    const badValue = value === null || value < 0 ? "Enter what it was worth." : null;
    setDateError(badDate);
    setValueError(badValue);
    if (badDate || badValue || value === null) return;
    submitting.current = true;
    setSaving(true);
    try {
      const saved = await api.saveAccountValuation(accountId, {
        as_of_date: date,
        value,
        note: note.trim() || null,
      });
      setFormOpen(false);
      void load();
      onChanged(saved.is_current ? saved : null);
    } catch (err) {
      setSaveError(`Couldn't save the value. ${errorMessage(err)}`);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const current = values?.find((v) => v.is_current);
  const dateHint =
    date && current && date >= current.as_of_date
      ? "This becomes the current value."
      : date && values?.some((v) => v.as_of_date === date)
        ? "This replaces the value already entered for this date."
        : null;

  return (
    <section aria-labelledby={headingId} className="mt-6 pt-6 border-t border-subtle space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-main">
            Past values
          </h3>
          <p className="mt-1 text-sm text-sub break-words">
            Add past values, such as what you paid, so the net worth chart can show its history.
          </p>
        </div>
        {canEdit && (
          <button type="button" onClick={openForm} className={secondaryButton}>
            <Plus className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
            Add value
          </button>
        )}
      </div>

      {loadError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-base md:text-sm text-negative">
          <p className="min-w-0 break-words">{loadError}</p>
          <button type="button" onClick={() => void load()} className={secondaryButton}>
            Retry
          </button>
        </div>
      )}

      {values === null ? (
        !loadError && (
          <p role="status" className="text-sm text-sub">
            Loading past values…
          </p>
        )
      ) : values.length === 0 ? (
        <p className="text-sm text-sub">No values yet.</p>
      ) : (
        <ul className="border-y border-subtle divide-y divide-subtle">
          {values.map((v) => {
            const valuationId = v.is_current ? null : v.id;
            if (valuationId && confirmingId === valuationId) {
              return (
                <li key={v.id ?? "current"} role="alert" className="my-2 rounded-lg bg-negative-subtle p-4">
                  <p className="text-base md:text-sm text-main break-words">
                    <span className="font-semibold">Delete {describe(v)}?</span> The net worth chart will stop
                    using it.
                  </p>
                  {deleteError && (
                    <p className="mt-2 text-base md:text-sm text-negative break-words">{deleteError}</p>
                  )}
                  <div className="mt-4 flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      autoFocus
                      onClick={() => cancelDelete(valuationId)}
                      className={secondaryButton}
                    >
                      Keep value
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(valuationId)}
                      disabled={deleting}
                      aria-busy={deleting}
                      className="h-11 md:h-10 px-5 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--fin-negative)] text-white text-base md:text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                      {deleting ? "Deleting…" : "Delete value"}
                    </button>
                  </div>
                </li>
              );
            }
            return (
              <li key={v.id ?? "current"} className="min-h-14 py-2 flex items-center justify-between gap-3">
                <div className="min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-sm text-sub tabular-nums">{formatDate(v.as_of_date)}</span>
                  <Money value={v.value} currency={currency} className="text-main font-medium" />
                  {v.is_current && <span className="text-sm text-sub">Current value</span>}
                  {v.note && <span className="min-w-0 text-sm text-sub break-words">{v.note}</span>}
                </div>
                {canEdit && valuationId && (
                  <button
                    type="button"
                    id={`${baseId}-delete-${valuationId}`}
                    onClick={() => {
                      setDeleteError(null);
                      setConfirmingId(valuationId);
                    }}
                    aria-label={`Delete ${describe(v)}`}
                    className={dangerIconButton}
                  >
                    <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {formOpen && (
        <Dialog
          title="Add value"
          description="What it was worth on a date, such as the day you bought it."
          onClose={() => setFormOpen(false)}
          dismissOnBackdrop={false}
          footer={
            <>
              {saveError && (
                <p role="alert" className="w-full text-base md:text-sm text-negative break-words">
                  {saveError}
                </p>
              )}
              <button type="button" onClick={() => setFormOpen(false)} className={secondaryButton}>
                Cancel
              </button>
              <button type="submit" form={formId} disabled={saving} aria-busy={saving} className={primaryButton}>
                {saving ? "Saving…" : "Save value"}
              </button>
            </>
          }
        >
          <form id={formId} onSubmit={handleSubmit} noValidate className="space-y-4">
            <LoanField label="Date" error={dateError} hint={dateHint}>
              {(a11y) => (
                <input
                  {...a11y}
                  type="date"
                  required
                  max={todayIsoDate()}
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setDateError(null);
                  }}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
            <LoanField label="Value" error={valueError}>
              {(a11y) => (
                <NumberField
                  {...a11y}
                  step="0.01"
                  min="0"
                  required
                  placeholder="0.00"
                  value={value}
                  onValueChange={(v) => {
                    setValue(v);
                    setValueError(null);
                  }}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
            <LoanField label="Note (optional)">
              {(a11y) => (
                <input
                  {...a11y}
                  type="text"
                  maxLength={200}
                  placeholder="e.g. Purchase price"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className={inputClass}
                />
              )}
            </LoanField>
          </form>
        </Dialog>
      )}
    </section>
  );
};
