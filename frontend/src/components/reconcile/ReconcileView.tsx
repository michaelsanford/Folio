import React, { useEffect, useRef, useState } from "react";
import type { Account, ReconcileRow } from "../../types";
import { api, ApiError, errorMessage } from "../../services/api";
import { isAssetAccount } from "../../constants/canadianAccountTypes";
import { formatDate, formatMoney } from "../../utils/format";
import { setRouteParams, useRoute } from "../../utils/route";
import { validDay } from "../reports/reportParams";
import { NumberField } from "../common/NumberField";
import { RouteLink } from "../common/RouteLink";
import {
  checkboxClass,
  fieldLabel,
  inputClass,
  loneText,
  pageStack,
  primaryButton,
  secondaryButton,
  sectionTitle,
  selectClass,
} from "../common/ui";
import { canReconcile } from "./eligibility";
import { ReconcileBar } from "./ReconcileBar";
import { ReconcileRows, rowInputId } from "./ReconcileRows";
import { StatementDateField } from "./StatementDateField";
import { lastMonthEnd, likelyRow, tickedCents, toCents, yearEarlier } from "./reconcileMath";
import { useSheet } from "./useSheet";

export interface ReconcileViewProps {
  /** Open accounts the person can see in detail. */
  accounts: Account[];
  onDataModified: () => void;
}

/** What has been typed and ticked for one account; it stays in memory only. */
interface Work {
  accountId: string;
  balance: number | null;
  /** The balance is a credit on a card, or an overdraft: phone keypads have no minus sign. */
  below: boolean;
  /** Only the rows the person has ticked or unticked; the others follow `locked`. */
  choices: ReadonlyMap<string, boolean>;
}

const freshWork = (accountId: string): Work => ({ accountId, balance: null, below: false, choices: new Map() });

const RELOADED = " The transactions have been reloaded and your ticks are kept.";
const CONFLICTS: Record<string, string> = {
  not_balanced: `Nothing was saved: Folio checked the figures again and they don't match.${RELOADED}`,
  changed: `Nothing was saved: the transactions changed while you were ticking.${RELOADED}`,
};

/** `/?view=ledger&section=reconcile&account=<id>` */
export const ReconcileView: React.FC<ReconcileViewProps> = ({ accounts, onDataModified }) => {
  const { params } = useRoute();
  const eligible = accounts.filter(canReconcile);
  const account = eligible.find((a) => a.id === params.account);
  const accountId = account?.id ?? "";
  const date = validDay(params.to) || lastMonthEnd();
  const owed = account ? !isAssetAccount(account.type) : false;

  const [work, setWork] = useState(() => freshWork(accountId));
  if (work.accountId !== accountId) setWork(freshWork(accountId));
  const { balance, below, choices } = work.accountId === accountId ? work : freshWork(accountId);

  const { key, sheet, error, loading, reload, lookBack, forget } = useSheet(accountId, date);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [done, setDone] = useState<{ key: string; message: string } | null>(null);
  const finished = done?.key === key ? done.message : null;
  const sending = useRef(false);
  const doneRef = useRef<HTMLParagraphElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const [another, setAnother] = useState(false);
  const askedForEarlier = useRef(false);

  useEffect(() => {
    if (finished) doneRef.current?.focus();
  }, [finished]);

  useEffect(() => {
    if (!another) return;
    picker.current?.focus();
    setAnother(false);
  }, [another]);

  // "Show earlier" goes away once there is nothing more: don't leave focus nowhere.
  useEffect(() => {
    if (!askedForEarlier.current || loading || !sheet) return;
    askedForEarlier.current = false;
    if (!sheet.has_earlier) listHeading.current?.focus();
  }, [loading, sheet]);

  const isTicked = (row: ReconcileRow) => choices.get(row.id) ?? row.locked;
  const tick = (rows: ReconcileRow[], ticked: boolean) =>
    setWork((current) => {
      const next = new Map(current.choices);
      for (const row of rows) next.set(row.id, ticked);
      return { ...current, choices: next };
    });

  const statement = balance === null || !Number.isFinite(balance) ? null : below ? -Math.abs(toCents(balance)) : toCents(balance);
  const ticked = sheet ? tickedCents(sheet, isTicked) : 0;
  const difference = statement === null ? null : statement - ticked;
  const tickedRows = sheet ? sheet.rows.filter(isTicked) : [];
  const blocked = loading
    ? "Finish is ready once the transactions have loaded."
    : difference === null
      ? "Enter the statement's closing balance to finish."
      : difference !== 0
        ? "Finish is ready once the difference is zero."
        : "";

  const finish = async () => {
    if (!account || !sheet || statement === null || blocked || sending.current) return;
    sending.current = true;
    setPendingKey(key);
    setFailure(null);
    try {
      await api.finishReconcile(account.id, {
        statement_date: date,
        statement_balance: statement / 100,
        since: sheet.since,
        transaction_ids: tickedRows.map((row) => row.id),
      });
      const count = tickedRows.length === 1 ? "1 transaction" : `${tickedRows.length} transactions`;
      setDone({ key, message: `${account.name} is reconciled to ${formatDate(date, "long")}, with ${count}.` });
      forget();
      onDataModified();
    } catch (err) {
      const conflict = err instanceof ApiError && err.status === 409 ? CONFLICTS[err.code ?? ""] : undefined;
      if (conflict) reload();
      // A notice the API layer already showed isn't repeated here.
      if (!(err instanceof ApiError && err.reported)) setFailure({ key, message: conflict ?? errorMessage(err) });
    } finally {
      sending.current = false;
      setPendingKey(null);
    }
  };

  const ledgerParams = accountId ? { account: accountId } : {};

  return (
    <div className={pageStack}>
      <header>
        {!finished && (
          <RouteLink view="ledger" params={ledgerParams} className={`${secondaryButton} -ml-4 mb-1`}>
            Back to the ledger
          </RouteLink>
        )}
        <h1 className="text-2xl md:text-3xl font-semibold text-main">Reconcile</h1>
        <p className="text-sm text-sub mt-1 break-words">
          Tick what is on your bank or card statement until the difference is zero.
        </p>
      </header>

      {finished ? (
        <div className="space-y-4">
          <p ref={doneRef} tabIndex={-1} className="rounded-lg bg-surface-subtle px-4 py-3 text-base text-main break-words">
            {finished}
          </p>
          <div className="flex flex-wrap gap-3">
            <RouteLink view="ledger" params={ledgerParams} className={primaryButton}>
              Back to the ledger
            </RouteLink>
            <button
              type="button"
              onClick={() => {
                setDone(null);
                setAnother(true);
                setRouteParams({ account: "" });
              }}
              className={secondaryButton}
            >
              Reconcile another account
            </button>
          </div>
        </div>
      ) : (
        <>
          <section aria-label="Statement" className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
              <div className="min-w-0 flex-1 basis-60">
                <label htmlFor="reconcile-account" className={fieldLabel}>
                  Account
                </label>
                <select
                  id="reconcile-account"
                  ref={picker}
                  value={accountId}
                  onChange={(e) => setRouteParams({ account: e.target.value })}
                  className={selectClass}
                >
                  <option value="">Choose an account</option>
                  {eligible.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              {account && (
                <>
                  <StatementDateField value={date} onChange={(to) => setRouteParams({ to })} />
                  <div className="min-w-0 flex-1 basis-60">
                    <label htmlFor="reconcile-balance" className={fieldLabel}>
                      {owed ? "Balance owed on the statement" : "Closing balance on the statement"}
                    </label>
                    <NumberField
                      key={account.id}
                      id="reconcile-balance"
                      step="0.01"
                      autoComplete="off"
                      value={balance}
                      onValueChange={(next) => setWork((current) => ({ ...current, balance: next }))}
                      className={inputClass}
                    />
                    <label className="mt-1 flex min-h-11 md:min-h-0 md:mt-2 items-center gap-2 text-sm text-sub cursor-pointer">
                      <input
                        type="checkbox"
                        checked={below}
                        onChange={(e) => setWork((current) => ({ ...current, below: e.target.checked }))}
                        className={checkboxClass}
                      />
                      <span className="min-w-0 break-words">{owed ? "The statement shows a credit" : "The account is overdrawn"}</span>
                    </label>
                  </div>
                </>
              )}
            </div>
            {sheet?.last && (
              <p className="text-sm text-sub break-words">
                Last reconciled {formatDate(sheet.last.statement_date, "long")} at{" "}
                {formatMoney(sheet.last.statement_balance, { currency: sheet.currency })}.
              </p>
            )}
          </section>

          {!account && eligible.length === 0 && (
            <p className={loneText}>There is no open chequing, savings, cash, credit card or line of credit account.</p>
          )}

          {account && error && (
            <div role="alert" className="px-4 py-3 rounded-lg bg-negative-subtle text-base text-negative flex flex-wrap items-center justify-between gap-3">
              <span className="min-w-0 break-words">{error}</span>
              <button type="button" onClick={reload} className={secondaryButton}>
                Retry
              </button>
            </div>
          )}
          {account && !sheet && !error && (
            <p role="status" className={loneText}>
              Loading transactions…
            </p>
          )}

          {account && sheet && (
            <section aria-labelledby="reconcile-list" className="min-w-0">
              <div className="space-y-2 mb-3">
                <h2 id="reconcile-list" ref={listHeading} tabIndex={-1} className={sectionTitle}>
                  Transactions up to {formatDate(date, "long")}
                </h2>
                <p className="text-sm text-sub break-words">
                  Reconciled transactions ask before their amount, date or account is changed.
                </p>
                {sheet.has_earlier && (
                  <div>
                    <p className="text-sm text-sub break-words">
                      Older transactions not ticked are taken as already on earlier statements.
                    </p>
                    <button
                      type="button"
                      aria-disabled={loading}
                      onClick={() => {
                        if (loading) return;
                        askedForEarlier.current = true;
                        lookBack(yearEarlier(sheet.since));
                      }}
                      className={`${secondaryButton} -ml-4`}
                    >
                      {loading ? "Loading…" : "Show earlier transactions"}
                    </button>
                  </div>
                )}
                {sheet.rows.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-2">
                    <p className="mr-auto text-sm text-sub">
                      {tickedRows.length} of {sheet.rows.length} ticked
                    </p>
                    <button type="button" onClick={() => tick(sheet.rows, true)} className={secondaryButton}>
                      Tick all
                    </button>
                    <button type="button" onClick={() => tick(sheet.rows, false)} className={secondaryButton}>
                      Untick all
                    </button>
                  </div>
                )}
              </div>
              {sheet.rows.length === 0 ? (
                <p className={`${loneText} py-6 break-words`}>
                  No transactions to tick up to this date. If the balances match, you can still finish.
                </p>
              ) : (
                <ReconcileRows
                  rows={sheet.rows}
                  statementDate={date}
                  currency={sheet.currency}
                  isTicked={isTicked}
                  onToggle={(row, on) => tick([row], on)}
                />
              )}
              <ReconcileBar
                currency={sheet.currency}
                statement={statement}
                ticked={ticked}
                hint={difference === null ? null : likelyRow(sheet, isTicked, difference)}
                onShowHint={(row) => document.getElementById(rowInputId(row.id))?.focus()}
                blocked={blocked}
                pending={pendingKey === key}
                error={failure?.key === key ? failure.message : null}
                onFinish={() => void finish()}
              />
            </section>
          )}
        </>
      )}
    </div>
  );
};
