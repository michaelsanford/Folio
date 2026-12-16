import React, { useId, useRef, useState } from "react";
import { Edit2, Plus, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { Dialog } from "../common/Dialog";
import { Money } from "../common/Money";
import { NumberField } from "../common/NumberField";
import { formatDate, formatMoney } from "../../utils/format";
import { formatYearsMonths, todayIsoDate } from "../../utils/loanMath";
import { LoanField } from "./LoanField";
import type { LoanPrepayment, LoanPrepaymentInput, PrepaymentType } from "../../types";
import {
  dangerIconButton,
  fieldLabel,
  iconButton,
  infoChip,
  inputClass,
  primaryButton,
  secondaryButton,
  section,
  sectionHeader,
  sectionSub,
  sectionTitle,
} from "../common/ui";

const PREPAYMENT_OPTIONS: ReadonlyArray<{
  value: PrepaymentType;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    value: "LUMP_SUM",
    label: "One-time lump sum",
    shortLabel: "Lump sum",
    hint: "A single extra principal payment on a specific date.",
  },
  {
    value: "ANNUAL_LUMP_SUM",
    label: "Annual lump sum",
    shortLabel: "Annual lump sum",
    hint: "Repeats every year on the same month and day.",
  },
  {
    value: "RECURRING_EXTRA",
    label: "Extra per payment",
    shortLabel: "Extra / payment",
    hint: "Added onto every regular scheduled payment.",
  },
];

function typeMeta(type: PrepaymentType) {
  return PREPAYMENT_OPTIONS.find((o) => o.value === type) ?? PREPAYMENT_OPTIONS[0];
}

/** "the $5,000 prepayment on Mar 1, 2027": names a prepayment in a sentence. */
function describePrepayment(prep: LoanPrepayment): string {
  const amount = formatMoney(prep.amount, { cents: !Number.isInteger(prep.amount) });
  const date = formatDate(prep.effective_date);
  switch (prep.type) {
    case "LUMP_SUM":
      return `the ${amount} prepayment on ${date}`;
    case "ANNUAL_LUMP_SUM":
      return `the ${amount} annual prepayment from ${date}`;
    default:
      return `the ${amount} extra per payment from ${date}`;
  }
}

interface LoanPrepaymentsSectionProps {
  accountId: string;
  prepayments: LoanPrepayment[];
  totalPrepayments: number;
  interestSaved: number;
  monthsSaved: number;
  baselinePayoffDate: string | null;
  canEdit: boolean;
  onChanged: () => void;
}

export const LoanPrepaymentsSection: React.FC<LoanPrepaymentsSectionProps> = ({
  accountId,
  prepayments,
  totalPrepayments,
  interestSaved,
  monthsSaved,
  baselinePayoffDate,
  canEdit,
  onChanged,
}) => {
  const formId = useId();
  const typeLabelId = useId();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<LoanPrepayment | null>(null);

  const [type, setType] = useState<PrepaymentType>("LUMP_SUM");
  const [amount, setAmount] = useState<number | null>(null);
  const [effectiveDate, setEffectiveDate] = useState(todayIsoDate());
  const [endDate, setEndDate] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [amountError, setAmountError] = useState<string | null>(null);
  const [endDateError, setEndDateError] = useState<string | null>(null);

  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const openForm = (prep: LoanPrepayment | null) => {
    setEditing(prep);
    setType(prep?.type ?? "LUMP_SUM");
    setAmount(prep?.amount ?? null);
    setEffectiveDate(prep?.effective_date ?? todayIsoDate());
    setEndDate(prep?.end_date ?? "");
    setNote(prep?.note ?? "");
    setSaveError(null);
    setAmountError(null);
    setEndDateError(null);
    setModalOpen(true);
  };

  const askDelete = (prep: LoanPrepayment) => {
    setDeleteError(null);
    setConfirmingId(prep.id);
  };

  const cancelDelete = (prep: LoanPrepayment) => {
    setConfirmingId(null);
    setDeleteError(null);
    requestAnimationFrame(() => document.getElementById(`prep-delete-${prep.id}`)?.focus());
  };

  const handleDelete = async (prep: LoanPrepayment) => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteLoanPrepayment(accountId, prep.id);
      setConfirmingId(null);
      onChanged();
    } catch (err) {
      setDeleteError(`Couldn't delete the prepayment. ${errorMessage(err)}`);
    } finally {
      setDeleting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    setSaveError(null);
    const badAmount = amount === null || amount <= 0;
    const badEnd = type !== "LUMP_SUM" && !!endDate && endDate < effectiveDate;
    setAmountError(badAmount ? "Enter the prepayment amount." : null);
    setEndDateError(badEnd ? "The end date can't be before the start date." : null);
    if (badAmount || badEnd || amount === null) return;
    submitting.current = true;
    setSaving(true);
    try {
      const payload: LoanPrepaymentInput = {
        type,
        amount,
        effective_date: effectiveDate,
        end_date: type === "LUMP_SUM" ? null : endDate || null,
        note: note.trim() || null,
      };
      if (editing) {
        await api.updateLoanPrepayment(accountId, editing.id, payload);
      } else {
        await api.createLoanPrepayment(accountId, payload);
      }
      setModalOpen(false);
      onChanged();
    } catch (err) {
      setSaveError(`Couldn't save the prepayment. ${errorMessage(err)}`);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const activeMeta = typeMeta(type);

  return (
    <section className={section}>
      <div className={`flex flex-wrap items-start justify-between gap-4 ${sectionHeader}`}>
        <div>
          <h2 className={sectionTitle}>Prepayments &amp; lump sums</h2>
          <p className={sectionSub}>
            Extra principal payments go straight toward your balance and shorten your amortization
          </p>
        </div>
        {canEdit && (
          <button type="button" onClick={() => openForm(null)} className={secondaryButton}>
            <Plus className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
            Add prepayment
          </button>
        )}
      </div>

      {(interestSaved > 0 || totalPrepayments > 0) && (
        <div className="mb-4 rounded-xl bg-accent-subtle px-4 py-3 text-sm text-main flex flex-wrap items-center gap-x-6 gap-y-1">
          <span>
            Upcoming extra principal:{" "}
            <strong className="tabular-nums font-semibold">{formatMoney(totalPrepayments)}</strong>
          </span>
          {interestSaved > 0 && (
            <span>
              Interest saved:{" "}
              <strong className="tabular-nums font-semibold text-positive">
                {formatMoney(interestSaved)}
              </strong>
            </span>
          )}
          {monthsSaved > 0 && (
            <span>
              Time saved:{" "}
              <strong className="tabular-nums font-semibold">
                {formatYearsMonths(monthsSaved)}
              </strong>
              {baselinePayoffDate ? ` (vs. ${formatDate(baselinePayoffDate)})` : ""}
            </span>
          )}
        </div>
      )}

      {prepayments.length === 0 ? (
        <p className="text-sm text-sub">
          No prepayments scheduled yet. Add a lump sum, annual prepayment, or recurring extra per payment to see how much interest and time it saves.
        </p>
      ) : (
        <div className="border-y border-subtle divide-y divide-subtle">
          {prepayments.map((prep) => {
            const meta = typeMeta(prep.type);
            if (confirmingId === prep.id) {
              return (
                <div key={prep.id} role="alert" className="my-2 rounded-lg bg-negative-subtle p-4">
                  <p className="text-base md:text-sm text-main break-words">
                    <span className="font-semibold">Delete {describePrepayment(prep)}?</span> It will stop
                    counting toward your payoff.
                  </p>
                  {deleteError && (
                    <p className="mt-2 text-base md:text-sm text-negative break-words">{deleteError}</p>
                  )}
                  <div className="mt-4 flex flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      autoFocus
                      onClick={() => cancelDelete(prep)}
                      className={secondaryButton}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(prep)}
                      disabled={deleting}
                      aria-busy={deleting}
                      className="h-11 md:h-10 px-5 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--fin-negative)] text-white text-base md:text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                      {deleting ? "Deleting…" : "Delete for good"}
                    </button>
                  </div>
                </div>
              );
            }
            return (
              <div
                key={prep.id}
                className="py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className={`${infoChip} bg-surface-subtle text-xs`}>
                    {meta.shortLabel}
                  </span>
                  <Money value={prep.amount} className="text-main font-medium" />
                  <span className="text-sm text-sub tabular-nums">
                    {prep.type === "LUMP_SUM"
                      ? `on ${formatDate(prep.effective_date)}`
                      : prep.end_date
                        ? `${formatDate(prep.effective_date)} to ${formatDate(prep.end_date)}`
                        : `from ${formatDate(prep.effective_date)}`}
                  </span>
                  {prep.note && (
                    <span className="text-sm text-sub break-words">· {prep.note}</span>
                  )}
                </div>

                {canEdit && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openForm(prep)}
                      aria-label={`Edit ${describePrepayment(prep)}`}
                      className={iconButton}
                    >
                      <Edit2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      id={`prep-delete-${prep.id}`}
                      onClick={() => askDelete(prep)}
                      aria-label={`Delete ${describePrepayment(prep)}`}
                      className={dangerIconButton}
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {modalOpen && (
        <Dialog
          title={editing ? "Edit prepayment" : "Add prepayment"}
          description={activeMeta.hint}
          onClose={() => setModalOpen(false)}
          dismissOnBackdrop={false}
          footer={
            <>
              {saveError && (
                <p role="alert" className="w-full text-base md:text-sm text-negative break-words">
                  {saveError}
                </p>
              )}
              <button type="button" onClick={() => setModalOpen(false)} className={secondaryButton}>
                Cancel
              </button>
              <button
                type="submit"
                form={formId}
                disabled={saving}
                aria-busy={saving}
                className={primaryButton}
              >
                {saving ? "Saving…" : editing ? "Save changes" : "Add prepayment"}
              </button>
            </>
          }
        >
          <form id={formId} onSubmit={handleSubmit} noValidate className="space-y-4">
            <div>
              <span id={typeLabelId} className={fieldLabel}>
                Prepayment type
              </span>
              <div
                role="group"
                aria-labelledby={typeLabelId}
                className="grid grid-cols-1 sm:grid-cols-3 gap-1 p-1 rounded-lg bg-surface-subtle"
              >
                {PREPAYMENT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={type === opt.value}
                    onClick={() => setType(opt.value)}
                    className={`min-h-11 md:min-h-10 px-2.5 py-1.5 rounded-md text-sm font-medium transition-colors cursor-pointer break-words ${
                      type === opt.value
                        ? "bg-accent-subtle text-accent-subtle font-semibold"
                        : "text-sub hover:text-main"
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            <LoanField label="Amount" error={amountError}>
              {(a11y) => (
                <NumberField
                  {...a11y}
                  step="0.01"
                  min="0.01"
                  inputMode="decimal"
                  placeholder={type === "RECURRING_EXTRA" ? "150.00" : "5000.00"}
                  value={amount}
                  onValueChange={(v) => {
                    setAmount(v);
                    setAmountError(null);
                  }}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>

            <div className={type === "LUMP_SUM" ? "" : "grid grid-cols-1 sm:grid-cols-2 gap-4"}>
              <LoanField label={type === "LUMP_SUM" ? "Date" : "Start date"}>
                {(a11y) => (
                  <input
                    {...a11y}
                    type="date"
                    required
                    value={effectiveDate}
                    onChange={(e) => setEffectiveDate(e.target.value)}
                    className={`${inputClass} tabular-nums`}
                  />
                )}
              </LoanField>
              {type !== "LUMP_SUM" && (
                <LoanField label="End date (optional)" error={endDateError}>
                  {(a11y) => (
                    <input
                      {...a11y}
                      type="date"
                      value={endDate}
                      onChange={(e) => {
                        setEndDate(e.target.value);
                        setEndDateError(null);
                      }}
                      className={`${inputClass} tabular-nums`}
                    />
                  )}
                </LoanField>
              )}
            </div>

            <LoanField label="Note (optional)">
              {(a11y) => (
                <input
                  {...a11y}
                  type="text"
                  maxLength={200}
                  placeholder="e.g. Annual bonus, payment top-up"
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
