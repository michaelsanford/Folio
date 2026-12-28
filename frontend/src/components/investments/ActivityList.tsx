import React, { useEffect, useRef, useState } from "react";
import { MoreHorizontal, Pencil, RefreshCw, Trash2 } from "lucide-react";
import type { InvestmentActivity } from "../../types";
import { api, errorMessage } from "../../services/api";
import { formatDate, formatMoney, formatNumber } from "../../utils/format";
import { ActionSheet, DetailList } from "../common/ActionSheet";
import { Dialog } from "../common/Dialog";
import { Money } from "../common/Money";
import {
  dangerIconButton,
  iconButton,
  loneText,
  secondaryButton,
  section,
  sectionHeader,
  sectionTitle,
} from "../common/ui";
import { ACTIVITY_LABELS } from "./ActivityDialog";

const FIRST = 10;

const units = (a: InvestmentActivity) => formatNumber(Number(a.quantity), 8);

/** "XEQT · 50 units", as far as the activity has them. */
const position = (a: InvestmentActivity) =>
  [a.symbol, a.quantity ? `${units(a)} units` : null].filter(Boolean).join(" · ");

/** What deleting it will undo, in a sentence or two. */
export function undoSummary(a: InvestmentActivity, currency: string): string {
  const parts: string[] = [];
  if (a.reduces_holding) parts.push(`puts ${units(a)} units of ${a.symbol} back`);
  if (a.adds_holding) parts.push(`removes ${units(a)} units of ${a.symbol}`);
  const moved = a.affects_cash ? Math.round((a.amount - a.fee) * 100) / 100 : 0;
  if (moved > 0) parts.push(`takes ${formatMoney(moved, { currency })} out of cash`);
  if (moved < 0) parts.push(`puts ${formatMoney(-moved, { currency })} back in cash`);
  if (parts.length === 0) return "Removes this record. Your holdings and cash stay as they are.";
  const sentence = parts.join(" and ");
  return `${sentence[0].toUpperCase()}${sentence.slice(1)}.`;
}

interface Props {
  headingId: string;
  activities: InvestmentActivity[] | null;
  loadError: string | null;
  onRetry: () => void;
  currency: string;
  canEdit: boolean;
  onEdit: (activity: InvestmentActivity) => void;
  /** Deleted: reload before the question closes. */
  onDeleted: (activity: InvestmentActivity) => Promise<void>;
}

export const ActivityList: React.FC<Props> = ({
  headingId,
  activities,
  loadError,
  onRetry,
  currency,
  canEdit,
  onEdit,
  onDeleted,
}) => {
  const [showAll, setShowAll] = useState(false);
  const [sheet, setSheet] = useState<InvestmentActivity | null>(null);
  const [deleting, setDeleting] = useState<InvestmentActivity | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);

  // Once the question has closed: the row, and the button that asked, are gone.
  // An effect, so it comes after the dialog hands focus back.
  useEffect(() => {
    if (deleting || !focusHeading.current) return;
    focusHeading.current = false;
    headingRef.current?.focus();
  }, [deleting]);

  const all = activities ?? [];
  const shown = showAll ? all : all.slice(0, FIRST);
  const describe = (a: InvestmentActivity) => `${ACTIVITY_LABELS[a.type].toLowerCase()} of ${formatDate(a.trade_date)}`;

  const askDelete = (a: InvestmentActivity) => {
    setError(null);
    setDeleting(a);
  };

  const remove = async () => {
    if (!deleting || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteInvestmentActivity(deleting.id);
      await onDeleted(deleting);
      focusHeading.current = true;
      setDeleting(null);
    } catch (err) {
      setError(`Couldn't delete this. ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={section} aria-labelledby={headingId}>
      <div className={sectionHeader}>
        <h2 ref={headingRef} id={headingId} tabIndex={-1} className={`${sectionTitle} outline-none`}>
          Activity
        </h2>
      </div>

      {loadError ? (
        <div role="alert" className="text-base md:text-sm">
          <p className="text-negative break-words">Couldn&rsquo;t load the activity. {loadError}</p>
          <button type="button" onClick={onRetry} className={`${secondaryButton} mt-2`}>
            <RefreshCw className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Retry
          </button>
        </div>
      ) : activities === null ? (
        <p role="status" className={loneText}>Loading activity…</p>
      ) : all.length === 0 ? (
        <p className="text-base md:text-sm text-sub break-words">Nothing recorded yet.</p>
      ) : (
        <>
          {/* Phone rows (< md): read-only; Edit and Delete are in a sheet */}
          <ul className="money-stack block md:hidden border-y border-subtle divide-y divide-subtle" data-testid="activity-phone-list">
            {shown.map((a) => (
              <li key={a.id} className="py-3 flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="text-base text-main break-words">{ACTIVITY_LABELS[a.type]}</div>
                  <div className="text-sm text-sub break-words">
                    {[formatDate(a.trade_date), position(a)].filter(Boolean).join(" · ")}
                  </div>
                  {a.notes && <div className="text-sm text-sub break-words">{a.notes}</div>}
                </div>
                <Money value={a.amount} currency={currency} signed className="text-base shrink-0" />
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => setSheet(a)}
                    aria-label={`Actions for the ${describe(a)}`}
                    className={iconButton}
                  >
                    <MoreHorizontal className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>

          <div className="hidden md:block border-b border-subtle">
            <table className="money-stack w-full table-fixed text-sm lg:text-base">
              <caption className="sr-only">Investment activity, newest first</caption>
              <thead>
                <tr className="text-sm text-sub border-y border-subtle">
                  <th scope="col" className="text-left font-normal h-10 px-3 w-[16%]">Date</th>
                  <th scope="col" className="text-left font-normal h-10 px-3 w-[28%]">Activity</th>
                  <th scope="col" className="text-left font-normal h-10 px-3">Note</th>
                  <th scope="col" className="text-right font-normal h-10 px-3 w-[18%]">Amount</th>
                  {canEdit && (
                    <th scope="col" className="h-10 px-2 w-24">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {shown.map((a) => (
                  <tr key={a.id} className="h-14 bg-surface-hover transition-colors">
                    <td className="px-3 text-sub tabular-nums break-words">{formatDate(a.trade_date)}</td>
                    <td className="px-3 break-words">
                      <div className="text-main">{ACTIVITY_LABELS[a.type]}</div>
                      <div className="text-sm text-sub">{position(a)}</div>
                    </td>
                    <td className="px-3 text-sub break-words">{a.notes}</td>
                    <td className="px-3 text-right break-words">
                      <Money value={a.amount} currency={currency} signed />
                    </td>
                    {canEdit && (
                      <td className="px-2">
                        <div className="flex flex-wrap justify-end">
                          <button type="button" onClick={() => onEdit(a)} aria-label={`Edit the ${describe(a)}`} className={iconButton}>
                            <Pencil className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                          </button>
                          <button type="button" onClick={() => askDelete(a)} aria-label={`Delete the ${describe(a)}`} className={dangerIconButton}>
                            <Trash2 className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {all.length > FIRST && !showAll && (
            <button
              type="button"
              onClick={() => {
                setShowAll(true);
                requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
              }}
              className={`${secondaryButton} mt-3`}
            >
              Show all {all.length}
            </button>
          )}
        </>
      )}

      {sheet && (
        <ActionSheet
          open
          onClose={() => setSheet(null)}
          title={ACTIVITY_LABELS[sheet.type]}
          subtitle={formatDate(sheet.trade_date)}
          actions={[
            { label: "Edit", icon: Pencil, onSelect: () => onEdit(sheet) },
            { label: "Delete", icon: Trash2, destructive: true, onSelect: () => askDelete(sheet) },
          ]}
        >
          <DetailList
            items={[
              ["Amount", <Money key="amount" value={sheet.amount} currency={currency} signed />],
              !!sheet.fee && ["Commission", <Money key="fee" value={sheet.fee} currency={currency} />],
              !!position(sheet) && ["Position", position(sheet)],
              !!sheet.notes && ["Note", sheet.notes],
            ]}
          />
        </ActionSheet>
      )}

      {deleting && (
        <Dialog
          title={`Delete the ${describe(deleting)}?`}
          description={undoSummary(deleting, currency)}
          onClose={() => setDeleting(null)}
          size="sm"
          footer={
            <>
              <button type="button" data-autofocus onClick={() => setDeleting(null)} className={secondaryButton}>
                Keep it
              </button>
              <button
                type="button"
                onClick={() => void remove()}
                disabled={busy}
                aria-busy={busy}
                className="h-11 md:h-10 px-5 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--fin-negative)] text-white text-base md:text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                {busy ? "Deleting…" : "Delete"}
              </button>
            </>
          }
        >
          {error && (
            <p role="alert" className="text-base text-negative break-words">
              {error}
            </p>
          )}
        </Dialog>
      )}
    </section>
  );
};
