import React, { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import type { HouseholdMember, ReportGroup, ReportParams, ReportResponse } from "../../types";
import { formatNumber, formatPercent } from "../../utils/format";
import { navigate, routeHref, type RouteParams } from "../../utils/route";
import { CategoryChip } from "../common/CategoryChip";
import { MemberName } from "../common/MemberName";
import { Money } from "../common/Money";
import { secondaryButton, sectionHeader, sectionSub, sectionTitle } from "../common/ui";
import { JOINT } from "../ledger/ledgerFilters";
import { TagChip } from "../tags/TagChip";
import { ChangeText } from "./ChangeText";
import { ledgerParams } from "./ledgerLink";
import { GROUPS } from "./reportParams";
import { reportChange } from "./reportText";

export const PAGE = 25;
/** Below `lg` there is no room for the table beside the menu. */
const NARROW = "(max-width: 63.99rem)";

const groupName = (group: ReportGroup, by: ReportParams["group_by"]) =>
  by === "member" && group.id === "unassigned" ? JOINT : group.label;

const Name: React.FC<{ group: ReportGroup; by: ReportParams["group_by"]; members: HouseholdMember[] }> = ({
  group,
  by,
  members,
}) => {
  if (by === "category") {
    return (
      <CategoryChip
        category={group.id === "uncategorized" ? null : { name: group.label, color: group.color, icon: group.icon }}
      />
    );
  }
  if (by === "tag" && group.id !== "untagged") return <TagChip tag={{ name: group.label, color: group.color }} />;
  const member = by === "member" ? members.find((m) => m.id === group.id) : undefined;
  if (member) return <MemberName member={member} />;
  return <span className="min-w-0 break-words text-main">{groupName(group, by)}</span>;
};

const linkClass = `${secondaryButton} h-auto md:h-auto min-h-11 md:min-h-10 py-1 -ml-4`;

/** A real link where the address can say it all; a button for a payee, which it may not. */
const LedgerLink: React.FC<{ name: string; params: RouteParams }> = ({ name, params }) => {
  const label = `${name}: see transactions`;
  if (params.q !== undefined) {
    return (
      <button type="button" data-ledger aria-label={label} onClick={() => navigate("ledger", params)} className={linkClass}>
        See transactions
      </button>
    );
  }
  return (
    <a
      data-ledger
      href={routeHref({ view: "ledger", params })}
      aria-label={label}
      onClick={(e) => {
        // Leave opening in a new tab or window to the browser.
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate("ledger", params);
      }}
      className={linkClass}
    >
      See transactions
    </a>
  );
};

/** How long the group's bar is against the largest; refunds get none. */
const Bar: React.FC<{ value: number; max: number }> = ({ value, max }) => (
  <div aria-hidden="true" className="mt-1 h-1.5 rounded-full bg-surface-subtle">
    {value > 0 && max > 0 && (
      <div
        data-bar
        className="h-full rounded-full"
        style={{ width: `${Math.min((value / max) * 100, 100)}%`, backgroundColor: "var(--text-secondary)" }}
      />
    )}
  </div>
);

interface Row {
  key: string;
  name: string;
  label: React.ReactNode;
  total: number;
  previous: number | null;
  share: number | null;
  params: RouteParams | null;
}

interface Props {
  report: ReportResponse;
  /** What the report answered. */
  query: ReportParams;
  householdMembers: HouseholdMember[];
}

/** Every group, largest first, 25 at a time. Give it a key per query so it starts over. */
export const ReportGroups: React.FC<Props> = ({ report, query, householdMembers }) => {
  const [shown, setShown] = useState(PAGE);
  const [focusAt, setFocusAt] = useState<number | null>(null);
  const root = useRef<HTMLElement>(null);
  const isNarrow = useMediaQuery(NARROW);
  const { groups, other, currency, kind } = report;
  const compared = report.previous_start !== null && report.previous_has_records !== false;
  const heading = `By ${GROUPS.find((g) => g.api === report.group_by)!.label.toLowerCase()}`;

  // The first of the newly shown rows takes focus: the button may be gone.
  useEffect(() => {
    if (focusAt === null) return;
    const row = root.current?.querySelectorAll<HTMLElement>("[data-row]")[focusAt];
    (row?.querySelector<HTMLElement>("[data-ledger]") ?? row)?.focus();
    setFocusAt(null);
  }, [focusAt]);

  const allShown = shown >= groups.length;
  const rows: Row[] = groups.slice(0, shown).map((g) => {
    const name = groupName(g, report.group_by);
    return {
      key: g.id,
      name,
      label: <Name group={g} by={report.group_by} members={householdMembers} />,
      total: g.total,
      previous: g.previous_total,
      share: g.share_percent,
      params: ledgerParams(query, g.id),
    };
  });
  // What the listed groups leave out only adds up once they are all on screen.
  if (other && allShown) {
    const name = `${formatNumber(other.group_count)} more`;
    rows.push({
      key: "\u0000other",
      name,
      label: <span className="text-sub">{name}</span>,
      total: other.total,
      previous: other.previous_total,
      share: report.total > 0 ? (other.total / report.total) * 100 : null,
      params: null,
    });
  }
  const max = Math.max(0, ...groups.map((g) => g.total));

  const share = (row: Row) => (row.share === null ? "No share" : formatPercent(Math.round(row.share * 10) / 10));
  const change = (row: Row) => <ChangeText change={reportChange(row.total, row.previous ?? 0, kind, currency)} />;

  const list = (
    <ul aria-label={heading} className="border-y border-subtle divide-y divide-[var(--border-subtle)]">
      {rows.map((row) => (
        <li key={row.key} data-row tabIndex={-1} className="py-3 px-1 md:px-3 space-y-1">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
            <div className="flex-1 basis-40 min-w-0 break-words">{row.label}</div>
            <div className="ml-auto text-right">
              <p className="text-main">
                <Money value={row.total} currency={currency} />
              </p>
              <p className="text-sm text-sub">
                {row.share === null ? share(row) : `${share(row)} of the total`}
              </p>
            </div>
          </div>
          <Bar value={row.total} max={max} />
          {compared && <p className="text-sm">{change(row)}</p>}
          {row.params && <LedgerLink name={row.name} params={row.params} />}
        </li>
      ))}
    </ul>
  );

  const table = (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">{heading}, largest first</caption>
      <thead className="text-sub border-b border-subtle">
        <tr>
          <th scope="col" className="py-2 px-2 font-normal">Name</th>
          <th scope="col" className="py-2 px-2 font-normal text-right">Amount</th>
          <th scope="col" className="py-2 px-2 font-normal text-right">Share</th>
          {compared && <th scope="col" className="py-2 px-2 font-normal">Change</th>}
          <th scope="col" className="py-2 px-2 font-normal">
            <span className="sr-only">Transactions</span>
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--border-subtle)]">
        {rows.map((row) => (
          <tr key={row.key} data-row tabIndex={-1} className="align-middle">
            <th scope="row" className="w-2/5 py-2 px-2 font-normal break-words">
              {row.label}
              <Bar value={row.total} max={max} />
            </th>
            <td className="py-2 px-2 text-right text-main">
              <Money value={row.total} currency={currency} />
            </td>
            <td className="py-2 px-2 text-right text-sub tabular-nums">{share(row)}</td>
            {compared && <td className="py-2 px-2 break-words">{change(row)}</td>}
            <td className="py-2 pl-6 pr-2">{row.params && <LedgerLink name={row.name} params={row.params} />}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <section ref={root} className="min-w-0" aria-labelledby="report-groups">
      <div className={sectionHeader}>
        <h2 id="report-groups" className={sectionTitle}>
          {heading}
        </h2>
        {report.groups_overlap && (
          <p className={`${sectionSub} break-words`}>
            A transaction with two tags counts in both, so these add up to more than the total.
          </p>
        )}
      </div>
      {isNarrow ? list : table}
      {!allShown && (
        <button
          type="button"
          onClick={() => {
            setFocusAt(shown);
            setShown(shown + PAGE);
          }}
          className={`${secondaryButton} mt-3`}
        >
          Show more
        </button>
      )}
    </section>
  );
};
