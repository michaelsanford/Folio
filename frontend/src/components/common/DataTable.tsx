import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, type LucideIcon } from "lucide-react";
import { FilterChips, ToggleChip } from "./FilterChips";
import { ListRow, type ListRowProps } from "./ListRow";
import { checkboxClass } from "./ui";

export type RowId = string | number;

export interface Column<Row> {
  key: string;
  label: string;
  align?: "left" | "right";
  /** Kept for callers; text always wraps, never scrolls sideways. */
  nowrap?: boolean;
  /** 3 = hidden below 720px of table width. */
  priority?: 1 | 2 | 3;
  /** The header becomes a button that asks the owner to sort by this column. */
  sortable?: boolean;
  /** Gets a Show chip. */
  optional?: boolean;
  /** Optional columns start shown unless false. */
  defaultShown?: boolean;
  /** Width utility for the header cell, e.g. "w-[28ch]". */
  width?: string;
  render: (row: Row, shown: Record<string, boolean>) => React.ReactNode;
}

export interface DetailOption {
  id: string;
  label: string;
  defaultShown?: boolean;
}

export interface RowAction<Row> {
  icon: LucideIcon;
  /** A different icon for some rows. */
  iconFor?: (row: Row) => LucideIcon;
  label: (row: Row) => string;
  onSelect: (row: Row) => void;
  hidden?: (row: Row) => boolean;
}

export interface DataTableProps<Row extends { id: RowId }> {
  columns: Column<Row>[];
  rows: Row[];
  /** Screen-reader caption. */
  caption: string;
  /** Optional parts of a cell (e.g. Bank text under the payee) that get a Show chip. */
  details?: DetailOption[];
  /** Ids of the optional columns and details that are on; null means each one's default. */
  shown?: string[] | null;
  onShownChange?: (ids: string[]) => void;
  showLabel?: string;

  /** Adds the Bulk edit toggle; checkboxes appear only while it is on. */
  selectable?: boolean;
  bulkEdit?: boolean;
  onBulkEditChange?: (on: boolean) => void;
  selected?: ReadonlySet<RowId>;
  onSelectionChange?: (ids: Set<RowId>) => void;
  /** Whether a row can be selected (e.g. a locked year). */
  canSelectRow?: (row: Row) => boolean;
  /** Shown beside the count while rows are selected. */
  bulkActions?: React.ReactNode;
  /** Name for a row's checkbox, e.g. "Select Metro, 2026-11-26". */
  rowLabel: (row: Row) => string;

  /** Shown on hover and focus at the row's end. Never a delete. */
  rowActions?: RowAction<Row>[];
  /** Maps a row to a ListRow; used below 560px of table width. */
  toListRow?: (row: Row, shown: Record<string, boolean>) => ListRowProps;
  onRowOpen?: (row: Row) => void;
  /** A message in place of the rows (loading, empty). */
  emptyMessage?: React.ReactNode;
  className?: string;
  /** The column the rows are sorted by, if any (shown with `aria-sort`). */
  sortKey?: string | null;
  sortDirection?: "asc" | "desc";
  /** Called when a sortable header is pressed. The owner sorts the rows. */
  onSortChange?: (key: string) => void;
}

const NARROW = 560;

/** Which optional ids are on: the stored choice, or each one's default. */
export function resolveShown(
  optional: Array<{ id: string; defaultShown?: boolean }>,
  shown: string[] | null | undefined,
): Record<string, boolean> {
  return Object.fromEntries(
    optional.map((o) => [o.id, shown ? shown.includes(o.id) : o.defaultShown !== false]),
  );
}

/** Width of an element, from a ResizeObserver; null until measured (or with no observer). */
function useWidth(ref: React.RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? null));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/**
 * The desktop workbench. One or two lines per row, columns space-6 apart,
 * figures right-aligned with decimals in one column, a sticky header.
 *
 * A "Show" row of toggle chips turns optional columns and cell details on and
 * off; Bulk edit is a separate mode at its end: checkboxes appear only while
 * it is on, and turning it off clears the selection. The table measures its
 * own width: priority 3 columns hide below 720px, and below 560px it becomes
 * a list of ListRows. Nothing scrolls sideways.
 */
export function DataTable<Row extends { id: RowId }>({
  columns,
  rows,
  caption,
  details = [],
  shown: shownIds,
  onShownChange,
  showLabel = "Show",
  selectable,
  bulkEdit = false,
  onBulkEditChange,
  selected = new Set<RowId>(),
  onSelectionChange,
  canSelectRow = () => true,
  bulkActions,
  rowLabel,
  rowActions = [],
  toListRow,
  onRowOpen,
  emptyMessage,
  className,
  sortKey = null,
  sortDirection = "asc",
  onSortChange,
}: DataTableProps<Row>) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const width = useWidth(wrapRef);
  const isNarrow = width !== null && width < NARROW;
  const narrow = Boolean(toListRow) && isNarrow;
  // No phone mapping given: restack each row as a card of label/value pairs.
  const cards = !toListRow && isNarrow;

  const optional = useMemo(
    () => [
      ...columns.filter((c) => c.optional).map((c) => ({ id: c.key, label: c.label, defaultShown: c.defaultShown })),
      ...details,
    ],
    [columns, details],
  );
  const shown = useMemo(() => resolveShown(optional, shownIds), [optional, shownIds]);
  const visibleColumns = columns.filter((c) => !c.optional || shown[c.key]);

  const selectableRows = rows.filter(canSelectRow);
  const allSelected = selectableRows.length > 0 && selectableRows.every((r) => selected.has(r.id));
  const someSelected = selected.size > 0;

  const setBulkEdit = (on: boolean) => {
    onBulkEditChange?.(on);
    if (!on && selected.size > 0) onSelectionChange?.(new Set());
  };
  const toggleRow = (id: RowId) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onSelectionChange?.(next);
  };
  const toggleAll = () => onSelectionChange?.(allSelected ? new Set() : new Set(selectableRows.map((r) => r.id)));

  const showRow = optional.length > 0 || selectable;
  const colCount = visibleColumns.length + (bulkEdit ? 1 : 0) + (rowActions.length ? 1 : 0);

  const priorityClass = (c: Column<Row>) => (c.priority === 3 ? "@max-[720px]:hidden" : "");

  return (
    <div ref={wrapRef} className={`@container min-w-0 ${className ?? ""}`}>
      {showRow && !narrow && !cards ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          {optional.length > 0 ? (
            <FilterChips
              multiple
              label={`${showLabel} columns`}
              prefix={showLabel}
              options={optional.map((o) => ({ id: o.id, label: o.label }))}
              value={optional.filter((o) => shown[o.id]).map((o) => o.id)}
              onChange={(ids) => onShownChange?.(ids)}
            />
          ) : (
            <span />
          )}
          {selectable ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              {bulkEdit && someSelected ? (
                <>
                  <span className="text-sm text-main font-semibold" role="status">
                    {selected.size} selected
                  </span>
                  {bulkActions}
                </>
              ) : null}
              <ToggleChip pressed={bulkEdit} onChange={setBulkEdit}>
                Bulk edit
              </ToggleChip>
            </div>
          ) : null}
        </div>
      ) : null}

      {narrow && toListRow ? (
        rows.length === 0 ? (
          <p className="py-8 text-center text-sub">{emptyMessage}</p>
        ) : (
          <ul className="money-stack" aria-label={caption}>
            {rows.map((row) => {
              const props = toListRow(row, shown);
              return (
                <ListRow
                  key={row.id}
                  {...props}
                  onClick={props.onClick ?? (onRowOpen ? () => onRowOpen(row) : undefined)}
                />
              );
            })}
          </ul>
        )
      ) : cards ? (
        rows.length === 0 ? (
          <p className="py-8 text-center text-sub">{emptyMessage}</p>
        ) : (
          <ul className="money-stack divide-y divide-subtle" aria-label={caption}>
            {rows.map((row) => (
              <li key={row.id} className="py-3">
                <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-1.5 text-sm">
                  {visibleColumns.map((c) => (
                    <React.Fragment key={c.key}>
                      <dt className="text-sub break-words">{c.label}</dt>
                      <dd className="text-main text-right break-words min-w-0">{c.render(row, shown)}</dd>
                    </React.Fragment>
                  ))}
                </dl>
                {onRowOpen ? (
                  <button type="button" onClick={() => onRowOpen(row)} className="mt-2 text-sm text-accent-subtle underline underline-offset-4 cursor-pointer">
                    Open {rowLabel(row)}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )
      ) : (
        <table className="money-stack w-full border-collapse text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 z-10 bg-canvas">
            <tr className="border-b border-strong">
              {bulkEdit ? (
                <th scope="col" className="w-10 py-2 pr-3 text-left align-bottom">
                  <input
                    type="checkbox"
                    className={checkboxClass}
                    aria-label="Select all"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someSelected && !allSelected;
                    }}
                    onChange={toggleAll}
                  />
                </th>
              ) : null}
              {visibleColumns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  aria-sort={c.sortable ? (sortKey === c.key ? (sortDirection === "asc" ? "ascending" : "descending") : "none") : undefined}
                  className={`py-2 px-3 first:pl-0 last:pr-0 align-bottom text-sm font-normal text-sub break-words ${
                    c.align === "right" ? "text-right" : "text-left"
                  } ${c.width ?? ""} ${priorityClass(c)}`}
                >
                  {c.sortable ? (
                    <button
                      type="button"
                      onClick={() => onSortChange?.(c.key)}
                      className="inline-flex min-h-11 md:min-h-8 items-center gap-1 text-left cursor-pointer hover:text-main"
                    >
                      <span>{c.label}</span>
                      {sortKey === c.key ? (
                        sortDirection === "asc" ? <ArrowUp size={14} aria-hidden="true" /> : <ArrowDown size={14} aria-hidden="true" />
                      ) : (
                        <ArrowUpDown size={14} aria-hidden="true" className="opacity-50" />
                      )}
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              ))}
              {rowActions.length ? (
                <th scope="col" className="w-20 py-2 pl-3">
                  <span className="sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={colCount} className="py-8 text-center text-sub">
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const isSelected = selected.has(row.id);
                return (
                  <tr
                    key={row.id}
                    className={`group border-b border-subtle align-top transition-colors hover:bg-[var(--bg-surface-hover)] ${
                      isSelected ? "bg-accent-subtle" : ""
                    }`}
                  >
                    {bulkEdit ? (
                      <td className="w-10 py-3 pr-3">
                        <input
                          type="checkbox"
                          className={checkboxClass}
                          aria-label={rowLabel(row)}
                          checked={isSelected}
                          disabled={!canSelectRow(row)}
                          onChange={() => toggleRow(row.id)}
                        />
                      </td>
                    ) : null}
                    {visibleColumns.map((c) => (
                      <td
                        key={c.key}
                        className={`min-h-11 py-3 px-3 first:pl-0 last:pr-0 break-words ${
                          c.align === "right" ? "text-right" : "text-left"
                        } ${priorityClass(c)}`}
                      >
                        {c.render(row, shown)}
                      </td>
                    ))}
                    {rowActions.length ? (
                      <td className="py-2 pl-3 text-right">
                        <span className="inline-flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100">
                          {rowActions
                            // Keyed by position, so a button whose name changes keeps focus.
                            .map((a, index) => {
                              if (a.hidden?.(row)) return null;
                              const Icon = a.iconFor?.(row) ?? a.icon;
                              const name = a.label(row);
                              return (
                                <button
                                  key={index}
                                  type="button"
                                  aria-label={name}
                                  title={name}
                                  onClick={() => a.onSelect(row)}
                                  className="size-9 inline-flex items-center justify-center rounded-full text-sub hover:text-main hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                                >
                                  <Icon size={18} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                              );
                            })}
                        </span>
                      </td>
                    ) : null}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}
