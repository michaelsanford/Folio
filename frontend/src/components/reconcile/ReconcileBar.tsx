import React, { useEffect, useState } from "react";
import type { ReconcileRow } from "../../types";
import { formatMoney } from "../../utils/format";
import { Money } from "../common/Money";
import { primaryButton, secondaryButton } from "../common/ui";

/** Waits for a pause in typing before the difference is read out. */
function useSettled(text: string, ms = 900): string {
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text), ms);
    return () => window.clearTimeout(timer);
  }, [text, ms]);
  return settled;
}

const Figure: React.FC<{ label: string; value: number | null; currency: string }> = ({ label, value, currency }) => (
  <div className="min-w-0">
    <dt className="text-sm text-sub break-words">{label}</dt>
    <dd className="text-base text-main">
      {value === null ? "Not entered" : <Money value={value / 100} currency={currency} />}
    </dd>
  </div>
);

interface Props {
  currency: string;
  /** Whole cents; `null` until a balance is typed. */
  statement: number | null;
  ticked: number;
  hint: { row: ReconcileRow; wrongSign: boolean } | null;
  onShowHint: (row: ReconcileRow) => void;
  /** Why Finish can't be used yet; "" when it can. */
  blocked: string;
  pending: boolean;
  error: string | null;
  onFinish: () => void;
}

/** The running totals and Finish, kept in sight while ticking. */
export const ReconcileBar: React.FC<Props> = (props) => {
  const { currency, statement, ticked, hint, blocked, pending, error } = props;
  const difference = statement === null ? null : statement - ticked;
  const words =
    difference === null
      ? ""
      : difference === 0
        ? "It matches"
        : `Difference ${formatMoney(Math.abs(difference) / 100, { currency })}`;
  const announced = useSettled(words);

  return (
    // The negative offset cancels the page's bottom padding: flush on desktop, just above the tab bar on phones.
    <div id="reconcile-bar" className="sticky bottom-[-2.5rem] z-10 bg-canvas border-t border-subtle py-3 space-y-2">
      <dl className="flex flex-wrap justify-between gap-x-6 gap-y-1">
        <Figure label="Statement balance" value={statement} currency={currency} />
        <Figure label="Ticked comes to" value={ticked} currency={currency} />
      </dl>
      <p role="status" className="sr-only">
        {announced}
      </p>
      {hint && (
        <div className="flex flex-wrap items-center gap-x-3 text-sm text-sub">
          <p className="min-w-0 break-words">
            {hint.wrongSign ? "Check the sign of " : "Is "}
            {hint.row.payee}, {formatMoney(Math.abs(hint.row.amount), { currency })}
            {hint.wrongSign ? ": is it money in or money out?" : ", on the statement?"}
          </p>
          <button type="button" onClick={() => props.onShowHint(hint.row)} className={secondaryButton}>
            Show it
          </button>
        </div>
      )}
      {error && (
        <p role="alert" className="rounded-lg bg-negative-subtle px-3 py-2 text-sm text-negative break-words">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-40">
          {words && <p className="text-lg font-semibold text-main break-words">{words}</p>}
          {blocked && (
            <p id="reconcile-blocked" className="text-sm text-sub break-words">
              {blocked}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={props.onFinish}
          aria-disabled={blocked !== "" || pending}
          aria-describedby={blocked ? "reconcile-blocked" : undefined}
          className={`${primaryButton} ml-auto aria-disabled:opacity-50 aria-disabled:cursor-not-allowed`}
        >
          {pending ? "Finishing…" : "Finish"}
        </button>
      </div>
    </div>
  );
};
