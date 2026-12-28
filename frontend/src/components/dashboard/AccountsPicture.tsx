import React, { useId, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { AccountIcon } from "../common/AccountIcon";
import { Money } from "../common/Money";
import { CreditUsage } from "../accounts/CreditUsage";
import { formatMoney, formatPercent, joinNaturally } from "../../utils/format";
import { useFormatPrefs } from "../../hooks/useFormatPrefs";
import type { Account, FxRates } from "../../types";
import { RouteLink } from "../common/RouteLink";
import { rowLink } from "./links";
import { loneText } from "../common/ui";
import { barLength, groupAccounts, shareOf, type AccountGroup, type AccountSide, type GroupKey } from "./accountGroups";

interface AccountsPictureProps {
  accounts: Account[];
  hiddenAccountIds?: readonly string[];
  /** Household currency per unit of each currency. */
  fxRates?: FxRates;
}

const whole = (value: number) => formatMoney(value, { cents: false });

const shareText = (value: number, total: number): string => {
  const share = shareOf(value, total);
  if (share === null) return "";
  // Never "0%" for something, nor "100%" next to something else.
  if (share > 0 && share < 1) return `<${formatPercent(1)}`;
  if (share > 99 && share < 100) return `>${formatPercent(99)}`;
  return formatPercent(Math.round(share));
};

const describeSide = (lead: string, side: AccountSide): string =>
  `${lead} ${whole(side.total)}` +
  (side.groups.length
    ? `: ${side.groups.map((g) => `${g.label} ${whole(g.total)}`).join(", ")}`
    : "");

const institutionOf = (account: Account) =>
  [account.institution, account.account_number_mask ? `··${account.account_number_mask}` : ""].filter(Boolean).join(" ");

/** Icon, name and institution, wrapping in full. */
const AccountName: React.FC<{ account: Account; children?: React.ReactNode }> = ({ account, children }) => {
  const institution = institutionOf(account);
  return (
    <div className="flex items-start gap-3 min-w-0">
      <AccountIcon type={account.type} icon={account.icon} color={account.color} size="md" />
      <div className="min-w-0">
        <div className="text-base text-main break-words">{account.name}</div>
        {institution && <div className="text-sm text-sub break-words">{institution}</div>}
        {children}
      </div>
    </div>
  );
};

interface SideBarProps {
  label: string;
  side: AccountSide;
  /** The larger side: both bars are drawn against it. */
  max: number;
  /** Net worth, on the shorter bar only: the space left is its size. */
  gap: number | null;
  active: GroupKey | null;
  onHover: (key: GroupKey | null) => void;
  onPick: (key: GroupKey) => void;
}

const SideBar: React.FC<SideBarProps> = ({ label, side, max, gap, active, onHover, onPick }) => {
  const drawn = side.groups.filter((g) => g.total > 0);
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-sm text-sub">{label}</span>
        <Money value={side.total} cents={false} className="text-base font-semibold text-main" />
      </div>
      <div className="mt-1.5 flex items-center gap-0.5" onMouseLeave={() => onHover(null)}>
        {drawn.length > 0 && (
          // Slivers keep 3px so they can be seen; the bar's own length stays to scale.
          <div
            className="flex shrink-0 gap-0.5"
            style={{ width: `${barLength(side.total, max)}%`, minWidth: drawn.length * 5 - 2 }}
          >
            {drawn.map((g) => (
              <button
                key={g.key}
                type="button"
                tabIndex={-1}
                data-group={g.key}
                aria-label={g.label}
                title={`${g.label} ${whole(g.total)} (${shareText(g.total, side.total)})`}
                onMouseEnter={() => onHover(g.key)}
                onClick={() => onPick(g.key)}
                className={`h-11 py-2 min-w-[3px] basis-0 cursor-pointer motion-safe:transition-opacity ${
                  active && active !== g.key ? "opacity-50" : ""
                }`}
                style={{ flexGrow: g.total }}
              >
                <span
                  className="block h-full rounded-sm forced-color-adjust-none"
                  style={{ backgroundColor: g.color }}
                />
              </button>
            ))}
          </div>
        )}
        {gap !== null && gap !== 0 && (
          <div className="flex-1 min-w-0 h-3 border-x-2 border-[var(--text-secondary)] flex items-center" data-testid="net-worth-gap">
            <div className="w-full border-t-2 border-dashed border-[var(--text-secondary)]" />
          </div>
        )}
      </div>
      {gap !== null && (
        <div className="flex flex-wrap items-baseline justify-end gap-x-2 text-right text-sm text-sub">
          <span>{gap < 0 ? "Net worth (you owe more than you own)" : "Net worth"}</span>
          <Money value={gap} cents={false} className="text-base font-semibold" />
        </div>
      )}
    </div>
  );
};

/** An account's row, leading to its transactions unless it is shared as a total only. */
const AccountRow: React.FC<{ account: Account; children: React.ReactNode }> = ({ account, children }) => {
  const body = <div className="flex-1 min-w-0">{children}</div>;
  if (account.redacted) {
    return (
      <div className="flex items-center gap-3 py-3">
        {body}
        <span aria-hidden="true" className="w-4 shrink-0" />
      </div>
    );
  }
  return (
    <RouteLink view="ledger" params={{ account: account.id }} className={`flex items-center gap-3 py-3 ${rowLink}`}>
      {body}
      <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="shrink-0 text-sub" />
      <span className="sr-only">, see transactions</span>
    </RouteLink>
  );
};

/** A group's accounts, drawn against the largest of them so small ones stay readable. */
const GroupAccounts: React.FC<{ group: AccountGroup }> = ({ group }) => {
  const largest = group.accounts[0]?.value ?? 0;
  // One bar alone compares nothing.
  const showBars = group.accounts.length > 1 && largest > 0;
  return (
    <ul className="money-stack">
      {group.accounts.map(({ account, value }) => {
        const currency = (account.currency || "CAD").toUpperCase();
        const showUsage = !!account.credit_limit && account.current_balance >= 0;
        return (
          <li key={account.id}>
            <AccountRow account={account}>
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                <div className="flex-1 basis-40 min-w-0">
                  <AccountName account={account}>
                    {(account.interest_rate || showUsage) && (
                      <div className="text-sm text-sub flex flex-wrap items-center gap-x-1.5">
                        {account.interest_rate ? <span>{account.interest_rate}% APR</span> : null}
                        {account.interest_rate && showUsage ? <span aria-hidden="true">·</span> : null}
                        {showUsage && (
                          <CreditUsage
                            compact
                            balance={account.current_balance}
                            limit={account.credit_limit!}
                            currency={account.currency}
                          />
                        )}
                      </div>
                    )}
                  </AccountName>
                </div>
                <div className="ml-auto text-right">
                  <Money value={Math.abs(account.current_balance)} currency={account.currency} className="text-base" />
                  {currency !== "CAD" && <div className="text-sm text-sub">about {whole(value)} in CAD</div>}
                </div>
              </div>
              {showBars && (
                <div className="mt-2 h-2 rounded-full bg-surface-subtle" aria-hidden="true">
                  <div
                    data-testid="account-bar"
                    className="h-full rounded-full forced-color-adjust-none"
                    style={{
                      width: `${barLength(value, largest)}%`,
                      minWidth: value > 0 ? 4 : 0,
                      backgroundColor: group.color,
                    }}
                  />
                </div>
              )}
            </AccountRow>
          </li>
        );
      })}
    </ul>
  );
};

interface SideLegendProps {
  title: string;
  side: AccountSide;
  open: GroupKey | null;
  hovered: GroupKey | null;
  onHover: (key: GroupKey | null) => void;
  onToggle: (key: GroupKey) => void;
  rowRef: (key: GroupKey, el: HTMLButtonElement | null) => void;
}

const SideLegend: React.FC<SideLegendProps> = ({ title, side, open, hovered, onHover, onToggle, rowRef }) => {
  const id = useId();
  return (
    <div className="min-w-0">
      <h3 className="text-sm font-semibold text-main mb-1">{title}</h3>
      <ul className="border-y border-subtle divide-y divide-[var(--border-subtle)]">
        {side.groups.map((g) => {
          const isOpen = open === g.key;
          const count = g.accounts.length;
          return (
            <li key={g.key}>
              <button
                ref={(el) => rowRef(g.key, el)}
                type="button"
                aria-expanded={isOpen}
                aria-controls={`${id}-${g.key}`}
                onClick={() => onToggle(g.key)}
                onMouseEnter={() => onHover(g.key)}
                onMouseLeave={() => onHover(null)}
                className={`w-full min-h-14 py-2 px-2 flex items-center gap-3 text-left bg-surface-hover transition-colors cursor-pointer ${
                  hovered === g.key ? "bg-surface-subtle" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className="size-3.5 shrink-0 rounded-sm forced-color-adjust-none"
                  style={{ backgroundColor: g.color }}
                />
                <span className="flex-1 min-w-0 flex items-baseline justify-between gap-x-3">
                  <span className="min-w-0">
                    <span className="block text-base text-main break-words">{g.label}</span>
                    <span className="block text-sm text-sub">
                      {count} {count === 1 ? "account" : "accounts"}
                      {side.total > 0 && <> · {shareText(g.total, side.total)}</>}
                    </span>
                  </span>{" "}
                  <Money value={g.total} cents={false} className="shrink-0 text-base text-main" />
                </span>
                <ChevronDown
                  size={16}
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className={`shrink-0 text-sub motion-safe:transition-transform ${isOpen ? "rotate-180" : ""}`}
                />
              </button>
              <div id={`${id}-${g.key}`} hidden={!isOpen} className="pl-2 pr-2 sm:pl-8 pb-2">
                {isOpen && <GroupAccounts group={g} />}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

/**
 * What you own against what you owe: two bars on one scale, split by kind of
 * account, with the difference marked as net worth. The rows underneath name
 * every group; opening one shows its accounts on a scale of their own.
 */
export const AccountsPicture: React.FC<AccountsPictureProps> = ({ accounts, hiddenAccountIds, fxRates }) => {
  useFormatPrefs();
  const picture = useMemo(
    () => groupAccounts(accounts, hiddenAccountIds, fxRates),
    [accounts, hiddenAccountIds, fxRates],
  );
  const [open, setOpen] = useState<GroupKey | null>(null);
  const [hovered, setHovered] = useState<GroupKey | null>(null);
  const rows = useRef(new Map<GroupKey, HTMLButtonElement>());

  const { own, owe, netWorth, unconverted, hiddenCount, crossed } = picture;
  const max = Math.max(own.total, owe.total);
  const hasGroups = own.groups.length + owe.groups.length > 0;

  if (!hasGroups && unconverted.length === 0) {
    return <p className={`py-8 text-center ${loneText}`}>No accounts to show</p>;
  }

  const toggle = (key: GroupKey) => setOpen((current) => (current === key ? null : key));
  // From the bar: go to the row, so what opened is in view and next in tab order.
  const pick = (key: GroupKey) => {
    toggle(key);
    rows.current.get(key)?.focus();
  };
  const rowRef = (key: GroupKey, el: HTMLButtonElement | null) => {
    if (el) rows.current.set(key, el);
    else rows.current.delete(key);
  };

  const barProps = { max, active: hovered, onHover: setHovered, onPick: pick };
  const legendProps = { open, hovered, onHover: setHovered, onToggle: toggle, rowRef };
  const summary = [
    describeSide("You own", own),
    describeSide("You owe", owe),
    `Net worth ${whole(netWorth)}`,
  ].join(". ");
  const currencies = [...new Set(unconverted.map((a) => (a.currency || "CAD").toUpperCase()))].sort();

  return (
    <div className="flex flex-col gap-8">
      {hasGroups && (
        <>
          {/* In words to assistive technology, and out of the tab order: the rows below do the same job. */}
          <p className="sr-only">{summary}</p>
          <div aria-hidden="true" className="flex flex-col gap-4">
            <SideBar label="What you own" side={own} gap={netWorth < 0 ? netWorth : null} {...barProps} />
            <SideBar label="What you owe" side={owe} gap={netWorth < 0 ? null : netWorth} {...barProps} />
          </div>
          <div className={`grid grid-cols-1 gap-8 items-start ${own.groups.length && owe.groups.length ? "lg:grid-cols-2 lg:gap-16" : ""}`}>
            {own.groups.length > 0 && <SideLegend title="What you own" side={own} {...legendProps} />}
            {owe.groups.length > 0 && <SideLegend title="What you owe" side={owe} {...legendProps} />}
          </div>
        </>
      )}

      {unconverted.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-main">Not in the picture</h3>
          <p className="text-sm text-sub break-words">
            There is no exchange rate yet for {joinNaturally(currencies)}.
          </p>
          <ul className="mt-2 border-y border-subtle divide-y divide-[var(--border-subtle)]">
            {unconverted.map((account) => (
              <li key={account.id}>
                <AccountRow account={account}>
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                    <div className="flex-1 basis-40 min-w-0">
                      <AccountName account={account} />
                    </div>
                    <Money value={account.current_balance} currency={account.currency} className="ml-auto text-base text-main" />
                  </div>
                </AccountRow>
              </li>
            ))}
          </ul>
        </div>
      )}

      {(crossed || hiddenCount > 0) && (
        <div className="text-sm text-sub flex flex-col gap-1">
          {crossed && (
            <p>
              Here, an account below zero counts as owed and an overpaid card or loan as owned, so both sides can be
              higher than Assets and Debt above. Net worth is the same.
            </p>
          )}
          {hiddenCount > 0 && (
            <p>
              {hiddenCount} {hiddenCount === 1 ? "account" : "accounts"} left out by the filter{" "}
              {hiddenCount === 1 ? "isn't" : "aren't"} shown.
            </p>
          )}
        </div>
      )}
    </div>
  );
};
