import React, { useState, useRef, useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { Search, Info, Check, ChevronDown } from "lucide-react";
import type { AccountType } from "../../types";
import {
  CANADIAN_ACCOUNT_TYPES,
  ACCOUNT_CATEGORY_LABELS,
  type AccountCategoryGroup,
  getAccountTypeMeta,
} from "../../constants/canadianAccountTypes";
import { AccountIcon } from "../common/AccountIcon";
import { CanadianRulesModal } from "./CanadianRulesModal";
import { chipTab, iconButton, loneText, raised } from "../common/ui";

interface AccountTypePickerProps {
  value: AccountType;
  onChange: (type: AccountType) => void;
  className?: string;
  /** Id of the visible label for this control. */
  labelledBy?: string;
}

export const AccountTypePicker: React.FC<AccountTypePickerProps> = ({
  value,
  onChange,
  className = "",
  labelledBy,
}) => {
  const triggerId = useId();
  const listId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<AccountCategoryGroup | "ALL">("ALL");
  const [infoType, setInfoType] = useState<AccountType | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const [popoverStyle, setPopoverStyle] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  } | null>(null);

  const currentMeta = getAccountTypeMeta(value);

  const updatePosition = () => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const margin = 12;
    const spaceBelow = window.innerHeight - rect.bottom - margin;
    const spaceAbove = rect.top - margin;

    const openDownwards = spaceBelow >= 260 || spaceBelow >= spaceAbove;
    const maxHeight = Math.min(
      520,
      Math.max(240, (openDownwards ? spaceBelow : spaceAbove) - 16)
    );
    const top = openDownwards ? rect.bottom + 6 : Math.max(margin, rect.top - maxHeight - 6);

    setPopoverStyle({
      top,
      left: Math.max(margin, Math.min(rect.left, window.innerWidth - rect.width - margin)),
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

  // Outside click closes it; Escape closes it (and only it, not the dialog around it).
  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (popoverRef.current?.contains(t) || triggerRef.current?.contains(t)) return;
      // A rules dialog opened from the list lives elsewhere in the page.
      if ((t as HTMLElement).closest?.("dialog[open]") !== triggerRef.current?.closest("dialog")) return;
      setIsOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [isOpen]);

  const close = (refocus: boolean) => {
    setIsOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  const onPopoverKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  };

  const categories: Array<{ id: AccountCategoryGroup | "ALL"; label: string }> = [
    { id: "ALL", label: "All types" },
    { id: "REGISTERED", label: "Registered (CRA)" },
    { id: "CASH", label: "Cash and banking" },
    { id: "INVESTMENT", label: "Investments" },
    { id: "DEBT", label: "Loans and debt" },
    { id: "ASSET", label: "Physical assets" },
  ];

  const allTypes = Object.values(CANADIAN_ACCOUNT_TYPES);

  const filteredTypes = allTypes.filter((item) => {
    const matchesCategory = selectedCategory === "ALL" || item.category === selectedCategory;
    const q = search.toLowerCase().trim();
    const matchesSearch =
      !q ||
      item.name.toLowerCase().includes(q) ||
      item.shortName.toLowerCase().includes(q) ||
      item.badge.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q);
    return matchesCategory && matchesSearch;
  });

  return (
    <div className={`relative ${className}`}>
      {/* Selector Trigger Button */}
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        onKeyDown={(e) => {
          if (isOpen && e.key === "Escape") onPopoverKeyDown(e);
        }}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls={isOpen ? listId : undefined}
        aria-labelledby={labelledBy ? `${labelledBy} ${triggerId}` : undefined}
        className="w-full flex items-center justify-between gap-3 px-3 py-3 rounded-t-lg rounded-b-none border-0 border-b-2 border-default bg-surface-subtle text-left transition-colors group cursor-pointer focus:outline-none focus:border-[var(--accent-primary)]"
      >
        <div className="flex items-center gap-3 min-w-0">
          <AccountIcon type={currentMeta.type} size="md" />
          <div className="min-w-0 flex-1">
            <div className="text-base font-medium text-main flex flex-wrap items-center gap-x-2 gap-y-1 break-words">
              <span>{currentMeta.name}</span>
              <span className="rounded-md px-1.5 py-0.5 text-xs font-mono font-normal bg-surface text-sub shrink-0">
                {currentMeta.badge}
              </span>
            </div>
            <div className="text-sm text-sub mt-0.5 break-words">
              {ACCOUNT_CATEGORY_LABELS[currentMeta.category]} · {currentMeta.description}
            </div>
          </div>
        </div>

        <ChevronDown
          className={`w-5 h-5 text-sub group-hover:text-main transition-transform shrink-0 ${
            isOpen ? "rotate-180" : ""
          }`}
          strokeWidth={1.5}
        />
      </button>

      {/* Floating Popover Portal */}
      {isOpen &&
        popoverStyle &&
        createPortal(
          <div role="presentation" onKeyDown={onPopoverKeyDown}>
            {/* Dropdown Panel */}
            <div
              ref={popoverRef}
              style={{
                position: "fixed",
                top: `${popoverStyle.top}px`,
                left: `${popoverStyle.left}px`,
                width: `${popoverStyle.width}px`,
                maxHeight: `${popoverStyle.maxHeight}px`,
              }}
              className={`z-[101] rounded-lg break-words ${raised} overflow-hidden flex flex-col animate-in fade-in zoom-in-95`}
            >
              {/* Search and Category Filter Tabs */}
              <div className="p-3 border-b border-subtle space-y-3 shrink-0">
                <div className="relative">
                  <Search
                    className="w-4 h-4 text-sub absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    strokeWidth={1.5}
                  />
                  <input
                    type="text"
                    placeholder="Search account types"
                    aria-label="Search account types"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="w-full h-11 md:h-10 pl-9 pr-3 rounded-t-lg rounded-b-none border-0 border-b-2 border-default bg-surface-subtle text-base md:text-sm text-main placeholder:text-sub focus:outline-none focus:border-[var(--accent-primary)] transition-colors"
                    autoFocus
                  />
                </div>

                {/* Category Tabs */}
                <div role="group" aria-label="Account type category" className="flex flex-wrap gap-x-1">
                  {categories.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setSelectedCategory(c.id)}
                      aria-pressed={selectedCategory === c.id}
                      className={chipTab(selectedCategory === c.id)}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* List of Account Types */}
              <div
                id={listId}
                role="listbox"
                aria-label="Account types"
                className="overflow-y-auto p-1 flex flex-col gap-0.5 flex-1"
              >
                {filteredTypes.length > 0 ? (
                  filteredTypes.map((item) => {
                    const isSelected = item.type === value;
                    return (
                      <div
                        key={item.type}
                        role="presentation"
                        className={`group flex items-center justify-between gap-2 px-3 py-2 rounded-lg transition-colors ${
                          isSelected ? "bg-accent-subtle" : "bg-surface-hover"
                        }`}
                      >
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            onChange(item.type);
                            close(true);
                          }}
                          className="flex items-start gap-3 text-left flex-1 min-w-0 cursor-pointer"
                        >
                          <div className="mt-0.5">
                            <AccountIcon type={item.type} size="md" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-base font-medium text-main break-words">
                                {item.name}
                              </span>
                              <span className="rounded-md px-1.5 py-0.5 text-xs font-mono bg-surface-subtle text-sub shrink-0">
                                {item.badge}
                              </span>
                            </div>
                            <p className="text-sm text-sub mt-0.5 leading-relaxed break-words">
                              {item.description}
                            </p>
                          </div>
                        </button>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            title="Canadian rules"
                            aria-label={`Canadian rules for ${item.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setInfoType(item.type);
                            }}
                            className={iconButton}
                          >
                            <Info className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                          </button>

                          {isSelected ? (
                            <Check className="w-4 h-4 text-accent-subtle" strokeWidth={1.5} aria-hidden="true" />
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div role="status" className={`p-8 text-center ${loneText}`}>
                    No account types match your search
                  </div>
                )}
              </div>
            </div>
          </div>,
          // Inside the open dialog, if any: the rest of the page is inert while it is up.
          triggerRef.current?.closest("dialog") ?? document.body
        )}

      {/* Embedded Rules Modal */}
      {infoType && (
        <CanadianRulesModal
          accountType={infoType}
          isOpen={!!infoType}
          onClose={() => setInfoType(null)}
          onSelectType={(newType) => {
            onChange(newType);
            setInfoType(null);
            close(true);
          }}
        />
      )}
    </div>
  );
};
