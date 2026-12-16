import React, { useState, useRef, useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, X } from "lucide-react";
import {
  searchCanadianInstitutions,
  type CanadianInstitution,
} from "../../constants/canadianInstitutions";
import { raised } from "../common/ui";

interface InstitutionAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  /** Id for the input, so a visible label can point at it. */
  id?: string;
}

export const InstitutionAutocomplete: React.FC<InstitutionAutocompleteProps> = ({
  value,
  onChange,
  placeholder = "RBC, TD, Wealthsimple…",
  className = "",
  id,
}) => {
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [popoverStyle, setPopoverStyle] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const filtered = searchCanadianInstitutions(value);

  const updatePosition = () => {
    if (!inputRef.current) return;
    const rect = inputRef.current.getBoundingClientRect();
    const margin = 8;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;

    const openDownwards = spaceBelow >= 200 || spaceBelow >= spaceAbove;
    const maxHeight = Math.min(
      320,
      Math.max(160, (openDownwards ? spaceBelow : spaceAbove) - 16)
    );
    const top = openDownwards
      ? rect.bottom + 4
      : Math.max(margin, rect.top - maxHeight - 4);

    setPopoverStyle({
      top,
      left: rect.left,
      width: rect.width,
      maxHeight,
    });
  };

  useEffect(() => {
    if (isOpen) {
      updatePosition();
      const handleReposition = () => updatePosition();
      window.addEventListener("resize", handleReposition);
      window.addEventListener("scroll", handleReposition, true);
      return () => {
        window.removeEventListener("resize", handleReposition);
        window.removeEventListener("scroll", handleReposition, true);
      };
    }
  }, [isOpen]);

  // Keep the arrowed-to option in view.
  useEffect(() => {
    if (isOpen && highlightedIndex >= 0) {
      document.getElementById(`${listId}-opt-${highlightedIndex}`)?.scrollIntoView?.({ block: "nearest" });
    }
  }, [highlightedIndex, isOpen, listId]);

  const handleSelect = (inst: CanadianInstitution) => {
    onChange(inst.shortName);
    setIsOpen(false);
    setHighlightedIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isOpen) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        setIsOpen(true);
        e.preventDefault();
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev < filtered.length - 1 ? prev + 1 : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : filtered.length - 1));
    } else if (e.key === "Enter") {
      if (highlightedIndex >= 0 && highlightedIndex < filtered.length) {
        e.preventDefault();
        handleSelect(filtered[highlightedIndex]);
      }
    } else if (e.key === "Escape") {
      // Closes the list only; a second Escape reaches the dialog around it.
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      setHighlightedIndex(-1);
    } else if (e.key === "Tab") {
      setIsOpen(false);
    }
  };

  return (
    <div ref={wrapperRef} className={`relative ${className}`}>
      <div className="relative flex items-center">
        <input
          ref={inputRef}
          id={id}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          aria-controls={isOpen && filtered.length > 0 ? listId : undefined}
          aria-activedescendant={
            isOpen && highlightedIndex >= 0 && highlightedIndex < filtered.length
              ? optionId(highlightedIndex)
              : undefined
          }
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            onChange(e.target.value);
            if (!isOpen) setIsOpen(true);
            setHighlightedIndex(-1);
          }}
          onKeyDown={handleKeyDown}
          onBlur={(e) => {
            const next = e.relatedTarget as Node | null;
            if (!next || !wrapperRef.current?.contains(next)) {
              setIsOpen(false);
              setHighlightedIndex(-1);
            }
          }}
          className="w-full h-11 md:h-10 pl-3 pr-12 md:pr-10 rounded-t-lg rounded-b-none border-0 border-b-2 border-default bg-surface-subtle focus:outline-none focus:border-[var(--accent-primary)] text-main text-base md:text-sm transition-colors placeholder:text-sub"
        />

        <div className="absolute right-0 md:right-1 flex items-center">
          {value ? (
            <button
              type="button"
              aria-label="Clear institution"
              onClick={() => {
                onChange("");
                inputRef.current?.focus();
              }}
              className="size-11 md:size-8 flex items-center justify-center text-sub hover:text-main rounded-full transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Show institutions"
              aria-expanded={isOpen}
              tabIndex={-1}
              onClick={() => setIsOpen(!isOpen)}
              className="size-11 md:size-8 flex items-center justify-center text-sub hover:text-main rounded-full transition-colors cursor-pointer"
            >
              <ChevronDown className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Popover Portal */}
      {isOpen &&
        popoverStyle &&
        createPortal(
          <div>
            <div
              style={{
                position: "fixed",
                top: `${popoverStyle.top}px`,
                left: `${popoverStyle.left}px`,
                width: `${popoverStyle.width}px`,
                maxHeight: `${popoverStyle.maxHeight}px`,
              }}
              className={`z-[101] rounded-lg ${raised} overflow-y-auto p-1 flex flex-col gap-0.5 animate-in fade-in zoom-in-95 text-base md:text-sm`}
            >
              {filtered.length > 0 ? (
                <div
                  id={listId}
                  role="listbox"
                  aria-label="Institutions"
                  className="flex flex-col gap-0.5"
                >
                {filtered.map((inst, index) => {
                  const isSelected =
                    value.toLowerCase() === inst.shortName.toLowerCase() ||
                    value.toLowerCase() === inst.name.toLowerCase();
                  const isHighlighted = index === highlightedIndex;

                  return (
                    <div
                      key={inst.id}
                      id={optionId(index)}
                      role="option"
                      tabIndex={-1}
                      aria-selected={isHighlighted}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelect(inst);
                      }}
                      onMouseEnter={() => setHighlightedIndex(index)}
                      className={`w-full min-h-11 md:min-h-9 py-1.5 shrink-0 flex items-center justify-between gap-2 px-3 rounded-lg text-left transition-colors cursor-pointer ${
                        isSelected
                          ? "bg-accent-subtle"
                          : isHighlighted
                          ? "bg-surface-subtle"
                          : ""
                      }`}
                    >
                      <div className="min-w-0 break-words">
                        <span className="text-base md:text-sm text-main">
                          {inst.shortName}
                        </span>
                        <span className="text-sm text-sub ml-2">
                          {inst.name !== inst.shortName ? inst.name : ""}
                        </span>
                      </div>

                      {isSelected && (
                        <Check className="w-4 h-4 text-accent-subtle shrink-0" strokeWidth={1.5} aria-hidden="true" />
                      )}
                    </div>
                  );
                })}
                </div>
              ) : (
                <div role="status" className="p-3 text-center text-sm text-sub break-words">
                  Press Enter to use “<span className="text-main">{value}</span>”
                </div>
              )}
            </div>
          </div>,
          // Inside the open dialog, if any: the rest of the page is inert while it is up.
          inputRef.current?.closest("dialog") ?? document.body
        )}
    </div>
  );
};
