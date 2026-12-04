import React, { useEffect, useId, useRef, useState } from "react";
import type { Category, CategoryType } from "../../types";
import { api } from "../../services/api";
import {
  DEFAULT_CATEGORY_COLOR,
  DEFAULT_CATEGORY_ICON,
  categoryColor,
  categoryIcon,
  type CategoryColor,
  type CategoryIcon,
} from "../../constants/categoryStyle";
import { CategoryStylePicker } from "../common/CategoryStylePicker";
import {
  checkboxClass,
  fieldLabel,
  inputClass,
  modalOverlay,
  modalPanel,
  primaryButton,
  secondaryButton,
} from "../common/ui";

export interface CategoryDialogProps {
  open: boolean;
  /** The category to edit; omit to create one. */
  category?: Category | null;
  /** Type for a new category before the person changes it. */
  defaultType?: CategoryType;
  onClose: () => void;
  onSaved: (category: Category) => void;
}

const TYPES: ReadonlyArray<readonly [CategoryType, string]> = [
  ["EXPENSE", "Expense"],
  ["INCOME", "Income"],
  ["TRANSFER", "Transfer"],
];

/**
 * Create or edit a flat category: its name, then its colour and icon. New
 * categories start at Slate and the receipt; the type is set once, on create.
 */
export const CategoryDialog: React.FC<CategoryDialogProps> = ({
  open,
  category,
  defaultType = "EXPENSE",
  onClose,
  onSaved,
}) => {
  const isEdit = Boolean(category);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const titleId = `category-dialog-title-${uid}`;
  const nameId = `category-dialog-name-${uid}`;
  const typeId = `category-dialog-type-${uid}`;
  const rolloverId = `category-dialog-rollover-${uid}`;
  const nameRef = useRef<HTMLInputElement>(null);

  const [name, setName] = useState("");
  const [type, setType] = useState<CategoryType>(defaultType);
  const [isRollover, setIsRollover] = useState(false);
  const [color, setColor] = useState<CategoryColor>(DEFAULT_CATEGORY_COLOR);
  const [icon, setIcon] = useState<CategoryIcon>(DEFAULT_CATEGORY_ICON);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Start fresh each time the dialog opens.
  useEffect(() => {
    if (!open) return;
    setName(category?.name ?? "");
    setType(category?.type ?? defaultType);
    setIsRollover(category?.is_rollover ?? false);
    setColor(category ? categoryColor(category.color) : DEFAULT_CATEGORY_COLOR);
    setIcon(category ? categoryIcon(category.icon) : DEFAULT_CATEGORY_ICON);
    setSaving(false);
    setError(null);
    nameRef.current?.focus();
  }, [open, category, defaultType]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Give the category a name.");
      nameRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = category
        ? await api.updateCategory(category.id, { name: trimmed, color, icon, is_rollover: isRollover })
        : await api.createCategory({ name: trimmed, color, icon, type, is_rollover: isRollover });
      onSaved(saved);
    } catch (err: any) {
      setError(err?.message || "Couldn’t save the category. Please try again.");
      setSaving(false);
    }
  };

  return (
    <div className={modalOverlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onSubmit={handleSubmit}
        noValidate
        className={`${modalPanel} md:max-w-lg space-y-5`}
      >
        <h2 id={titleId} className="font-display text-xl md:text-2xl font-semibold text-main">
          {isEdit ? "Edit category" : "Add category"}
        </h2>

        {error && (
          <div role="alert" className="p-3 rounded-lg bg-negative-subtle text-sm text-negative break-words">
            {error}
          </div>
        )}

        <div>
          <label htmlFor={nameId} className={fieldLabel}>
            Name
          </label>
          <input
            ref={nameRef}
            id={nameId}
            type="text"
            maxLength={100}
            placeholder="Pet care"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </div>

        {!isEdit && (
          <div>
            <label htmlFor={typeId} className={fieldLabel}>
              Type
            </label>
            <select
              id={typeId}
              value={type}
              onChange={(e) => setType(e.target.value as CategoryType)}
              className={inputClass}
            >
              {TYPES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="flex items-start gap-3">
          <input
            id={rolloverId}
            type="checkbox"
            checked={isRollover}
            onChange={(e) => setIsRollover(e.target.checked)}
            className={`${checkboxClass} mt-0.5`}
          />
          <label htmlFor={rolloverId} className="text-base md:text-sm cursor-pointer">
            <span className="text-main block">Roll over unspent budget</span>
            <span className="text-sub block text-sm mt-1">
              Surplus adds to next month’s envelope; overspending reduces it
            </span>
          </label>
        </div>

        <CategoryStylePicker
          name={name}
          color={color}
          icon={icon}
          onChange={(style) => {
            setColor(style.color);
            setIcon(style.icon);
          }}
        />

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button type="submit" disabled={saving} className={primaryButton}>
            {isEdit ? "Save changes" : "Add category"}
          </button>
        </div>
      </form>
    </div>
  );
};
