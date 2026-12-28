import React, { useRef } from "react";
import { Check } from "lucide-react";
import {
  CATEGORY_COLORS,
  CATEGORY_COLOR_LABELS,
  CATEGORY_ICONS,
  CATEGORY_ICON_COMPONENTS,
  DEFAULT_CATEGORY_COLOR,
  DEFAULT_CATEGORY_ICON,
  categoryColorClass,
  categoryIconLabel,
  type CategoryColor,
  type CategoryIcon,
} from "../../constants/categoryStyle";
import { CategoryChip } from "./CategoryChip";

export interface CategoryStyle {
  color: CategoryColor;
  icon: CategoryIcon;
}

export interface CategoryStylePickerProps {
  /** For the live preview chip. */
  name?: string;
  color?: CategoryColor;
  icon?: CategoryIcon;
  onChange: (style: CategoryStyle) => void;
  className?: string;
}

/**
 * Keyboard for a radio group: arrows move and select, Home and End jump.
 * Returns the new index, or null when the key isn't one of ours.
 */
export function radioGroupIndex(key: string, index: number, count: number): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

interface RadioGridProps<T extends string> {
  label: string;
  values: readonly T[];
  value: T;
  onSelect: (value: T) => void;
  optionLabel: (value: T) => string;
  renderOption: (value: T, selected: boolean) => React.ReactNode;
  optionClass: (selected: boolean) => string;
}

function RadioGrid<T extends string>({
  label,
  values,
  value,
  onSelect,
  optionLabel,
  renderOption,
  optionClass,
}: RadioGridProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const current = Math.max(0, values.indexOf(value));
  const onKeyDown = (e: React.KeyboardEvent) => {
    const next = radioGroupIndex(e.key, current, values.length);
    if (next === null) return;
    e.preventDefault();
    onSelect(values[next]);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {values.map((v, i) => {
        const selected = v === value;
        const name = optionLabel(v);
        return (
          <button
            key={v}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={name}
            title={name}
            tabIndex={i === current ? 0 : -1}
            onClick={() => onSelect(v)}
            onKeyDown={onKeyDown}
            className={optionClass(selected)}
          >
            {renderOption(v, selected)}
          </button>
        );
      })}
    </div>
  );
}

/** The twelve colours as a radio group; also used for tags. */
export const ColorSwatches: React.FC<{ value: CategoryColor; onSelect: (color: CategoryColor) => void }> = ({
  value,
  onSelect,
}) => (
  <div className="flex flex-col gap-2">
    <span className="text-sm text-sub">
      Colour
    </span>
    <RadioGrid
      label="Colour"
      values={CATEGORY_COLORS}
      value={value}
      onSelect={onSelect}
      optionLabel={(c) => CATEGORY_COLOR_LABELS[c]}
      optionClass={(selected) =>
        `size-11 md:size-9 inline-flex items-center justify-center rounded-full cursor-pointer ${
          selected ? "ring-2 ring-[var(--accent-primary)] ring-offset-2 ring-offset-[var(--bg-surface)]" : ""
        }`
      }
      renderOption={(c, selected) => (
        <span
          aria-hidden="true"
          className="size-7 md:size-6 rounded-full inline-flex items-center justify-center"
          style={{ backgroundColor: `var(--cat-${c})` }}
        >
          {selected ? <Check size={16} strokeWidth={2.5} className="text-[var(--bg-surface)]" /> : null}
        </span>
      )}
    />
  </div>
);

/**
 * Choosing a category's colour and icon, in its create and edit dialog. Twelve
 * swatches and the 46 category icons, each a radio group. The chosen swatch
 * gets a check and a ring; the chosen icon the selected style, so neither
 * relies on colour alone. New categories start at Slate and the receipt.
 */
export const CategoryStylePicker: React.FC<CategoryStylePickerProps> = ({
  name,
  color = DEFAULT_CATEGORY_COLOR,
  icon = DEFAULT_CATEGORY_ICON,
  onChange,
  className,
}) => (
  <div className={`flex flex-col gap-4 ${className ?? ""}`}>
    <ColorSwatches value={color} onSelect={(c) => onChange({ color: c, icon })} />
    <div className="flex flex-col gap-2">
      <span className="text-sm text-sub">Icon</span>
      <RadioGrid
        label="Icon"
        values={CATEGORY_ICONS}
        value={icon}
        onSelect={(i) => onChange({ color, icon: i })}
        optionLabel={categoryIconLabel}
        optionClass={(selected) =>
          `size-11 md:size-9 inline-flex items-center justify-center rounded-md cursor-pointer transition-colors ${
            selected ? "bg-accent-subtle ring-2 ring-[var(--accent-primary)]" : "bg-surface-hover"
          }`
        }
        renderOption={(i) => {
          const Icon = CATEGORY_ICON_COMPONENTS[i];
          return <Icon size={20} strokeWidth={1.5} aria-hidden="true" className={categoryColorClass(color)} />;
        }}
      />
    </div>
    <div className="flex items-center gap-2 text-sm text-sub">
      <span>Preview</span>
      <CategoryChip category={{ name: name?.trim() || "New category", color, icon }} />
    </div>
  </div>
);
