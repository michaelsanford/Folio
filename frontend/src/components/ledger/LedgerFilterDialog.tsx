import React, { useId } from "react";
import { Dialog } from "../common/Dialog";
import { FilterChips } from "../common/FilterChips";
import { NumberField } from "../common/NumberField";
import { checkboxClass, fieldLabel, inputClass, primaryButton, secondaryButton } from "../common/ui";
import {
  DATE_PRESETS,
  NO_FILTERS,
  SORT_CHOICES,
  presetRange,
  rangeProblem,
  sortParams,
  type LedgerFilters,
  type LedgerSort,
} from "./ledgerFilters";
import type { useLedgerRoute } from "./useLedgerRoute";

interface Props {
  filters: Required<LedgerFilters>;
  sort: LedgerSort;
  route: ReturnType<typeof useLedgerRoute>;
  onClose: () => void;
}

/** The less common filters and the sort order. Changes apply as they are made. */
export const LedgerFilterDialog: React.FC<Props> = ({ filters, sort, route, onClose }) => {
  const ids = { sort: useId(), from: useId(), to: useId(), min: useId(), max: useId() };
  const { typed, type, commit } = route;
  const preset = DATE_PRESETS.find((p) => {
    const range = presetRange(p.id);
    return range.from === filters.from && range.to === filters.to;
  });
  const problem = rangeProblem(filters);

  return (
    <Dialog
      title="Filter and sort"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={() => commit(NO_FILTERS)} className={secondaryButton}>
            Clear filters
          </button>
          <button type="button" onClick={onClose} className={primaryButton}>
            Done
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <div>
          <label htmlFor={ids.sort} className={fieldLabel}>
            Sort by
          </label>
          <select
            id={ids.sort}
            value={`${sort.key}:${sort.order}`}
            onChange={(e) => {
              const choice = SORT_CHOICES.find((c) => `${c.sort.key}:${c.sort.order}` === e.target.value);
              if (choice) commit(sortParams(choice.sort));
            }}
            className={inputClass}
          >
            {SORT_CHOICES.map((c) => (
              <option key={c.label} value={`${c.sort.key}:${c.sort.order}`}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        <fieldset className="space-y-3">
          <legend className={fieldLabel}>Dates</legend>
          <FilterChips
            label="Date presets"
            options={DATE_PRESETS.map((p) => ({ id: p.id, label: p.label }))}
            value={preset?.id ?? ""}
            onChange={(id) => commit(presetRange(id))}
          />
          <div className="flex flex-wrap gap-3">
            {(["from", "to"] as const).map((key) => (
              <div key={key} className="flex-1 basis-36 min-w-0">
                <label htmlFor={ids[key]} className={fieldLabel}>
                  {key === "from" ? "From" : "To"}
                </label>
                <input
                  id={ids[key]}
                  type="date"
                  value={filters[key]}
                  onChange={(e) => commit({ [key]: e.target.value })}
                  className={inputClass}
                />
              </div>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className={fieldLabel}>Amount, money in or out</legend>
          <div className="flex flex-wrap gap-3">
            {(["min", "max"] as const).map((key) => (
              <div key={key} className="flex-1 basis-32 min-w-0">
                <label htmlFor={ids[key]} className={fieldLabel}>
                  {key === "min" ? "At least" : "At most"}
                </label>
                <NumberField
                  id={ids[key]}
                  step="0.01"
                  min="0"
                  value={typed[key] === "" ? null : Number(typed[key])}
                  onValueChange={(v) => type(key, v === null ? "" : String(Math.abs(v)))}
                  className={`tabular-nums ${inputClass}`}
                />
              </div>
            ))}
          </div>
        </fieldset>

        <label className="flex min-h-11 md:min-h-8 items-center gap-2 text-base md:text-sm text-main cursor-pointer">
          <input
            type="checkbox"
            checked={filters.uncategorized}
            onChange={(e) =>
              commit(e.target.checked ? { uncategorized: "1", category: "" } : { uncategorized: "" })
            }
            className={checkboxClass}
          />
          Uncategorized only
        </label>

        {problem && (
          <p role="alert" className="text-sm text-negative break-words">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
};
