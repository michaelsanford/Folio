import React, { useCallback, useEffect, useRef, useState } from "react";
import { History, Plus } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import type { Bill, BillsResponse, Category } from "../../types";
import { useCanEdit } from "../../hooks/useSession";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { formatDate, joinNaturally } from "../../utils/format";
import { Money } from "../common/Money";
import { PriceChangeGlyph } from "../common/PriceChangeGlyph";
import { Stat, Stats } from "../common/Stat";
import { infoChip, loneText, pageStack, primaryButton, secondaryButton, sectionSub, sectionTitle } from "../common/ui";
import { BillDialog, DeleteBillDialog } from "./BillDialogs";
import { billKey, CADENCE_LABEL, groupBills } from "./billText";

type Group = keyof ReturnType<typeof groupBills>;
type Open = { kind: "add" } | { kind: "edit" | "delete"; bill: Bill };
type RowAction = "confirm" | "dismiss" | "undo" | "restore";

/** The bill to focus once the new list is in, and who to fall back to. */
interface FocusTarget {
  key: string;
  neighbour: string | null;
}

const ACTIONS: Record<RowAction, { send: (bill: Bill) => Promise<unknown>; done: string; failed: string }> = {
  confirm: {
    send: (b) => api.decideBill({ account_id: b.account_id, item_key: b.item_key, status: "CONFIRMED" }),
    done: "is confirmed as a bill.",
    failed: "Couldn't confirm the bill.",
  },
  dismiss: {
    send: (b) => api.decideBill({ account_id: b.account_id, item_key: b.item_key, status: "DISMISSED" }),
    done: "is now under Not bills.",
    failed: "Couldn't mark it as not a bill.",
  },
  undo: {
    send: (b) => api.deleteBill(b.id!),
    done: "is no longer confirmed.",
    failed: "Couldn't undo the confirmation.",
  },
  restore: {
    send: (b) => api.deleteBill(b.id!),
    done: "is restored.",
    failed: "Couldn't restore the bill.",
  },
};

/** Below `lg` there is no room for the table beside the menu. */
const NARROW = "(max-width: 63.99rem)";

const rowButton = `${secondaryButton} h-auto md:h-auto min-h-11 md:min-h-10 py-1 aria-disabled:opacity-50`;

/** "$84.00", or "about $84" when it changes from time to time. */
const Amount: React.FC<{ bill: Bill; value: number }> = ({ bill, value }) => (
  <>
    {bill.amount_varies && "about "}
    <Money value={value} currency={bill.currency} cents={!bill.amount_varies} />
  </>
);

/** The name, the account and what is worth knowing about the bill. Takes focus after an action. */
const BillName: React.FC<{ bill: Bill }> = ({ bill }) => (
  <div className="min-w-0 space-y-1 break-words">
    <p data-bill={billKey(bill)} tabIndex={-1} className="font-semibold text-main">
      {bill.name}
    </p>
    <p className="text-sm text-sub">{bill.account_name}</p>
    {bill.status === "FOUND" && (
      <span className={`${infoChip} bg-surface-subtle`}>
        <History className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
        Found in your history
      </span>
    )}
    {bill.previous_amount !== null && bill.increased_on && (() => {
      const isUp = bill.amount >= bill.previous_amount;
      const moneyTone = isUp ? "neg" : "pos";
      return (
        <p className={`inline-flex items-start gap-1.5 text-sm ${isUp ? "text-negative" : "text-positive"}`}>
          <PriceChangeGlyph direction={isUp ? "up" : "down"} size="sm" className="mt-0.5" />
          <span className="min-w-0">
            {isUp ? "Up" : "Down"} from <Money value={bill.previous_amount} currency={bill.currency} tone={moneyTone} />{" "}
            to <Money value={bill.amount} currency={bill.currency} tone={moneyTone} /> since{" "}
            {formatDate(bill.increased_on, "long")}
          </span>
        </p>
      );
    })()}
  </div>
);

/** Every bill the household pays regularly: found in the history or entered by hand. */
export const BillsSection: React.FC<{ categories: Category[] }> = ({ categories }) => {
  const canEdit = useCanEdit();
  const isNarrow = useMediaQuery(NARROW);
  const [data, setData] = useState<BillsResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ key: string; message: string } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const request = useRef(0);
  const sending = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // Only the newest request may fill the page.
  const load = useCallback(async () => {
    const mine = ++request.current;
    setLoadError(null);
    try {
      const next = await api.getBills();
      if (mine === request.current) setData(next);
    } catch (err) {
      if (mine === request.current) setLoadError(`Couldn't load your bills. ${errorMessage(err)}`);
    }
  }, []);

  useEffect(() => {
    const requests = request;
    void load();
    return () => {
      requests.current++;
    };
  }, [load]);

  // A row that moved or went away takes focus with it: put it somewhere sensible.
  useEffect(() => {
    if (!focusTarget) return;
    const visible = (key: string | null) =>
      Array.from(root.current?.querySelectorAll<HTMLElement>("[data-bill]") ?? []).find(
        (el) => el.dataset.bill === key && !el.closest("details:not([open])")
      );
    (visible(focusTarget.key) ?? visible(focusTarget.neighbour) ?? heading.current)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  const groups = groupBills(data?.items ?? []);

  const act = async (action: RowAction, bill: Bill, group: Group) => {
    if (sending.current) return;
    sending.current = true;
    const key = billKey(bill);
    const keys = groups[group].map(billKey);
    const at = keys.indexOf(key);
    setBusy(key);
    setRowError(null);
    setAnnouncement("");
    try {
      await ACTIONS[action].send(bill);
      await load();
      setAnnouncement(`${bill.name} ${ACTIONS[action].done}`);
      setFocusTarget({ key, neighbour: keys[at + 1] ?? keys[at - 1] ?? null });
    } catch (err) {
      setRowError({ key, message: `${ACTIONS[action].failed} ${errorMessage(err)}` });
    } finally {
      sending.current = false;
      setBusy(null);
    }
  };

  const close = () => setOpen(null);
  const saved = async (message: string) => {
    const bill = open && open.kind !== "add" ? open.bill : null;
    const deleted = open?.kind === "delete";
    close();
    await load();
    setAnnouncement(message);
    // The dialog returns focus to its opener; a deleted bill has none.
    if (deleted && bill) setFocusTarget({ key: billKey(bill), neighbour: null });
  };
  const lateSave = () => void load();

  const actions = (bill: Bill, group: Group) => {
    const key = billKey(bill);
    const error = rowError?.key === key ? rowError.message : null;
    const button = (label: string, onClick: () => void, name = `${label}: ${bill.name}`) => (
      <button
        type="button"
        onClick={onClick}
        aria-label={name}
        aria-disabled={busy !== null || undefined}
        className={rowButton}
      >
        {label}
      </button>
    );
    const run = (action: RowAction) => () => void act(action, bill, group);
    return (
      <>
        <div className="flex flex-wrap gap-x-1 gap-y-1">
          {bill.status === "DISMISSED" && button("Restore", run("restore"))}
          {bill.status === "FOUND" && (
            <>
              {button("Confirm", run("confirm"))}
              {button("Not a bill", run("dismiss"))}
            </>
          )}
          {(bill.status === "CONFIRMED" || bill.status === "MANUAL") &&
            button("Edit", () => setOpen({ kind: "edit", bill }))}
          {bill.status === "CONFIRMED" && button("Undo confirmation", run("undo"))}
          {bill.status === "MANUAL" && button("Delete", () => setOpen({ kind: "delete", bill }))}
        </div>
        {error && (
          <p role="alert" className="mt-1 text-sm text-negative break-words">
            {error}
          </p>
        )}
      </>
    );
  };

  /** One bill per row, everything stacked: phones, tablets, and the quiet groups at every width. */
  const list = (bills: Bill[], group: Group, label: string) => (
    <ul aria-label={label} className="border-y border-subtle divide-y divide-[var(--border-subtle)]">
      {bills.map((bill) => (
        <li key={billKey(bill)} className="py-3 px-1 md:px-3 space-y-2">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <div className="flex-1 basis-40 min-w-0">
              <BillName bill={bill} />
            </div>
            <div className="ml-auto text-right break-words">
              <p className="text-main">
                <Amount bill={bill} value={bill.amount} />
              </p>
              <p className="text-sm text-sub">{CADENCE_LABEL[bill.cadence]}</p>
            </div>
          </div>
          <p className="text-sm text-sub break-words">
            {group === "active" && bill.next_date && <>Next {formatDate(bill.next_date)}. </>}
            {group === "stopped" && bill.last_date && <>Last charged {formatDate(bill.last_date)}. </>}
            {group === "active" && (
              <>
                <Amount bill={bill} value={bill.yearly_cost} /> a year
              </>
            )}
          </p>
          {canEdit && actions(bill, group)}
        </li>
      ))}
    </ul>
  );

  const table = (bills: Bill[]) => (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">Active bills, soonest first</caption>
      <thead className="text-sub border-b border-subtle">
        <tr>
          <th scope="col" className="py-2 px-2 font-normal">Bill</th>
          <th scope="col" className="py-2 px-2 font-normal">Next date</th>
          <th scope="col" className="py-2 px-2 font-normal text-right">Amount</th>
          <th scope="col" className="py-2 px-2 font-normal text-right">Yearly cost</th>
          {canEdit && <th scope="col" className="py-2 px-2 font-normal">Actions</th>}
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--border-subtle)]">
        {bills.map((bill) => (
          <tr key={billKey(bill)} className="align-top">
            <th scope="row" className="py-3 px-2 font-normal">
              <BillName bill={bill} />
            </th>
            <td className="py-3 px-2 break-words">
              <p className="text-main">{bill.next_date ? formatDate(bill.next_date) : "Not known"}</p>
              <p className="text-sub">{CADENCE_LABEL[bill.cadence]}</p>
            </td>
            <td className="py-3 px-2 text-right text-main">
              <Amount bill={bill} value={bill.amount} />
            </td>
            <td className="py-3 px-2 text-right text-main">
              <Amount bill={bill} value={bill.yearly_cost} />
            </td>
            {canEdit && <td className="py-3 px-2">{actions(bill, "active")}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );

  const quietGroup = (bills: Bill[], group: Group, title: string, note: string) =>
    bills.length > 0 && (
      <details>
        <summary className="min-h-11 md:min-h-10 py-2 cursor-pointer text-base font-semibold text-sub break-words">
          {title} ({bills.length})
        </summary>
        <p className={`${sectionSub} mb-3 break-words`}>{note}</p>
        {list(bills, group, title)}
      </details>
    );

  const unconverted = data?.unconverted_currencies ?? [];

  return (
    <div ref={root} className={pageStack}>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 flex-1 basis-60">
          <h1 ref={heading} tabIndex={-1} className="text-2xl md:text-3xl font-semibold text-main">
            Bills
          </h1>
          <p className="text-sm text-sub mt-1 break-words">
            What you pay on a regular schedule, when it is next due and what it costs over a year.
          </p>
        </div>
        {canEdit && (
          <button type="button" onClick={() => setOpen({ kind: "add" })} className={`${primaryButton} ml-auto`}>
            <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add bill
          </button>
        )}
      </header>

      <p role="status" className="sr-only">
        {announcement}
      </p>

      {loadError && (
        <div role="alert" className="px-4 py-3 rounded-lg bg-negative-subtle text-base text-negative flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-words">{loadError}</span>
          <button type="button" onClick={() => void load()} className={secondaryButton}>
            Retry
          </button>
        </div>
      )}
      {!data && !loadError && (
        <p role="status" className={`${loneText} text-center`}>
          Loading bills…
        </p>
      )}

      {data && data.items.length === 0 && (
        <div className="text-center space-y-2 break-words">
          <p className={loneText}>No bills found yet</p>
          <p className="text-sm text-sub">
            A bill is found after at least three regular charges in the last 13 months.
            {canEdit && " You can also add one yourself."}
          </p>
        </div>
      )}

      {data && data.items.length > 0 && (
        <>
          <div className="space-y-3">
            <Stats>
              <Stat label="Per month">
                <Money value={data.monthly_total} currency={data.currency} size="l" />
              </Stat>
              <Stat label="Per year">
                <Money value={data.yearly_total} currency={data.currency} size="l" />
              </Stat>
            </Stats>
            {unconverted.length > 0 && (
              <p role="status" className="text-sm text-sub break-words">
                Not included: bills in {joinNaturally(unconverted)} (no exchange rate yet).
              </p>
            )}
          </div>

          <section className="min-w-0 space-y-3">
            <h2 className={sectionTitle}>Active bills</h2>
            {groups.active.some((b) => b.status === "FOUND") && (
              <p className="text-sm text-sub break-words">
                Bills found in your history already count in the totals and the forecast
                {canEdit ? " until you mark them as not a bill." : "."}
              </p>
            )}
            {groups.active.length === 0 ? (
              <p className={loneText}>No active bills</p>
            ) : isNarrow ? (
              list(groups.active, "active", "Active bills")
            ) : (
              table(groups.active)
            )}
          </section>

          <div className="space-y-4">
            {quietGroup(groups.stopped, "stopped", "Stopped", "Expected charges have stopped coming, so these aren't counted.")}
            {quietGroup(groups.dismissed, "dismissed", "Not bills", "You said these aren't bills, so they aren't counted.")}
          </div>
        </>
      )}

      {(open?.kind === "add" || open?.kind === "edit") && (
        <BillDialog
          bill={open.kind === "edit" ? open.bill : null}
          categories={categories}
          onClose={close}
          onSaved={(message) => void saved(message)}
          onLateSave={lateSave}
        />
      )}
      {open?.kind === "delete" && (
        <DeleteBillDialog
          bill={open.bill}
          onClose={close}
          onSaved={(message) => void saved(message)}
          onLateSave={lateSave}
        />
      )}
    </div>
  );
};
