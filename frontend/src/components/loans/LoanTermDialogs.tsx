import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import { api } from "../../services/api";
import { PAYMENT_FREQUENCIES, paymentFrequencyMeta } from "../../constants/paymentFrequency";
import { NumberField } from "../common/NumberField";
import { formatMoney } from "../../utils/format";
import { addMonthsIso, formatYearsMonths, todayIsoDate } from "../../utils/loanMath";
import { useLoanPaymentEstimate } from "./useLoanPaymentEstimate";
import type {
  Account,
  LoanCompounding,
  LoanTerm,
  LoanTermInput,
  PaymentFrequency,
} from "../../types";
import {
  checkboxClass,
  fieldLabel,
  iconButton,
  inputClass,
  modalOverlay,
  modalPanel,
  primaryButton,
  secondaryButton,
  selectClass,
} from "../common/ui";

interface UpdateBalanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  account: Account;
  currentTerm?: LoanTerm | null;
  onSaved: () => void;
}

export const UpdateBalanceModal: React.FC<UpdateBalanceModalProps> = ({
  isOpen,
  onClose,
  account,
  currentTerm,
  onSaved,
}) => {
  const [asOfDate, setAsOfDate] = useState(todayIsoDate());
  const [amountOwing, setAmountOwing] = useState<number | null>(
    currentTerm?.balance_as_of ?? (Math.abs(account.current_balance) || null),
  );
  const [alsoUpdateAccount, setAlsoUpdateAccount] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setAsOfDate(todayIsoDate());
    setAmountOwing(currentTerm?.balance_as_of ?? (Math.abs(account.current_balance) || null));
    setAlsoUpdateAccount(true);
    setError(null);
  }, [isOpen, account, currentTerm]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (amountOwing === null || amountOwing < 0) {
      setError("Enter the amount owing on that date.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (currentTerm) {
        await api.updateLoanTerm(account.id, currentTerm.id, {
          balance_as_of_date: asOfDate,
          balance_as_of: amountOwing,
          update_account_balance: alsoUpdateAccount,
        });
      } else {
        await api.createLoanTerm(account.id, {
          start_date: asOfDate,
          balance_as_of_date: asOfDate,
          balance_as_of: amountOwing,
          interest_rate: account.interest_rate ?? 0,
          compounding: account.compounding ?? (account.type === "MORTGAGE" ? "SEMI_ANNUAL" : "MONTHLY"),
          payment_frequency: account.payment_frequency ?? "MONTHLY",
          payment: account.monthly_payment || undefined,
          escrow: account.type === "MORTGAGE" ? account.escrow_payment ?? undefined : undefined,
          term_months: account.loan_term_months ?? 60,
          amortization_months: account.loan_term_months ?? 60,
          update_account_balance: alsoUpdateAccount,
        });
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update balance checkpoint.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={modalOverlay} role="dialog" aria-modal="true" aria-labelledby="update-balance-title">
      <div className={`${modalPanel} md:max-w-md`}>
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h3 id="update-balance-title" className="font-display text-xl font-semibold text-main">
              Update balance checkpoint
            </h3>
            <p className="text-sm text-sub mt-1">
              Re-anchor {account.name} to the amount owing on a recent statement or today.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={iconButton}>
            <X className="w-5 h-5" strokeWidth={1.75} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="checkpoint-balance-input" className={fieldLabel}>
              Amount owing
            </label>
            <NumberField
              id="checkpoint-balance-input"
              step="0.01"
              min="0"
              required
              value={amountOwing}
              onValueChange={setAmountOwing}
              className={`${inputClass} tabular-nums`}
            />
          </div>

          <div>
            <label htmlFor="checkpoint-date-input" className={fieldLabel}>
              As of date
            </label>
            <input
              id="checkpoint-date-input"
              type="date"
              required
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className={`${inputClass} tabular-nums`}
            />
          </div>

          <label className="flex items-center gap-2.5 text-sm text-main cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={alsoUpdateAccount}
              onChange={(e) => setAlsoUpdateAccount(e.target.checked)}
              className={checkboxClass}
            />
            Also update account balance
          </label>

          {error && (
            <p role="alert" className="text-sm text-negative">
              {error}
            </p>
          )}

          <div className="flex flex-wrap justify-end gap-2 pt-4">
            <button type="button" onClick={onClose} className={secondaryButton}>
              Cancel
            </button>
            <button type="submit" disabled={saving} className={primaryButton}>
              {saving ? "Saving…" : "Save checkpoint"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface RenewTermModalProps {
  isOpen: boolean;
  onClose: () => void;
  account: Account;
  onSaved: () => void;
}

export const RenewTermModal: React.FC<RenewTermModalProps> = ({
  isOpen,
  onClose,
  account,
  onSaved,
}) => {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [startDate, setStartDate] = useState(todayIsoDate());
  const [balanceAsOfDate, setBalanceAsOfDate] = useState(todayIsoDate());
  const [balanceAsOf, setBalanceAsOf] = useState<number | null>(null);
  const [nextPaymentDate, setNextPaymentDate] = useState("");
  const [interestRate, setInterestRate] = useState<number | null>(null);
  const [compounding, setCompounding] = useState<LoanCompounding>(
    account.type === "MORTGAGE" ? "SEMI_ANNUAL" : "MONTHLY",
  );
  const [frequency, setFrequency] = useState<PaymentFrequency>(account.payment_frequency ?? "MONTHLY");
  const [payment, setPayment] = useState<number | null>(null);
  const [escrow, setEscrow] = useState<number | null>(null);
  const [termMonths, setTermMonths] = useState<number | null>(60);
  const [amortYears, setAmortYears] = useState<number | null>(null);
  const [amortMonths, setAmortMonths] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getLoanRenewalDraft(account.id)
      .then((draft) => {
        if (cancelled) return;
        setStartDate(draft.start_date);
        setBalanceAsOfDate(draft.balance_as_of_date);
        setBalanceAsOf(draft.balance_as_of);
        setNextPaymentDate(draft.next_payment_date ?? "");
        setInterestRate(draft.interest_rate);
        setCompounding(draft.compounding);
        setFrequency(draft.payment_frequency);
        setPayment(draft.payment ?? null);
        setEscrow(draft.escrow ?? null);
        setTermMonths(draft.term_months);
        if (draft.amortization_months) {
          setAmortYears(Math.floor(draft.amortization_months / 12) || null);
          setAmortMonths(draft.amortization_months % 12 || null);
        } else {
          setAmortYears(null);
          setAmortMonths(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load renewal draft.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, account.id]);

  const totalAmortMonths = (amortYears ?? 0) * 12 + (amortMonths ?? 0);
  const estimate = useLoanPaymentEstimate(
    isOpen && payment === null && balanceAsOf !== null && balanceAsOf > 0 && interestRate !== null && totalAmortMonths > 0
      ? {
          principal: balanceAsOf,
          interest_rate: interestRate,
          compounding,
          payment_frequency: frequency,
          amortization_months: totalAmortMonths,
        }
      : null,
  );

  if (!isOpen) return null;

  const freqMeta = paymentFrequencyMeta(frequency);
  const estPayment = estimate?.payment ?? null;
  const maturityPreview = termMonths ? addMonthsIso(startDate, termMonths) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (balanceAsOf === null || interestRate === null || !termMonths) {
      setError("Enter balance, interest rate, and term length.");
      return;
    }
    if (balanceAsOf > 0 && payment === null && totalAmortMonths <= 0) {
      setError("Provide either the regular payment or the remaining amortization.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload: LoanTermInput = {
        start_date: startDate,
        balance_as_of_date: balanceAsOfDate,
        balance_as_of: balanceAsOf,
        next_payment_date: nextPaymentDate || null,
        interest_rate: interestRate,
        compounding,
        payment_frequency: frequency,
        payment: payment ?? undefined,
        escrow: account.type === "MORTGAGE" ? escrow ?? undefined : undefined,
        term_months: termMonths,
        amortization_months: totalAmortMonths > 0 ? totalAmortMonths : null,
      };
      await api.createLoanTerm(account.id, payload);
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save new term.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={modalOverlay} role="dialog" aria-modal="true" aria-labelledby="renew-term-title">
      <div className={`${modalPanel} md:max-w-xl`}>
        <div className="flex items-start justify-between gap-4 mb-6">
          <div>
            <h3 id="renew-term-title" className="font-display text-xl font-semibold text-main">
              Start a new term
            </h3>
            <p className="text-sm text-sub mt-1">
              Pre-filled from the end of {account.name}&rsquo;s current term. Adjust to match your renewal offer.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className={iconButton}>
            <X className="w-5 h-5" strokeWidth={1.75} />
          </button>
        </div>

        {loading ? (
          <div className="py-12 text-center text-sm text-sub">Preparing renewal details…</div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="renew-start-date" className={fieldLabel}>
                  Term start date
                </label>
                <input
                  id="renew-start-date"
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className={`${inputClass} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="renew-term-months" className={fieldLabel}>
                  Term length (months)
                </label>
                <NumberField
                  id="renew-term-months"
                  integer
                  min="1"
                  max="480"
                  required
                  value={termMonths}
                  onValueChange={setTermMonths}
                  className={`${inputClass} tabular-nums`}
                />
                {maturityPreview && termMonths && (
                  <p className="text-xs text-sub mt-1">
                    {formatYearsMonths(termMonths)} · matures {maturityPreview}
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="renew-balance" className={fieldLabel}>
                  Amount owing
                </label>
                <NumberField
                  id="renew-balance"
                  step="0.01"
                  min="0"
                  required
                  value={balanceAsOf}
                  onValueChange={setBalanceAsOf}
                  className={`${inputClass} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="renew-balance-date" className={fieldLabel}>
                  As of date
                </label>
                <input
                  id="renew-balance-date"
                  type="date"
                  required
                  value={balanceAsOfDate}
                  onChange={(e) => setBalanceAsOfDate(e.target.value)}
                  className={`${inputClass} tabular-nums`}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="renew-rate" className={fieldLabel}>
                  Interest rate (APR %)
                </label>
                <NumberField
                  id="renew-rate"
                  step="0.01"
                  min="0"
                  max="100"
                  required
                  value={interestRate}
                  onValueChange={setInterestRate}
                  className={`${inputClass} tabular-nums`}
                />
              </div>
              <div>
                <label htmlFor="renew-compounding" className={fieldLabel}>
                  Compounding
                </label>
                <select
                  id="renew-compounding"
                  value={compounding}
                  onChange={(e) => setCompounding(e.target.value as LoanCompounding)}
                  className={selectClass}
                >
                  <option value="SEMI_ANNUAL">Semi-annual (Canadian fixed)</option>
                  <option value="MONTHLY">Monthly (variable / US)</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="renew-frequency" className={fieldLabel}>
                Payment frequency
              </label>
              <select
                id="renew-frequency"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as PaymentFrequency)}
                className={selectClass}
              >
                {PAYMENT_FREQUENCIES.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-sub mt-1">{freqMeta.hint}</p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="renew-payment" className={fieldLabel}>
                  {freqMeta.paymentLabel} (P&amp;I)
                </label>
                <NumberField
                  id="renew-payment"
                  step="0.01"
                  min="0.01"
                  placeholder={estPayment ? String(estPayment) : "Leave blank to calculate"}
                  value={payment}
                  onValueChange={setPayment}
                  className={`${inputClass} tabular-nums`}
                />
                {estPayment !== null && estPayment > 0 && (
                  <p className="text-xs text-sub mt-1">
                    Estimated: {formatMoney(estPayment)}
                  </p>
                )}
              </div>
              {account.type === "MORTGAGE" && (
                <div>
                  <label htmlFor="renew-escrow" className={fieldLabel}>
                    Escrow per payment
                  </label>
                  <NumberField
                    id="renew-escrow"
                    step="0.01"
                    min="0"
                    placeholder="0.00"
                    value={escrow}
                    onValueChange={setEscrow}
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={fieldLabel}>Total remaining amortization</label>
                <div className="grid grid-cols-2 gap-2">
                  <NumberField
                    integer
                    min="0"
                    max="40"
                    placeholder="Years"
                    aria-label="Remaining amortization years"
                    value={amortYears}
                    onValueChange={setAmortYears}
                    className={`${inputClass} tabular-nums`}
                  />
                  <NumberField
                    integer
                    min="0"
                    max="11"
                    placeholder="Months"
                    aria-label="Remaining amortization months"
                    value={amortMonths}
                    onValueChange={setAmortMonths}
                    className={`${inputClass} tabular-nums`}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="renew-next-payment" className={fieldLabel}>
                  Next payment date (optional)
                </label>
                <input
                  id="renew-next-payment"
                  type="date"
                  value={nextPaymentDate}
                  onChange={(e) => setNextPaymentDate(e.target.value)}
                  className={`${inputClass} tabular-nums`}
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="text-sm text-negative">
                {error}
              </p>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-4">
              <button type="button" onClick={onClose} className={secondaryButton}>
                Cancel
              </button>
              <button type="submit" disabled={saving} className={primaryButton}>
                {saving ? "Saving…" : "Save new term"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
