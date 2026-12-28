import React, { useId, useState } from "react";
import type { Account, HoldingValuation, InvestmentActivity, InvestmentActivityType } from "../../types";
import { api, errorMessage } from "../../services/api";
import { formatMoney, formatNumber, todayIsoDate } from "../../utils/format";
import { normalizeAmount } from "../../utils/parseAmount";
import { Dialog } from "../common/Dialog";
import { checkboxClass, inputClass, labelText, primaryButton, secondaryButton } from "../common/ui";

export const ACTIVITY_LABELS: Record<InvestmentActivityType, string> = {
  CONTRIBUTION: "Contribution",
  WITHDRAWAL: "Withdrawal",
  SELL: "Sale",
  DIVIDEND: "Dividend",
  FEE: "Fee",
  BUY: "Purchase",
};

/** A purchase is recorded by adding a holding, so it isn't offered here. */
const RECORDABLE = ["CONTRIBUTION", "WITHDRAWAL", "SELL", "DIVIDEND", "FEE"] as const;
const MONEY_IN: InvestmentActivityType[] = ["CONTRIBUTION", "DIVIDEND", "SELL"];

/** A stored decimal as someone would type it: "2.50000000" -> "2.5". */
const plain = (value: string) => (value.includes(".") ? value.replace(/\.?0+$/, "") : value);

/** Uninvested cash, which can't be sold. */
export const isCashHolding = (h: HoldingValuation) => h.asset_class === "CASH";

interface Props {
  account: Account;
  holdings: HoldingValuation[];
  /** Uninvested cash in the account's currency. */
  cash: number;
  hasCashPosition: boolean;
  /** Editing this one; otherwise recording a new one. */
  activity?: InvestmentActivity;
  /** Start as a sale of this position. */
  sellSymbol?: string;
  onClose: () => void;
  /** Saved: reload, then close. */
  onSaved: (message: string) => Promise<void>;
}

export const ActivityDialog: React.FC<Props> = ({
  account,
  holdings,
  cash,
  hasCashPosition,
  activity,
  sellSymbol,
  onClose,
  onSaved,
}) => {
  const uid = useId();
  const currency = account.currency;
  const before = {
    quantity: activity?.quantity ? plain(activity.quantity) : "",
    amount: activity ? String(Math.abs(activity.amount)) : "",
    fee: activity?.fee ? String(activity.fee) : "",
  };
  const [type, setType] = useState<InvestmentActivityType>(activity?.type ?? (sellSymbol ? "SELL" : "CONTRIBUTION"));
  const [date, setDate] = useState(activity?.trade_date ?? todayIsoDate());
  const [symbol, setSymbol] = useState(activity?.symbol ?? sellSymbol ?? "");
  const [quantity, setQuantity] = useState(before.quantity);
  const [amount, setAmount] = useState(before.amount);
  const [fee, setFee] = useState(before.fee);
  const [notes, setNotes] = useState(activity?.notes ?? "");
  // What the person chose; until then the default follows the type.
  const [cashChoice, setCashChoice] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const noteOnly = activity?.type === "BUY";
  const moneyIn = MONEY_IN.includes(type);
  const positions = holdings.filter((h) => !isCashHolding(h));
  const position = positions.find((h) => h.symbol === symbol);
  // Units a sale being edited already took are its own to sell again.
  const held =
    (position ? Number(position.quantity) : 0) +
    (activity?.reduces_holding ? Number(activity.quantity ?? 0) : 0);
  // A balance with no holdings behind it: cash alone would replace it.
  const tracksCash = hasCashPosition || holdings.length > 0 || Number(account.current_balance) === 0;
  const usesCash = tracksCash && (cashChoice ?? activity?.affects_cash ?? (type === "SELL" || hasCashPosition));
  // Cash the activity being edited already took is available to it again.
  const available = cash + (activity?.affects_cash ? Math.max(0, activity.fee - activity.amount) : 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);
    // An untouched field keeps its stored figure, whatever the number format.
    const read = (text: string, stored: string) => (text === stored ? text : normalizeAmount(text));
    const sale = type === "SELL";
    const units = sale ? read(quantity.trim(), before.quantity) : null;
    const total = read(amount.trim(), before.amount);
    const commission = sale ? (fee.trim() ? read(fee.trim(), before.fee) : "0") : null;
    const fail = (message: string) => setError(message);
    if (!noteOnly) {
      if (sale && !symbol) return fail("Choose the position you sold.");
      if (sale && !(units !== null && Number(units) > 0)) {
        return fail("Couldn't read the units. Write them as a number above zero, such as 12.5.");
      }
      if (total === null || total.startsWith("-") || (!sale && Number(total) === 0)) {
        return fail("Couldn't read the amount. Write it as a positive number, such as 1234.50.");
      }
      if (sale && (commission === null || commission.startsWith("-"))) {
        return fail("Couldn't read the commission. Write it as a positive number, such as 9.99.");
      }
      if (!date || date > todayIsoDate()) return fail("Choose today or an earlier date.");
    }
    const signed = total !== null && !moneyIn && Number(total) !== 0 ? `-${total}` : total;
    const note = notes.trim();

    setSaving(true);
    try {
      if (noteOnly) {
        await api.updateInvestmentActivity(activity.id, { notes: note || null });
      } else if (activity) {
        await api.updateInvestmentActivity(activity.id, {
          trade_date: date,
          amount: signed!,
          ...(sale ? { quantity: units!, fee: commission! } : {}),
          notes: note || null,
          affects_cash: usesCash,
        });
      } else {
        await api.createInvestmentActivity({
          account_id: account.id,
          type,
          trade_date: date,
          amount: signed!,
          ...(sale ? { symbol, quantity: units!, fee: commission! } : {}),
          ...(type === "DIVIDEND" && symbol ? { symbol } : {}),
          ...(note ? { notes: note } : {}),
          affects_cash: usesCash,
        });
      }
      await onSaved(`${activity ? "Saved" : "Recorded"} the ${ACTIVITY_LABELS[type].toLowerCase()}.`);
    } catch (err) {
      setError(`Couldn't save this. ${errorMessage(err)}`);
      setSaving(false);
    }
  };

  const label = `block ${labelText} mb-1`;
  const figure = `${inputClass} tabular-nums`;
  const fixed = "text-base text-main break-words";
  const formId = `${uid}-form`;

  return (
    <Dialog
      title={activity ? `Edit ${ACTIVITY_LABELS[activity.type].toLowerCase()}` : "Record activity"}
      description={`In ${account.name}`}
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        <>
          {error && (
            <p role="alert" className="w-full text-base md:text-sm text-negative break-words">
              {error}
            </p>
          )}
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="submit" form={formId} disabled={saving} aria-busy={saving} className={primaryButton}>
            {saving ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
        {noteOnly ? (
          <p className="text-sm text-sub break-words">
            Only the note on a purchase can be changed. To change anything else, delete it and add the holding again.
          </p>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {!activity && (
                <div>
                  <label htmlFor={`${uid}-type`} className={label}>Type</label>
                  <select
                    id={`${uid}-type`}
                    value={type}
                    onChange={(e) => {
                      setType(e.target.value as InvestmentActivityType);
                      setCashChoice(null);
                      setError(null);
                    }}
                    className={`${inputClass} cursor-pointer`}
                  >
                    {RECORDABLE.map((t) => (
                      <option key={t} value={t}>{ACTIVITY_LABELS[t]}</option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label htmlFor={`${uid}-date`} className={label}>Date</label>
                <input
                  id={`${uid}-date`}
                  type="date"
                  required
                  max={todayIsoDate()}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className={figure}
                />
              </div>
            </div>

            {activity && activity.symbol ? (
              <p className={fixed}>
                Position: <span className="font-mono">{activity.symbol}</span>
              </p>
            ) : !activity && (type === "SELL" || type === "DIVIDEND") ? (
              <div>
                <label htmlFor={`${uid}-position`} className={label}>
                  {type === "SELL" ? "Position" : "Position (optional)"}
                </label>
                <select
                  id={`${uid}-position`}
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                  className={`${inputClass} cursor-pointer`}
                >
                  <option value="">{type === "SELL" ? "Choose a position" : "No particular position"}</option>
                  {positions.map((h) => (
                    <option key={h.holding_id} value={h.symbol}>
                      {h.name ? `${h.symbol} · ${h.name}` : h.symbol}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {type === "SELL" && (
              <div>
                <label htmlFor={`${uid}-units`} className={label}>Units sold</label>
                <input
                  id={`${uid}-units`}
                  inputMode="decimal"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  aria-describedby={position ? `${uid}-held` : undefined}
                  className={figure}
                />
                {position && (
                  <p id={`${uid}-held`} className="mt-1 text-sm text-sub break-words">
                    of {formatNumber(held, 8)} held
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label htmlFor={`${uid}-amount`} className={label}>
                  {type === "SELL" ? "Total received" : "Amount"} ({currency})
                </label>
                <input
                  id={`${uid}-amount`}
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  aria-describedby={type === "SELL" ? `${uid}-gross` : undefined}
                  className={figure}
                />
                {type === "SELL" && (
                  <p id={`${uid}-gross`} className="mt-1 text-sm text-sub break-words">
                    Before the commission is taken off.
                  </p>
                )}
              </div>
              {type === "SELL" && (
                <div>
                  <label htmlFor={`${uid}-fee`} className={label}>Commission</label>
                  <input
                    id={`${uid}-fee`}
                    inputMode="decimal"
                    value={fee}
                    onChange={(e) => setFee(e.target.value)}
                    placeholder="0"
                    className={figure}
                  />
                </div>
              )}
            </div>

            {tracksCash && <div>
              <label className="flex items-start gap-3 min-h-11 md:min-h-0 py-2 text-base md:text-sm text-main cursor-pointer">
                <input
                  type="checkbox"
                  checked={usesCash}
                  onChange={(e) => setCashChoice(e.target.checked)}
                  className={`${checkboxClass} shrink-0 mt-0.5`}
                />
                <span className="min-w-0 break-words">
                  {moneyIn
                    ? "Add it to cash in this account"
                    : `Take it from cash in this account (${formatMoney(available, { currency })} available)`}
                </span>
              </label>
              {type === "SELL" && !usesCash && (!activity || activity.reduces_holding) && (
                <p className="text-sm text-warning break-words">The account’s value will drop by the proceeds.</p>
              )}
            </div>}
          </>
        )}

        <div>
          <label htmlFor={`${uid}-note`} className={label}>Note (optional)</label>
          <input
            id={`${uid}-note`}
            value={notes}
            maxLength={500}
            onChange={(e) => setNotes(e.target.value)}
            className={inputClass}
          />
        </div>
      </form>
    </Dialog>
  );
};
