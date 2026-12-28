import React, { useEffect, useId, useRef, useState } from "react";
import { ChevronRight, Merge, Pencil, Plus, Trash2 } from "lucide-react";
import type { Category, CategoryType } from "../../types";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { ActionSheet, DetailList } from "../common/ActionSheet";
import { CategoryChip } from "../common/CategoryChip";
import {
  dangerIconButton,
  iconButton,
  inputClass,
  loneText,
  pageStack,
  primaryButton,
  section,
  sectionHeader,
  sectionTitle,
} from "../common/ui";
import { CategoryDialog } from "./CategoryDialog";
import { DeleteCategoryDialog, MergeCategoryDialog } from "./CategoryRemovalDialogs";

const GROUPS: ReadonlyArray<readonly [CategoryType, string]> = [
  ["EXPENSE", "Expense"],
  ["INCOME", "Income"],
  ["TRANSFER", "Transfer"],
];

/** Lists shorter than this are quicker to read than to filter. */
const FILTER_FROM = 10;

type Action = { kind: "edit" | "merge" | "delete" | "sheet"; category: Category } | { kind: "add" };

/** Only spending has a budget, so other types say nothing. */
const budgetedText = (c: Category) =>
  c.type !== "EXPENSE" ? null : c.is_budgeted ? "Budgeted" : "Not budgeted";

interface CategoriesSectionProps {
  categories: Category[];
  /** A category was added, changed, merged or deleted: reload what shows them. */
  onChanged: () => void;
}

export const CategoriesSection: React.FC<CategoriesSectionProps> = ({ categories, onChanged }) => {
  const filterId = useId();
  const isPhone = useIsPhone();
  const [filter, setFilter] = useState("");
  const [action, setAction] = useState<Action | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);

  // A merged or deleted category's row goes, taking focus with it: hold it here.
  useEffect(() => {
    if (!refocus) return;
    addRef.current?.focus();
    setRefocus(false);
  }, [refocus]);

  const close = () => setAction(null);
  const saved = () => {
    close();
    onChanged();
  };
  const removed = () => {
    saved();
    setRefocus(true);
  };

  const showFilter = categories.length >= FILTER_FROM;
  const query = showFilter ? filter.trim().toLowerCase() : "";
  const shown = categories.filter((c) => c.name.toLowerCase().includes(query));

  const actionsFor = (category: Category) =>
    (
      [
        ["edit", "Edit", Pencil, iconButton],
        ["merge", "Merge", Merge, iconButton],
        ["delete", "Delete", Trash2, dangerIconButton],
      ] as const
    ).map(([kind, verb, Icon, className]) => (
      <button
        key={kind}
        type="button"
        onClick={() => setAction({ kind, category })}
        aria-label={`${verb} category ${category.name}`}
        title={`${verb} category`}
        className={className}
      >
        <Icon className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
      </button>
    ));

  return (
    <div className={pageStack}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        {showFilter && (
          <div className="min-w-0 flex-1 basis-60">
            <label htmlFor={filterId} className="sr-only">
              Filter categories
            </label>
            <input
              id={filterId}
              type="search"
              placeholder="Filter categories"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className={`${inputClass} sm:max-w-md`}
            />
          </div>
        )}
        <button
          ref={addRef}
          type="button"
          onClick={() => setAction({ kind: "add" })}
          className={`${primaryButton} shrink-0 ml-auto`}
        >
          <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add category
        </button>
      </div>

      {query && shown.length === 0 && (
        <p role="status" className={`${loneText} text-center break-words`}>
          No categories match "{filter.trim()}".
        </p>
      )}

      {GROUPS.map(([type, label]) => {
        const group = shown.filter((c) => c.type === type);
        if (group.length === 0) return null;
        return (
          <section key={type} className={section} aria-label={`${label} categories`}>
            <div className={sectionHeader}>
              <h2 className={sectionTitle}>{label}</h2>
            </div>
            <ul className="border-y border-subtle divide-y divide-[var(--border-subtle)]">
              {group.map((c) => (
                <li key={c.id}>
                  {isPhone ? (
                    <button
                      type="button"
                      onClick={() => setAction({ kind: "sheet", category: c })}
                      aria-label={`Category ${c.name}, details and actions`}
                      className="w-full min-h-[52px] px-1 py-3 flex items-center gap-3 text-left bg-surface-hover cursor-pointer"
                    >
                      <span className="flex-1 min-w-0 flex flex-wrap items-center justify-between gap-2">
                        <CategoryChip category={c} />
                        <span className="text-sm text-sub">{budgetedText(c)}</span>
                      </span>
                      <ChevronRight className="w-5 h-5 text-sub shrink-0" strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  ) : (
                    <div className="min-h-12 py-1 px-3 flex items-center gap-3 bg-surface-hover">
                      <div className="flex-1 min-w-0">
                        <CategoryChip category={c} />
                      </div>
                      <span className="text-sm text-sub">{budgetedText(c)}</span>
                      <div className="flex flex-wrap justify-end gap-1">{actionsFor(c)}</div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}

      {action?.kind === "sheet" && (
        <ActionSheet
          open
          onClose={close}
          title={action.category.name}
          actions={[
            { label: "Edit category", icon: Pencil, keepOpen: true, onSelect: () => setAction({ ...action, kind: "edit" }) },
            { label: "Merge into another", icon: Merge, keepOpen: true, onSelect: () => setAction({ ...action, kind: "merge" }) },
            { label: "Delete category", icon: Trash2, destructive: true, keepOpen: true, onSelect: () => setAction({ ...action, kind: "delete" }) },
          ]}
        >
          <DetailList
            items={[
              ["Category", <CategoryChip key="chip" category={action.category} />],
              budgetedText(action.category) && ["Budget", budgetedText(action.category)],
            ]}
          />
        </ActionSheet>
      )}

      <CategoryDialog
        open={action?.kind === "add" || action?.kind === "edit"}
        category={action?.kind === "edit" ? action.category : null}
        onClose={close}
        onSaved={saved}
      />
      {action?.kind === "merge" && (
        <MergeCategoryDialog category={action.category} categories={categories} onClose={close} onDone={removed} />
      )}
      {action?.kind === "delete" && (
        <DeleteCategoryDialog category={action.category} onClose={close} onDone={removed} />
      )}
    </div>
  );
};
