import React, { useEffect, useId, useRef, useState } from "react";
import { api, errorMessage } from "../../services/api";
import { PAYMENT_FREQUENCIES, paymentFrequencyMeta } from "../../constants/paymentFrequency";
import { Dialog } from "../common/Dialog";
import { NumberField } from "../common/NumberField";
import { formatDate, formatMoney } from "../../utils/format";
import { addMonthsIso, formatYearsMonths, todayIsoDate } from "../../utils/loanMath";
import { useLoanPaymentEstimate } from "./useLoanPaymentEstimate";
import { LoanField } from "./LoanField";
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
  inputClass,
  primaryButton,
  secondaryButton,
  selectClass,
} from "../common/ui";

type FieldErrors = Partial<Record<"amount" | "rate" | "payment" | "term", string>>;

interface DialogFooterProps {
  formId: string;
  saving: boolean;
  saveError: string | null;
  saveLabel: string;
  onClose: () => void;
  disabled?: boolean;
}

const DialogFooter: React.FC<DialogFooterProps> = ({
  formId,
  saving,
  saveError,
  saveLabel,
  onClose,
  disabled,
}) => (
  <>
    {saveError && (
      <p role="alert" className="w-full text-base md:text-sm text-negative break-words">
        {saveError}
      </p>
    )}
    <button type="button" onClick={onClose} className={secondaryButton}>
      Cancel
    </button>
    <button
      type="submit"
      form={formId}
      disabled={saving || disabled}
      aria-busy={saving}
      className={primaryButton}
    >
      {saving ? "Saving…" : saveLabel}
    </button>
  </>
);

interface UpdateBalanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  account: Account;
  currentTerm?: LoanTerm | null;
  onSaved: () => void;
}

export const UpdateBalanceModal: React.FC<UpdateBalanceModalProps> = (props) =>
  props.isOpen ? <UpdateBalanceDialog {...props} /> : null;

const UpdateBalanceDialog: React.FC<UpdateBalanceModalProps> = ({
  onClose,
  account,
  currentTerm,
  onSaved,
}) => {
  const formId = useId();
  const [asOfDate, setAsOfDate] = useState(todayIsoDate());
  const [amountOwing, setAmountOwing] = useState<number | null>(
    currentTerm?.balance_as_of ?? (Math.abs(account.current_balance) || null),
  );
  // Without a term yet, saving the checkpoint starts one, which needs these two.
  const [interestRate, setInterestRate] = useState<number | null>(account.interest_rate ?? null);
  const [payment, setPayment] = useState<number | null>(account.monthly_payment || null);
  const [alsoUpdateAccount, setAlsoUpdateAccount] = useState(true);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const clearError = (key: keyof FieldErrors) => setErrors((prev) => ({ ...prev, [key]: undefined }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    const next: FieldErrors = {};
    if (amountOwing === null || amountOwing < 0) next.amount = "Enter the amount owing on that date.";
    if (!currentTerm) {
      if (interestRate === null) next.rate = "Enter the interest rate.";
      if (payment === null || payment <= 0) next.payment = "Enter the payment amount.";
    }
    setErrors(next);
    setSaveError(null);
    if (Object.values(next).some(Boolean) || amountOwing === null) return;

    submitting.current = true;
    setSaving(true);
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
          interest_rate: interestRate as number,
          compounding: account.compounding ?? (account.type === "MORTGAGE" ? "SEMI_ANNUAL" : "MONTHLY"),
          payment_frequency: account.payment_frequency ?? "MONTHLY",
          payment: payment as number,
          escrow: account.type === "MORTGAGE" ? account.escrow_payment ?? undefined : undefined,
          term_months: account.loan_term_months ?? 60,
          amortization_months: account.loan_term_months ?? 60,
          update_account_balance: alsoUpdateAccount,
        });
      }
      onSaved();
      onClose();
    } catch (err) {
      setSaveError(`Couldn't save the balance. ${errorMessage(err)}`);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Update balance checkpoint"
      description={`Re-anchor ${account.name} to the amount owing on a recent statement or today.`}
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        <DialogFooter
          formId={formId}
          saving={saving}
          saveError={saveError}
          saveLabel="Save checkpoint"
          onClose={onClose}
        />
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate className="space-y-4">
        <LoanField label="Amount owing" error={errors.amount}>
          {(a11y) => (
            <NumberField
              {...a11y}
              step="0.01"
              min="0"
              inputMode="decimal"
              value={amountOwing}
              onValueChange={(v) => {
                setAmountOwing(v);
                clearError("amount");
              }}
              className={`${inputClass} tabular-nums`}
            />
          )}
        </LoanField>

        <LoanField label="As of date">
          {(a11y) => (
            <input
              {...a11y}
              type="date"
              required
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className={`${inputClass} tabular-nums`}
            />
          )}
        </LoanField>

        {!currentTerm && (
          <>
            <LoanField
              label="Interest rate (APR %)"
              hint="This loan has no term yet, so the checkpoint starts one."
              error={errors.rate}
            >
              {(a11y) => (
                <NumberField
                  {...a11y}
                  step="0.01"
                  min="0"
                  max="100"
                  inputMode="decimal"
                  value={interestRate}
                  onValueChange={(v) => {
                    setInterestRate(v);
                    clearError("rate");
                  }}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
            <LoanField label="Regular payment" error={errors.payment}>
              {(a11y) => (
                <NumberField
                  {...a11y}
                  step="0.01"
                  min="0.01"
                  inputMode="decimal"
                  value={payment}
                  onValueChange={(v) => {
                    setPayment(v);
                    clearError("payment");
                  }}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
          </>
        )}

        <label className="flex items-center gap-2.5 text-sm text-main cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={alsoUpdateAccount}
            onChange={(e) => setAlsoUpdateAccount(e.target.checked)}
            className={checkboxClass}
          />
          Also update account balance
        </label>
      </form>
    </Dialog>
  );
};

interface RenewTermModalProps {
  isOpen: boolean;
  onClose: () => void;
  account: Account;
  onSaved: () => void;
}

export const RenewTermModal: React.FC<RenewTermModalProps> = (props) =>
  props.isOpen ? <RenewTermDialog {...props} /> : null;

const RenewTermDialog: React.FC<RenewTermModalProps> = ({ onClose, account, onSaved }) => {
  const formId = useId();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [errors, setErrors] = useState<FieldErrors>({});
  const clearError = (key: keyof FieldErrors) => setErrors((prev) => ({ ...prev, [key]: undefined }));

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
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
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
        if (!cancelled) setLoadError(`Couldn't load the renewal details. ${errorMessage(err)}`);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [account.id, reloads]);

  const totalAmortMonths = (amortYears ?? 0) * 12 + (amortMonths ?? 0);
  const estimate = useLoanPaymentEstimate(
    payment === null && balanceAsOf !== null && balanceAsOf > 0 && interestRate !== null && totalAmortMonths > 0
      ? {
          principal: balanceAsOf,
          interest_rate: interestRate,
          compounding,
          payment_frequency: frequency,
          amortization_months: totalAmortMonths,
        }
      : null,
  );

  const freqMeta = paymentFrequencyMeta(frequency);
  const estPayment = estimate?.payment ?? null;
  const maturityPreview = termMonths ? addMonthsIso(startDate, termMonths) : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting.current) return;
    const next: FieldErrors = {};
    if (balanceAsOf === null || balanceAsOf < 0) next.amount = "Enter the amount owing.";
    if (interestRate === null) next.rate = "Enter the interest rate.";
    if (payment === null || payment <= 0) next.payment = "Enter the payment amount.";
    if (!termMonths) next.term = "Enter the term length in months.";
    setErrors(next);
    setSaveError(null);
    if (
      Object.values(next).some(Boolean) ||
      balanceAsOf === null ||
      interestRate === null ||
      payment === null ||
      !termMonths
    ) {
      return;
    }

    submitting.current = true;
    setSaving(true);
    try {
      const payload: LoanTermInput = {
        start_date: startDate,
        balance_as_of_date: balanceAsOfDate,
        balance_as_of: balanceAsOf,
        next_payment_date: nextPaymentDate || null,
        interest_rate: interestRate,
        compounding,
        payment_frequency: frequency,
        payment,
        escrow: account.type === "MORTGAGE" ? escrow ?? undefined : undefined,
        term_months: termMonths,
        amortization_months: totalAmortMonths > 0 ? totalAmortMonths : null,
      };
      await api.createLoanTerm(account.id, payload);
      onSaved();
      onClose();
    } catch (err) {
      setSaveError(`Couldn't save the term. ${errorMessage(err)}`);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const formReady = !loading && !loadError;

  return (
    <Dialog
      title="Start a new term"
      description={`Pre-filled from the end of ${account.name}’s current term. Adjust to match your renewal offer.`}
      size="lg"
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        formReady ? (
          <DialogFooter
            formId={formId}
            saving={saving}
            saveError={saveError}
            saveLabel="Save new term"
            onClose={onClose}
          />
        ) : (
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
        )
      }
    >
      {loading ? (
        <div role="status" className="py-12 text-center text-sm text-sub">
          Preparing renewal details…
        </div>
      ) : loadError ? (
        <div role="alert" className="rounded-lg bg-negative-subtle p-4">
          <p className="text-base md:text-sm text-main break-words">{loadError}</p>
          <button type="button" onClick={() => setReloads((n) => n + 1)} className={`${secondaryButton} mt-3`}>
            Retry
          </button>
        </div>
      ) : (
        <form id={formId} onSubmit={handleSubmit} noValidate className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LoanField label="Term start date">
              {(a11y) => (
                <input
                  {...a11y}
                  type="date"
                  required
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
            <LoanField
              label="Term length (months)"
              error={errors.term}
              hint={
                maturityPreview && termMonths
                  ? `${formatYearsMonths(termMonths)} · matures ${formatDate(maturityPreview)}`
                  : undefined
              }
            >
              {(a11y) => (
                <NumberField
                  {...a11y}
                  integer
                  min="1"
                  max="480"
                  value={termMonths}
                  onValueChange={(v) => {
                    setTermMonths(v);
                    clearError("term");
                  }}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LoanField label="Amount owing" error={errors.amount}>
              {(a11y) => (
                <NumberField
                  {...a11y}
                  step="0.01"
                  min="0"
                  inputMode="decimal"
                  value={balanceAsOf}
                  onValueChange={(v) => {
                    setBalanceAsOf(v);
                    clearError("amount");
                  }}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
            <LoanField label="As of date">
              {(a11y) => (
                <input
                  {...a11y}
                  type="date"
                  required
                  value={balanceAsOfDate}
                  onChange={(e) => setBalanceAsOfDate(e.target.value)}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LoanField label="Interest rate (APR %)" error={errors.rate}>
              {(a11y) => (
                <NumberField
                  {...a11y}
                  step="0.01"
                  min="0"
                  max="100"
                  inputMode="decimal"
                  value={interestRate}
                  onValueChange={(v) => {
                    setInterestRate(v);
                    clearError("rate");
                  }}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
            <LoanField label="Compounding">
              {(a11y) => (
                <select
                  {...a11y}
                  value={compounding}
                  onChange={(e) => setCompounding(e.target.value as LoanCompounding)}
                  className={selectClass}
                >
                  <option value="SEMI_ANNUAL">Semi-annual (Canadian fixed)</option>
                  <option value="MONTHLY">Monthly (variable / US)</option>
                </select>
              )}
            </LoanField>
          </div>

          <LoanField label="Payment frequency" hint={freqMeta.hint}>
            {(a11y) => (
              <select
                {...a11y}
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
            )}
          </LoanField>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <LoanField
                label={`${freqMeta.paymentLabel} (P&I)`}
                error={errors.payment}
                hint={
                  estPayment !== null && estPayment > 0 ? `Estimated: ${formatMoney(estPayment)}` : undefined
                }
              >
                {(a11y) => (
                  <NumberField
                    {...a11y}
                    step="0.01"
                    min="0.01"
                    inputMode="decimal"
                    placeholder={estPayment ? String(estPayment) : undefined}
                    value={payment}
                    onValueChange={(v) => {
                      setPayment(v);
                      clearError("payment");
                    }}
                    className={`${inputClass} tabular-nums`}
                  />
                )}
              </LoanField>
              {payment === null && estPayment !== null && estPayment > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPayment(estPayment);
                    clearError("payment");
                  }}
                  className={`${secondaryButton} mt-1 -ml-4`}
                >
                  Use {formatMoney(estPayment)}
                </button>
              )}
            </div>
            {account.type === "MORTGAGE" && (
              <LoanField label="Escrow per payment">
                {(a11y) => (
                  <NumberField
                    {...a11y}
                    step="0.01"
                    min="0"
                    inputMode="decimal"
                    placeholder="0.00"
                    value={escrow}
                    onValueChange={setEscrow}
                    className={`${inputClass} tabular-nums`}
                  />
                )}
              </LoanField>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <fieldset>
              <legend className={fieldLabel}>Total remaining amortization (optional)</legend>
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
            </fieldset>
            <LoanField label="Next payment date (optional)">
              {(a11y) => (
                <input
                  {...a11y}
                  type="date"
                  value={nextPaymentDate}
                  onChange={(e) => setNextPaymentDate(e.target.value)}
                  className={`${inputClass} tabular-nums`}
                />
              )}
            </LoanField>
          </div>
        </form>
      )}
    </Dialog>
  );
};
