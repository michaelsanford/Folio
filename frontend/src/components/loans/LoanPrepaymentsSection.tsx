import React, { useEffect, useState } from "react";
import { Edit2, Plus, Trash2, X } from "lucide-react";
import { api } from "../../services/api";
import { Money } from "../common/Money";
import { NumberField } from "../common/NumberField";
import { formatMoney } from "../../utils/format";
import { formatYearsMonths, todayIsoDate } from "../../utils/loanMath";
import type { LoanPrepayment, LoanPrepaymentInput, PrepaymentType } from "../../types";
import {
  dangerIconButton,
  fieldLabel,
  iconButton,
  infoChip,
  inputClass,
  modalOverlay,
  modalPanel,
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
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<LoanPrepayment | null>(null);

  const [type, setType] = useState<PrepaymentType>("LUMP_SUM");
  const [amount, setAmount] = useState<number | null>(null);
  const [effectiveDate, setEffectiveDate] = useState(todayIsoDate());
  const [endDate, setEndDate] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!modalOpen) return;
    if (editing) {
      setType(editing.type);
      setAmount(editing.amount);
      setEffectiveDate(editing.effective_date);
      setEndDate(editing.end_date ?? "");
      setNote(editing.note ?? "");
    } else {
      setType("LUMP_SUM");
      setAmount(null);
      setEffectiveDate(todayIsoDate());
      setEndDate("");
      setNote("");
    }
    setError(null);
  }, [modalOpen, editing]);

  const openAdd = () => {
    setEditing(null);
    setModalOpen(true);
  };

  const openEdit = (prep: LoanPrepayment) => {
    setEditing(prep);
    setModalOpen(true);
  };

  const handleDelete = async (prep: LoanPrepayment) => {
    try {
      await api.deleteLoanPrepayment(accountId, prep.id);
      onChanged();
    } catch (err) {
      console.error("Failed to delete prepayment:", err);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amount === null || amount <= 0) {
      setError("Enter a positive prepayment amount.");
      return;
    }
    if (type !== "LUMP_SUM" && endDate && endDate < effectiveDate) {
      setError("End date cannot be before start date.");
      return;
    }
    setSaving(true);
    setError(null);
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
      setError(err instanceof Error ? err.message : "Could not save prepayment.");
    } finally {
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
          <button type="button" onClick={openAdd} className={secondaryButton}>
            <Plus className="w-4 h-4" strokeWidth={1.75} />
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
              {baselinePayoffDate ? ` (vs. ${baselinePayoffDate})` : ""}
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
                      ? `on ${prep.effective_date}`
                      : prep.end_date
                        ? `${prep.effective_date} to ${prep.end_date}`
                        : `from ${prep.effective_date}`}
                  </span>
                  {prep.note && (
                    <span className="text-sm text-sub break-words">· {prep.note}</span>
                  )}
                </div>

                {canEdit && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEdit(prep)}
                      aria-label={`Edit ${meta.shortLabel}`}
                      className={iconButton}
                    >
                      <Edit2 className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(prep)}
                      aria-label={`Delete ${meta.shortLabel}`}
                      className={dangerIconButton}
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {modalOpen && (
        <div
          className={modalOverlay}
          role="dialog"
          aria-modal="true"
          aria-labelledby="prepayment-modal-title"
        >
          <div className={`${modalPanel} md:max-w-md`}>
            <div className="flex items-start justify-between gap-4 mb-6">
              <div>
                <h3 id="prepayment-modal-title" className="font-display text-xl font-semibold text-main">
                  {editing ? "Edit prepayment" : "Add prepayment"}
                </h3>
                <p className="text-sm text-sub mt-1">{activeMeta.hint}</p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close"
                className={iconButton}
              >
                <X className="w-5 h-5" strokeWidth={1.75} />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <span id="prep-type-label" className={fieldLabel}>
                  Prepayment type
                </span>
                <div
                  role="radiogroup"
                  aria-labelledby="prep-type-label"
                  className="grid grid-cols-1 sm:grid-cols-3 gap-1 p-1 rounded-lg bg-surface-subtle"
                >
                  {PREPAYMENT_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={type === opt.value}
                      onClick={() => setType(opt.value)}
                      className={`min-h-10 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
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

              <div>
                <label htmlFor="prep-amount" className={fieldLabel}>
                  Amount
                </label>
                <NumberField
                  id="prep-amount"
                  step="0.01"
                  min="0.01"
                  required
                  placeholder={type === "RECURRING_EXTRA" ? "150.00" : "5000.00"}
                  value={amount}
                  onValueChange={setAmount}
                  className={`${inputClass} tabular-nums`}
                />
              </div>

              <div className={type === "LUMP_SUM" ? "" : "grid grid-cols-1 sm:grid-cols-2 gap-4"}>
                <div>
                  <label htmlFor="prep-effective-date" className={fieldLabel}>
                    {type === "LUMP_SUM" ? "Date" : "Start date"}
                  </label>
                  <input
                    id="prep-effective-date"
                    type="date"
                    required
                    value={effectiveDate}
                    onChange={(e) => setEffectiveDate(e.target.value)}
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
                {type !== "LUMP_SUM" && (
                  <div>
                    <label htmlFor="prep-end-date" className={fieldLabel}>
                      End date (optional)
                    </label>
                    <input
                      id="prep-end-date"
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className={`${inputClass} tabular-nums`}
                    />
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="prep-note" className={fieldLabel}>
                  Note (optional)
                </label>
                <input
                  id="prep-note"
                  type="text"
                  maxLength={200}
                  placeholder="e.g. Annual bonus, payment top-up"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  className={inputClass}
                />
              </div>

              {error && (
                <p role="alert" className="text-sm text-negative">
                  {error}
                </p>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-4">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className={secondaryButton}
                >
                  Cancel
                </button>
                <button type="submit" disabled={saving} className={primaryButton}>
                  {saving ? "Saving…" : editing ? "Save changes" : "Add prepayment"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};
