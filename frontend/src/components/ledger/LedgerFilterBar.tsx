import React, { useId, useRef, useState } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import type { Account, HouseholdMember, Tag } from "../../types";
import { fieldLabel, inputClass, secondaryButton } from "../common/ui";
import { Picker, type PickerOption } from "../common/Picker";
import { LedgerFilterDialog } from "./LedgerFilterDialog";
import {
  JOINT,
  NO_FILTERS,
  panelChips,
  rangeProblem,
  type FilterChip,
  type LedgerFilters,
  type LedgerSort,
} from "./ledgerFilters";
import type { useLedgerRoute } from "./useLedgerRoute";

interface Props {
  filters: Required<LedgerFilters>;
  sort: LedgerSort;
  route: ReturnType<typeof useLedgerRoute>;
  accounts: Account[];
  /** Listed last, in their own group. */
  closedAccounts?: Account[];
  /** Category options without "Uncategorized", which the panel offers. */
  categoryOptions: PickerOption[];
  householdMembers?: HouseholdMember[];
  /** Null until they have loaded. */
  tags?: Tag[] | null;
}

/** Search and the everyday filters, the rest behind "Filters", and what is switched on. */
export const LedgerFilterBar: React.FC<Props> = ({
  filters,
  sort,
  route,
  accounts,
  closedAccounts = [],
  categoryOptions,
  householdMembers,
  tags = null,
}) => {
  const tagSelectId = useId();
  const searchId = useId();
  const accountId = useId();
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  const filtersButton = useRef<HTMLButtonElement>(null);
  const { typed, type, commit } = route;

  // The address can name something since deleted: show it, so it can be cleared.
  const unknownAccount = filters.accountId !== "" && ![...accounts, ...closedAccounts].some((a) => a.id === filters.accountId);
  const unknownCategory = filters.categoryId !== "" && !categoryOptions.some((o) => o.value === filters.categoryId);
  const unknownMember =
    filters.memberId !== "" &&
    filters.memberId !== "unassigned" &&
    !householdMembers?.some((m) => m.id === filters.memberId);
  const tagId = filters.tagId ?? "";
  const unknownTag = tagId !== "" && tags !== null && !tags.some((t) => t.id === tagId);
  const hasPeople = Boolean(householdMembers?.length);

  const active = panelChips(filters);
  const chips: FilterChip[] = [
    ...(unknownAccount ? [{ id: "account", label: "Unknown account", clear: { account: "" } }] : []),
    ...(unknownCategory ? [{ id: "category", label: "Unknown category", clear: { category: "" } }] : []),
    ...(unknownMember ? [{ id: "person", label: "Unknown person", clear: { person: "" } }] : []),
    ...(unknownTag ? [{ id: "tag", label: "Unknown tag", clear: { tag: "" } }] : []),
    ...active,
  ];
  const problem = rangeProblem(filters);

  // The pressed chip disappears, so focus moves to the button beside it.
  const remove = (patch: FilterChip["clear"]) => {
    commit(patch);
    filtersButton.current?.focus();
  };

  return (
    <div className="flex-1 w-full min-w-0">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <div className="flex-1 basis-48 min-w-0">
          <label htmlFor={searchId} className={fieldLabel}>
            Search
          </label>
          <div className="relative">
            <Search
              className="w-4 h-4 text-sub absolute left-3 top-1/2 -translate-y-1/2"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <input
              id={searchId}
              type="text"
              placeholder="Payees, amounts, receipts"
              aria-label="Search payees, notes, amounts and receipts"
              value={typed.q}
              onChange={(e) => type("q", e.target.value)}
              className={`w-full pl-9 ${inputClass}`}
            />
          </div>
        </div>

        <div className="flex-1 basis-40 min-w-0">
          <label htmlFor={accountId} className={fieldLabel}>
            Account
          </label>
          <select
            id={accountId}
            value={filters.accountId}
            onChange={(e) => commit({ account: e.target.value })}
            className={inputClass}
          >
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
            {closedAccounts.length > 0 && (
              <optgroup label="Closed">
                {closedAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </optgroup>
            )}
            {unknownAccount && <option value={filters.accountId}>Unknown account</option>}
          </select>
        </div>

        <Picker
          className="flex-1 basis-40"
          label="Category"
          options={[
            { value: "", label: "All categories" },
            ...categoryOptions,
            ...(unknownCategory ? [{ value: filters.categoryId, label: "Unknown category" }] : []),
          ]}
          value={filters.categoryId}
          // A category and "Uncategorized only" can't both match.
          onChange={(value) => commit(value ? { category: value, uncategorized: "" } : { category: "" })}
        />

        {hasPeople && (
          <Picker
            className="flex-1 basis-40"
            label="Person"
            options={[
              { value: "", label: "All members" },
              ...householdMembers!.map((m) => ({ value: m.id, member: m })),
              { value: "unassigned", label: JOINT },
              ...(unknownMember ? [{ value: filters.memberId, label: "Unknown person" }] : []),
            ]}
            value={filters.memberId}
            onChange={(value) => commit({ person: value })}
          />
        )}

        {(Boolean(tags?.length) || tagId !== "") && (
          <div className="flex-1 basis-40 min-w-0">
            <label htmlFor={tagSelectId} className={fieldLabel}>
              Tag
            </label>
            <select id={tagSelectId} value={tagId} onChange={(e) => commit({ tag: e.target.value })} className={inputClass}>
              <option value="">All tags</option>
              {tags?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              {tagId !== "" && !tags?.some((t) => t.id === tagId) && (
                <option value={tagId}>{unknownTag ? "Unknown tag" : "Loading…"}</option>
              )}
            </select>
          </div>
        )}

        <button
          ref={filtersButton}
          type="button"
          aria-haspopup="dialog"
          aria-label={active.length ? `Filters, ${active.length} active` : "Filters"}
          onClick={() => setIsPanelOpen(true)}
          className={secondaryButton}
        >
          <SlidersHorizontal className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
          <span>{active.length ? `Filters (${active.length})` : "Filters"}</span>
        </button>
      </div>

      {chips.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <ul className="contents" aria-label="Active filters">
            {chips.map((chip) => (
              <li key={chip.id} className="min-w-0">
                <button
                  type="button"
                  aria-label={`Remove filter: ${chip.label}`}
                  onClick={() => remove(chip.clear)}
                  className="inline-flex max-w-full min-h-11 md:min-h-8 items-center gap-1.5 rounded-md px-2.5 py-1 text-left text-sm bg-accent-subtle text-accent-subtle font-semibold cursor-pointer"
                >
                  <span className="min-w-0 break-words">{chip.label}</span>
                  <X size={14} strokeWidth={2} aria-hidden="true" className="shrink-0" />
                </button>
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => remove(NO_FILTERS)} className={secondaryButton}>
            Clear filters
          </button>
        </div>
      )}
      {problem && (
        <p role="status" className="mt-2 text-sm text-negative break-words">
          {problem}
        </p>
      )}

      {isPanelOpen && (
        <LedgerFilterDialog filters={filters} sort={sort} route={route} onClose={() => setIsPanelOpen(false)} />
      )}
    </div>
  );
};
