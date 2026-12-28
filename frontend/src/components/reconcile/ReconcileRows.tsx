import React from "react";
import type { ReconcileRow } from "../../types";
import { formatDate, formatMoney } from "../../utils/format";
import { Money } from "../common/Money";
import { checkboxClass } from "../common/ui";
import { spokenDate } from "./reconcileMath";

export const rowInputId = (id: string): string => `reconcile-row-${id}`;

/** The bar at the bottom is over the list: bring a focused row out from under it. */
function revealAboveBar(row: HTMLElement | null) {
  const bar = document.getElementById("reconcile-bar");
  if (!row || !bar) return;
  if (row.getBoundingClientRect().bottom > bar.getBoundingClientRect().top) row.scrollIntoView?.({ block: "center" });
}

interface Props {
  rows: ReconcileRow[];
  statementDate: string;
  currency: string;
  isTicked: (row: ReconcileRow) => boolean;
  onToggle: (row: ReconcileRow, ticked: boolean) => void;
}

/** One checkbox per transaction; the whole row is its label. */
export const ReconcileRows: React.FC<Props> = ({ rows, statementDate, currency, isTicked, onToggle }) => (
  <ul aria-label="Transactions" className="divide-y divide-subtle border-y border-subtle">
    {rows.map((row) => {
      const bankText = row.raw_payee.trim().toLowerCase() === row.payee.trim().toLowerCase() ? "" : row.raw_payee;
      const note = `${rowInputId(row.id)}-note`;
      return (
        <li key={row.id}>
          <label className="flex min-h-11 items-start gap-3 py-3 px-1 cursor-pointer bg-surface-hover scroll-mb-72 scroll-mt-4">
            <input
              id={rowInputId(row.id)}
              type="checkbox"
              checked={isTicked(row)}
              onChange={(e) => onToggle(row, e.target.checked)}
              onFocus={(e) => revealAboveBar(e.currentTarget.closest("label"))}
              aria-label={`${row.payee}, ${formatMoney(row.amount, { currency })}, ${spokenDate(row.date, statementDate)}`}
              aria-describedby={bankText || row.locked ? note : undefined}
              className={`${checkboxClass} mt-0.5 shrink-0`}
            />
            <span className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-4 gap-y-1">
              <span className="min-w-0 flex-1 basis-40 break-words">
                <span className="block text-base md:text-sm text-main">{row.payee}</span>
                <span className="block text-sm text-sub">{formatDate(row.date)}</span>
                {(bankText || row.locked) && (
                  <span id={note} className="block text-sm text-sub">
                    {bankText && <span className="block">{bankText}</span>}
                    {row.locked && <span className="block">In a closed year</span>}
                  </span>
                )}
              </span>
              <span className="ml-auto text-right text-main">
                <Money value={row.amount} currency={currency} size="row" />
              </span>
            </span>
          </label>
        </li>
      );
    })}
  </ul>
);
