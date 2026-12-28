import React, { useEffect, useId, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { api, ApiError, errorMessage } from "../../services/api";
import type { TagRef } from "../../types";
import { fieldLabel, inputClass } from "../common/ui";
import { TagMark, tagChipClass } from "./TagChip";
import type { TagList } from "./useTags";

export const MAX_TAGS = 20;
export const MAX_TAG_NAME = 50;

/** How the server compares names: case and extra spaces don't make a new tag. */
const nameKey = (name: string) => name.trim().replace(/\s+/g, " ").toLocaleLowerCase();

interface Props {
  label: string;
  list: TagList;
  value: string[];
  onChange: (change: (ids: string[]) => string[]) => void;
  /** Names for chosen ids the list may not hold yet. */
  known?: TagRef[];
  /** Offer to make a tag that doesn't exist. */
  canCreate?: boolean;
  /** Ids not to offer. */
  exclude?: string[];
  /** True while a new tag is being made, so a save can wait for it. */
  onBusyChange?: (busy: boolean) => void;
  className?: string;
}

/** Type to find or make a tag; the chosen ones are chips. A combobox: the list opens under the field. */
export const TagField: React.FC<Props> = ({
  label,
  list,
  value,
  onChange,
  known = [],
  canCreate = false,
  exclude = [],
  onBusyChange,
  className,
}) => {
  const id = useId();
  const listId = `${id}-list`;
  const hintId = `${id}-hint`;
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");

  const all = list.tags ?? [];
  const chosen = value.map(
    (tagId) => all.find((t) => t.id === tagId) ?? known.find((t) => t.id === tagId) ?? { id: tagId, name: "Tag", color: null },
  );
  const full = value.length >= MAX_TAGS;
  const needle = nameKey(text);
  const matches = all.filter((t) => !value.includes(t.id) && !exclude.includes(t.id) && nameKey(t.name).includes(needle));
  const offerNew = canCreate && needle !== "" && list.tags !== null && !all.some((t) => nameKey(t.name) === needle);
  const options: Array<TagRef | null> = offerNew ? [...matches, null] : matches;
  const shown = open && !full && !busy;
  const current = Math.min(active, options.length - 1);

  // A typed name isn't a tag yet: stop the form's save rather than drop it.
  const unfinished = text.trim() !== "";
  useEffect(() => {
    inputRef.current?.setCustomValidity(
      unfinished ? `Choose this tag from the list${canCreate ? " or create it" : ""}, or clear the field.` : "",
    );
  }, [unfinished, canCreate]);

  const add = (tag: TagRef) => {
    onChange((ids) => (ids.includes(tag.id) ? ids : [...ids, tag.id]));
    setSaid(`Added ${tag.name}`);
    setText("");
    setActive(0);
    setOpen(false);
  };

  const create = async () => {
    const name = text.trim().replace(/\s+/g, " ");
    setBusy(true);
    onBusyChange?.(true);
    setError(null);
    try {
      const tag = await api.createTag({ name });
      list.add(tag);
      add(tag);
    } catch (err) {
      const existing = err instanceof ApiError && err.code === "tag_exists" ? err.detail?.tag_id : undefined;
      if (typeof existing === "string") {
        // Someone else made it first: use theirs.
        // Shown under the typed name until the reload brings theirs.
        const theirs = { id: existing, name, color: null, transaction_count: 0 };
        list.add(theirs);
        add(theirs);
        void list.reload();
      } else {
        setError(`Couldn't add the tag. ${errorMessage(err)}`);
      }
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  };

  const choose = (option: TagRef | null | undefined) => {
    if (option) add(option);
    else if (option === null) void create();
  };

  const remove = (tag: TagRef) => {
    onChange((ids) => ids.filter((i) => i !== tag.id));
    setSaid(`Removed ${tag.name}`);
    inputRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!shown) {
        setOpen(true);
        setActive(0);
      } else if (options.length) {
        setActive((current + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
      }
    } else if (e.key === "Enter" && (shown || text.trim())) {
      // Never submit the form from here while something is being typed.
      e.preventDefault();
      if (shown) choose(options[current]);
    } else if (e.key === "Escape" && shown) {
      // Closes the list only, not the dialog around it.
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };

  return (
    <div className={`min-w-0 ${className ?? ""}`}>
      <label htmlFor={id} className={fieldLabel}>
        {label}
      </label>
      {chosen.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2" aria-label={`${label}, chosen`}>
          {chosen.map((tag) => (
            <li key={tag.id} className={`${tagChipClass} py-0 pr-0`}>
              <TagMark color={tag.color} />
              <span className="min-w-0 break-words">{tag.name}</span>
              <button
                type="button"
                onClick={() => remove(tag)}
                aria-label={`Remove tag ${tag.name}`}
                className="size-11 md:size-7 shrink-0 inline-flex items-center justify-center rounded-full text-sub hover:text-main cursor-pointer"
              >
                <X size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={shown && options.length > 0}
        aria-controls={shown && options.length > 0 ? listId : undefined}
        aria-activedescendant={shown && options.length > 0 ? `${id}-opt-${current}` : undefined}
        aria-describedby={full || error || list.error ? hintId : undefined}
        autoComplete="off"
        maxLength={MAX_TAG_NAME}
        placeholder={canCreate ? "Find or add a tag" : "Find a tag"}
        value={text}
        readOnly={full || busy}
        onChange={(e) => {
          setText(e.target.value);
          setActive(0);
          setOpen(true);
          setError(null);
        }}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
        className={inputClass}
      />
      {shown && options.length > 0 && (
        <div id={listId} role="listbox" aria-label={label} className="mt-1 max-h-60 overflow-y-auto rounded-lg bg-surface elevation-2 py-1">
          {options.map((option, i) => (
            <div
              key={option?.id ?? "new"}
              id={`${id}-opt-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === current}
              // Keeps focus in the field, so the list doesn't close before the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(option)}
              onKeyDown={(e) => {
                // Focus stays in the field; this covers an option focused directly.
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  choose(option);
                }
              }}
              className={`flex min-h-11 md:min-h-9 cursor-pointer items-center gap-2 px-3 py-1 text-base md:text-sm text-main ${
                i === current ? "bg-[var(--bg-surface-hover)]" : ""
              }`}
            >
              {option ? (
                <TagMark color={option.color} />
              ) : (
                <Plus size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
              )}
              <span className="min-w-0 break-words">{option ? option.name : `Create "${text.trim()}"`}</span>
            </div>
          ))}
        </div>
      )}
      {shown && text.trim() && options.length === 0 && (
        <p role="status" className="mt-1 text-sm text-sub">
          No other tag matches.
        </p>
      )}
      {full && (
        <p id={hintId} className="mt-1 text-sm text-sub">
          {MAX_TAGS} tags is the most.
        </p>
      )}
      {(error || list.error) && (
        <p id={hintId} role="alert" className="mt-1 text-sm text-negative break-words">
          {error || list.error}
        </p>
      )}
      <span aria-live="polite" className="sr-only">
        {busy ? "Adding the tag…" : said}
      </span>
    </div>
  );
};
