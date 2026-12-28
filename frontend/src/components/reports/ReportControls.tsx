import React, { useId, useState } from "react";
import type { Tag } from "../../types";
import { isOpenAccount } from "../../utils/accounts";
import { setRouteParams, type RouteParams } from "../../utils/route";
import { Picker } from "../common/Picker";
import { fieldLabel, inputClass, secondaryButton, segmentButton, segmentTrack, selectClass } from "../common/ui";
import { JOINT } from "../ledger/ledgerFilters";
import {
  COMPARISONS,
  GROUPS,
  NO_REPORT_FILTERS,
  RANGES,
  validDay,
  type Known,
  type ReportView,
} from "./reportParams";

const field = "flex-1 basis-40 min-w-0";

const Select: React.FC<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}> = ({ label, value, onChange, children }) => {
  const id = useId();
  return (
    <div className={field}>
      <label htmlFor={id} className={fieldLabel}>
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={selectClass}>
        {children}
      </select>
    </div>
  );
};

/** Keeps what is being typed; the address only ever gets a whole, real date. */
const DateField: React.FC<{ label: string; value: string; onChange: (value: string) => void }> = ({
  label,
  value,
  onChange,
}) => {
  const id = useId();
  const [typed, setTyped] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setTyped(value);
  }
  return (
    <div className={field}>
      <label htmlFor={id} className={fieldLabel}>
        {label}
      </label>
      <input
        id={id}
        type="date"
        min="1900-01-01"
        max="2100-12-31"
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          if (validDay(e.target.value)) onChange(e.target.value);
        }}
        onBlur={() => {
          if (!validDay(typed)) setTyped(value);
        }}
        className={inputClass}
      />
    </div>
  );
};

const options = (choices: readonly { id: string; label: string }[]) =>
  choices.map((c) => (
    <option key={c.id} value={c.id}>
      {c.label}
    </option>
  ));

/** A default stays out of the address. */
const write = (key: keyof RouteParams, value: string, fallback = "") =>
  setRouteParams({ [key]: value === fallback ? "" : value });

export const ReportControls: React.FC<{ view: ReportView; known: Known }> = ({ view, known }) => {
  const { accounts, categories, householdMembers, tags } = known;
  const visible = accounts.filter((a) => !a.redacted);
  const open = visible.filter(isOpenAccount);
  const closed = visible.filter((a) => !isOpenAccount(a));
  const filtered = Boolean(view.account || view.category || view.person || view.tag);

  const chooseRange = (range: string) =>
    setRouteParams({
      range: range === "this-year" ? "" : range,
      // Custom starts from the dates on screen.
      from: range === "custom" ? view.from : "",
      to: range === "custom" ? view.to : "",
    });

  const accountOptions = (list: typeof accounts) =>
    list.map((a) => (
      <option key={a.id} value={a.id}>
        {a.name}
      </option>
    ));

  return (
    <div className="space-y-4">
      <div role="group" aria-label="Spending or income" className={segmentTrack}>
        {(["expense", "income"] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            aria-pressed={view.kind === kind}
            onClick={() => write("kind", kind, "expense")}
            className={segmentButton(view.kind === kind)}
          >
            {kind === "expense" ? "Spending" : "Income"}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <Select label="Grouped by" value={view.group} onChange={(v) => write("group", v, "category")}>
          {options(GROUPS)}
        </Select>
        <Select label="Dates" value={view.range} onChange={chooseRange}>
          {options(RANGES)}
        </Select>
        {view.range === "custom" && (
          <>
            <DateField label="From" value={view.from} onChange={(v) => setRouteParams({ from: v, to: view.to })} />
            <DateField label="To" value={view.to} onChange={(v) => setRouteParams({ from: view.from, to: v })} />
          </>
        )}
        <Select label="Compare with" value={view.compare} onChange={(v) => write("compare", v, "previous_year")}>
          {options(COMPARISONS)}
        </Select>
      </div>

      <div role="group" aria-label="Filters" className="flex flex-wrap items-end gap-x-4 gap-y-3">
        <Select label="Account" value={view.account} onChange={(v) => write("account", v)}>
          <option value="">All accounts</option>
          {accountOptions(open)}
          {closed.length > 0 && <optgroup label="Closed">{accountOptions(closed)}</optgroup>}
        </Select>
        <Picker
          className="flex-1 basis-40"
          label="Category"
          options={[
            { value: "", label: "All categories" },
            { value: "uncategorized", category: null },
            ...categories.filter((c) => c.type !== "TRANSFER").map((c) => ({ value: c.id, category: c })),
          ]}
          value={view.category}
          onChange={(v) => write("category", v)}
        />
        {householdMembers.length > 0 && (
          <Picker
            className="flex-1 basis-40"
            label="Person"
            options={[
              { value: "", label: "All members" },
              ...householdMembers.map((m) => ({ value: m.id, member: m })),
              { value: "unassigned", label: JOINT },
            ]}
            value={view.person}
            onChange={(v) => write("person", v)}
          />
        )}
        {(Boolean(tags?.length) || view.tag !== "") && (
          <Select label="Tag" value={view.tag} onChange={(v) => write("tag", v)}>
            <option value="">All tags</option>
            {tags?.map((t: Tag) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
            {view.tag !== "" && !tags?.some((t) => t.id === view.tag) && <option value={view.tag}>Chosen tag</option>}
          </Select>
        )}
        {filtered && (
          <button type="button" onClick={() => setRouteParams(NO_REPORT_FILTERS)} className={secondaryButton}>
            Clear filters
          </button>
        )}
      </div>
    </div>
  );
};
