import React from "react";
import { CircleHelp } from "lucide-react";
import {
  CATEGORY_ICON_COMPONENTS,
  categoryColorClass,
  categoryIcon,
  type CategoryColor,
  type CategoryIcon,
} from "../../constants/categoryStyle";

/** What a chip needs to show a category. */
export interface CategoryStyleLike {
  name: string;
  color?: CategoryColor | string | null;
  icon?: CategoryIcon | string | null;
}

export interface CategoryChipProps {
  /** Omit or null: the Uncategorized state. */
  category?: CategoryStyleLike | null;
  emptyLabel?: string;
  className?: string;
}

/** The icon alone, in the category colour (pickers, compact rows). */
export const CategoryIconMark: React.FC<{ category: CategoryStyleLike; size?: number; className?: string }> = ({
  category,
  size = 14,
  className,
}) => {
  const Icon = CATEGORY_ICON_COMPONENTS[categoryIcon(category.icon)];
  return (
    <Icon
      size={size}
      strokeWidth={1.75}
      aria-hidden="true"
      className={`shrink-0 ${categoryColorClass(category.color)} ${className ?? ""}`}
    />
  );
};

/**
 * How a category looks everywhere: a quiet chip with its icon in the category
 * colour and its name in text-primary. Display only; change a category with a
 * Picker. Uncategorized is a fixed state, not a colour anyone picks: a dashed
 * warning outline, warning label and a question-mark icon, so it reads as work
 * to do.
 */
export const CategoryChip: React.FC<CategoryChipProps> = ({ category, emptyLabel = "Uncategorized", className }) => {
  if (!category) {
    return (
      <span
        className={`category-chip inline-flex max-w-full items-center gap-1.5 rounded-md border border-dashed border-warning px-2 py-0.5 text-sm text-warning break-words ${className ?? ""}`}
        data-uncategorized=""
      >
        <CircleHelp size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
        <span className="min-w-0">{emptyLabel}</span>
      </span>
    );
  }
  return (
    <span
      className={`category-chip inline-flex max-w-full items-center gap-1.5 rounded-md bg-surface-subtle px-2 py-0.5 text-sm text-main break-words ${className ?? ""}`}
    >
      <CategoryIconMark category={category} />
      <span className="min-w-0">{category.name}</span>
    </span>
  );
};
