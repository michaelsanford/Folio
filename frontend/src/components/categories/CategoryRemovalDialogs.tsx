import React, { useEffect, useState } from "react";
import type { Category, CategoryMergePreview, CategoryUsage } from "../../types";
import { api, errorMessage } from "../../services/api";
import { Dialog } from "../common/Dialog";
import { Picker } from "../common/Picker";
import { primaryButton, secondaryButton } from "../common/ui";

const BUILT_IN_NOTE = "This is a built-in category: Folio may add it again, empty, after a restart or update.";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The changes, the warnings, and why it can't be done when a closed year is in the way. */
const Consequences: React.FC<{ usage: CategoryUsage; lines: string[]; refused: string }> = ({
  usage,
  lines,
  refused,
}) => (
  <div className="space-y-3 text-base text-sub break-words">
    {lines.length > 0 ? (
      <ul className="list-disc pl-5 space-y-1 text-main">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    ) : (
      <p className="text-main">Nothing you can see uses it.</p>
    )}
    <p>{usage.note}</p>
    {usage.built_in && <p>{BUILT_IN_NOTE}</p>}
    {usage.blocked_by_closed_year !== null && (
      <p role="alert" className="text-negative">
        Transactions through {usage.blocked_by_closed_year} are closed and some use this category, so it can't be{" "}
        {refused}. An owner can reopen the year.
      </p>
    )}
    <p>This can't be undone.</p>
  </div>
);

const deleteLines = (u: CategoryUsage): string[] =>
  [
    u.transactions && `${count(u.transactions, "transaction")} will become uncategorized`,
    u.categorization_rules && `${count(u.categorization_rules, "rule")} will be deleted`,
    u.budget_lines && `${count(u.budget_lines, "budget line")} will be deleted`,
    u.bills && `${count(u.bills, "bill")} will have no category`,
    u.goals && `${count(u.goals, "goal")} that leave${u.goals === 1 ? "s" : ""} it out will be updated`,
  ].filter(Boolean) as string[];

const mergeLines = (p: CategoryMergePreview, isExpense: boolean): string[] => {
  const into = p.target.name;
  const differs =
    isExpense &&
    (p.source.is_budgeted !== p.target.is_budgeted || p.source.is_rollover !== p.target.is_rollover);
  return [
    p.transactions && `${count(p.transactions, "transaction")} will move to ${into}`,
    p.categorization_rules && `${count(p.categorization_rules, "rule")} will move to ${into}`,
    p.budget_lines && `${count(p.budget_lines, "budget line")} will move to ${into}`,
    p.budget_lines_combined &&
      `In ${count(p.budget_lines_combined, "month")} both have a budget: the amounts will be added together`,
    p.bills && `${count(p.bills, "bill")} will move to ${into}`,
    p.goals && `${count(p.goals, "goal")} that leave${p.goals === 1 ? "s" : ""} it out will leave out ${into} instead`,
    differs && `${into} keeps its own budget and rollover settings`,
  ].filter(Boolean) as string[];
};

const Failure: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <p role="alert" className="mt-4 text-base text-negative break-words">
      {message}
    </p>
  ) : null;

export const DeleteCategoryDialog: React.FC<{
  category: Category;
  onClose: () => void;
  onDone: () => void;
}> = ({ category, onClose, onDone }) => {
  const [usage, setUsage] = useState<CategoryUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    api
      .getCategoryUsage(category.id)
      .then(setUsage)
      .catch((err) => setError(`Couldn't check what uses this category. ${errorMessage(err)}`));
  }, [category.id]);

  const confirm = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    setError(null);
    try {
      await api.deleteCategory(category.id);
      onDone();
    } catch (err) {
      setError(`Couldn't delete the category. ${errorMessage(err)}`);
      setIsDeleting(false);
    }
  };

  return (
    <Dialog
      title={`Delete ${category.name}?`}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Keep it
          </button>
          <button
            type="button"
            onClick={confirm}
            disabled={!usage || usage.blocked_by_closed_year !== null || isDeleting}
            className={`${primaryButton} h-auto md:h-auto min-h-11 py-1 break-words disabled:cursor-not-allowed`}
          >
            {isDeleting ? "Deleting…" : `Delete ${category.name}`}
          </button>
        </>
      }
    >
      {usage ? (
        <Consequences usage={usage} lines={deleteLines(usage)} refused="deleted" />
      ) : (
        !error && (
          <p role="status" className="text-base text-sub">
            Checking what uses it…
          </p>
        )
      )}
      <Failure message={error} />
    </Dialog>
  );
};

export const MergeCategoryDialog: React.FC<{
  category: Category;
  categories: Category[];
  onClose: () => void;
  onDone: () => void;
}> = ({ category, categories, onClose, onDone }) => {
  const targets = categories.filter((c) => c.type === category.type && c.id !== category.id);
  const [targetId, setTargetId] = useState("");
  const [preview, setPreview] = useState<CategoryMergePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isMerging, setIsMerging] = useState(false);
  const target = targets.find((c) => c.id === targetId);

  useEffect(() => {
    if (!targetId) return;
    // A later choice wins, whatever order the replies arrive in.
    let stale = false;
    setPreview(null);
    setError(null);
    api
      .previewCategoryMerge(category.id, targetId)
      .then((p) => !stale && setPreview(p))
      .catch((err) => !stale && setError(`Couldn't preview the merge. ${errorMessage(err)}`));
    return () => {
      stale = true;
    };
  }, [category.id, targetId]);

  const ready = preview && preview.target.id === targetId ? preview : null;

  const confirm = async () => {
    if (isMerging) return;
    setIsMerging(true);
    setError(null);
    try {
      await api.mergeCategory(category.id, targetId);
      onDone();
    } catch (err) {
      setError(`Couldn't merge the categories. ${errorMessage(err)}`);
      setIsMerging(false);
    }
  };

  return (
    <Dialog
      title={`Merge ${category.name}`}
      description="Everything filed under it moves to the category you choose, then it is removed."
      size="md"
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          {targets.length > 0 && (
            <button
              type="button"
              onClick={confirm}
              disabled={!ready || ready.blocked_by_closed_year !== null || isMerging}
              className={`${primaryButton} h-auto md:h-auto min-h-11 py-1 break-words disabled:cursor-not-allowed`}
            >
              {isMerging ? "Merging…" : target ? `Merge ${category.name} into ${target.name}` : "Merge"}
            </button>
          )}
        </>
      }
    >
      {targets.length === 0 ? (
        <p className="text-base text-sub">There is no other category of this type to merge it into.</p>
      ) : (
        // Room for the list to open inside the dialog.
        <div className="space-y-4 min-h-80">
          <Picker
            variant="field"
            label="Merge into"
            placeholder="Choose a category"
            value={targetId}
            onChange={setTargetId}
            options={targets.map((c) => ({ value: c.id, category: c }))}
          />
          {ready ? (
            <Consequences usage={ready} lines={mergeLines(ready, category.type === "EXPENSE")} refused="merged" />
          ) : (
            targetId &&
            !error && (
              <p role="status" className="text-base text-sub">
                Checking what will change…
              </p>
            )
          )}
        </div>
      )}
      <Failure message={error} />
    </Dialog>
  );
};
