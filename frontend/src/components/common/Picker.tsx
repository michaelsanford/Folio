import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { CategoryChip, type CategoryStyleLike } from "./CategoryChip";
import { MemberName, type MemberLike } from "./MemberName";

/** One option: plain text, a category chip (category; null = Uncategorized) or a member with avatar. */
export interface PickerOption {
  value: string;
  label?: string;
  category?: CategoryStyleLike | null;
  member?: MemberLike;
}

export interface PickerProps {
  options: PickerOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  /** field: labelled and underlined like a select. inline: plain until hovered or focused (table cells). */
  variant?: "field" | "inline";
  label?: React.ReactNode;
  /** Required for inline, where there is no visible label. */
  ariaLabel?: string;
  placeholder?: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/** The words an option is read and typed-ahead by. */
export function optionText(option: PickerOption): string {
  if (option.label) return option.label;
  if (option.category) return option.category.name;
  if (option.category === null) return "Uncategorized";
  if (option.member) return option.member.name;
  return option.value;
}

const OptionView: React.FC<{ option: PickerOption }> = ({ option }) => {
  if ("category" in option) return <CategoryChip category={option.category} emptyLabel={option.label ?? "Uncategorized"} />;
  if (option.member) return <MemberName member={option.member} />;
  return <span className="break-words">{optionText(option)}</span>;
};

const TYPEAHEAD_RESET_MS = 600;

/**
 * A select whose options can be category chips or people with avatars, which
 * a native select can't show. A listbox, keyboard first: Down or Up opens it,
 * arrows move, Home and End jump, typing jumps to a name, Enter or Space
 * chooses, Escape closes and returns focus. The chosen option has a check.
 */
export const Picker: React.FC<PickerProps> = ({
  options,
  value: controlled,
  defaultValue,
  onChange,
  variant = "field",
  label,
  ariaLabel,
  placeholder = "Choose…",
  hint,
  error,
  disabled,
  id,
  className,
}) => {
  if (import.meta.env.DEV && variant === "inline" && !ariaLabel) {
    console.warn("Picker: an inline picker needs an ariaLabel.");
  }
  const autoId = useId();
  const baseId = id ?? `picker-${autoId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const labelId = `${baseId}-label`;
  const listId = `${baseId}-list`;
  const hintId = `${baseId}-hint`;

  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const value = controlled !== undefined ? controlled : uncontrolled;
  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<{ up: boolean; right: boolean }>({ up: false, right: false });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef({ text: "", at: 0 });

  const texts = useMemo(() => options.map((o) => optionText(o).toLocaleLowerCase()), [options]);

  const openList = useCallback(
    (at?: number) => {
      if (disabled || options.length === 0) return;
      setActive(at ?? (selectedIndex >= 0 ? selectedIndex : 0));
      setOpen(true);
    },
    [disabled, options.length, selectedIndex],
  );

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  const choose = (index: number) => {
    const option = options[index];
    if (!option) return;
    if (controlled === undefined) setUncontrolled(option.value);
    if (option.value !== value) onChange?.(option.value);
    close(true);
  };

  // Place the list inside the viewport: flip up when there's no room below,
  // align right when it would run off the right edge. Never scrolls sideways.
  useLayoutEffect(() => {
    if (!open || !buttonRef.current) return;
    const rect = buttonRef.current.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom;
    setPlacement({ up: below < 240 && rect.top > below, right: rect.left + 288 > window.innerWidth });
    listRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [open, active]);

  const jumpTo = (key: string) => {
    const now = Date.now();
    const buffer = now - typeahead.current.at > TYPEAHEAD_RESET_MS ? key : typeahead.current.text + key;
    typeahead.current = { text: buffer, at: now };
    const needle = buffer.toLocaleLowerCase();
    // A repeated single letter cycles through the names that start with it.
    const cycling = needle.length > 1 && [...needle].every((c) => c === needle[0]);
    const search = cycling ? needle[0] : needle;
    const start = cycling || needle.length === 1 ? active + 1 : active;
    for (let i = 0; i < texts.length; i++) {
      const idx = (start + i) % texts.length;
      if (texts[idx].startsWith(search)) return idx;
    }
    return null;
  };

  const onButtonKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openList();
    }
  };

  const onListKeyDown = (e: React.KeyboardEvent) => {
    const last = options.length - 1;
    // Any key but a letter starts the next type-ahead afresh.
    if (e.key.length !== 1) typeahead.current = { text: "", at: 0 };
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActive((i) => Math.min(last, i + 1));
        return;
      case "ArrowUp":
        e.preventDefault();
        setActive((i) => Math.max(0, i - 1));
        return;
      case "Home":
        e.preventDefault();
        setActive(0);
        return;
      case "End":
        e.preventDefault();
        setActive(last);
        return;
      case "Enter":
      case " ":
        e.preventDefault();
        choose(active);
        return;
      case "Escape":
        e.preventDefault();
        close(true);
        return;
      case "Tab":
        close(false);
        return;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const found = jumpTo(e.key);
          if (found !== null) setActive(found);
        }
    }
  };

  const describedBy = [hint || error ? hintId : null].filter(Boolean).join(" ") || undefined;
  const isInline = variant === "inline";
  const buttonClass = isInline
    ? `group/picker inline-flex max-w-full min-h-11 md:min-h-9 items-center gap-1 rounded-sm border-b border-transparent text-left cursor-pointer hover:border-control focus-visible:border-control group-hover:border-control disabled:cursor-not-allowed disabled:opacity-50 ${
        open ? "border-control" : ""
      }`
    : `flex w-full min-h-11 md:min-h-10 items-center justify-between gap-2 border-0 border-b-2 text-left text-base md:text-sm text-main cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
        error ? "border-danger" : open ? "border-accent-main" : "border-control focus-visible:border-accent-main"
      }`;

  return (
    <div ref={rootRef} className={`relative min-w-0 ${isInline ? "inline-flex max-w-full" : "flex flex-col"} ${className ?? ""}`}>
      {!isInline && label ? (
        <span id={labelId} className="block text-sm text-sub mb-1.5">
          {label}
        </span>
      ) : null}
      <button
        ref={buttonRef}
        id={baseId}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={isInline ? ariaLabel : undefined}
        aria-labelledby={!isInline && label ? `${labelId} ${baseId}` : undefined}
        aria-describedby={describedBy}
        className={buttonClass}
        onClick={() => (open ? close(false) : openList())}
        onKeyDown={onButtonKeyDown}
      >
        <span className="min-w-0 py-1">
          {selected ? <OptionView option={selected} /> : <span className="text-sub">{placeholder}</span>}
        </span>
        <ChevronDown
          size={16}
          strokeWidth={2}
          aria-hidden="true"
          className={`shrink-0 text-sub ${
            isInline ? "opacity-0 group-hover/picker:opacity-100 group-focus-visible/picker:opacity-100 group-hover:opacity-100" : ""
          } ${open ? "opacity-100" : ""}`}
        />
      </button>
      {hint || error ? (
        <span id={hintId} className={`mt-1 text-sm ${error ? "text-danger" : "text-sub"}`}>
          {error ?? hint}
        </span>
      ) : null}
      {open ? (
        <div
          ref={listRef}
          id={listId}
          role="listbox"
          tabIndex={-1}
          aria-labelledby={!isInline && label ? labelId : undefined}
          aria-label={isInline ? ariaLabel : undefined}
          aria-activedescendant={`${baseId}-opt-${active}`}
          onKeyDown={onListKeyDown}
          className={`absolute z-40 min-w-full w-max max-w-[min(18rem,calc(100vw-2rem))] max-h-72 overflow-y-auto rounded-lg bg-surface elevation-2 py-1 focus:outline-none motion-safe:animate-in motion-safe:fade-in ${
            placement.up ? "bottom-full mb-1" : "top-full mt-1"
          } ${placement.right ? "right-0" : "left-0"}`}
        >
          {options.map((option, i) => {
            const isSelected = i === selectedIndex;
            return (
              <div
                key={option.value}
                id={`${baseId}-opt-${i}`}
                data-index={i}
                role="option"
                tabIndex={-1}
                aria-selected={isSelected}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(i)}
                onKeyDown={(e) => {
                  // Focus stays on the list (aria-activedescendant); this covers an option that is focused directly.
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    choose(i);
                  }
                }}
                onMouseEnter={() => setActive(i)}
                className={`flex min-h-11 md:min-h-9 cursor-pointer items-center gap-2 px-3 py-1 text-base md:text-sm text-main ${
                  i === active ? "bg-[var(--bg-surface-hover)]" : ""
                }`}
              >
                <span className="min-w-0 flex-1">
                  <OptionView option={option} />
                </span>
                <Check
                  size={16}
                  strokeWidth={2}
                  aria-hidden="true"
                  className={`shrink-0 text-accent-subtle ${isSelected ? "" : "invisible"}`}
                />
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
};
