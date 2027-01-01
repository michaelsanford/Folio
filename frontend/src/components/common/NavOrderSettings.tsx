import React, { useState } from "react";
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from "lucide-react";
import {
  DEFAULT_NAV_ORDER,
  MOBILE_BOTTOM_NAV_COUNT,
  NAV_ITEM_BY_ID,
} from "../../constants/navItems";
import { useCanEdit } from "../../hooks/useSession";
import {
  moveNavItem,
  resetNavOrder,
  resolveNavOrder,
  setNavOrder,
  useNavOrder,
} from "../../utils/navPrefs";
import type { NavTab } from "../../utils/route";
import { secondaryButton } from "./ui";

/**
 * Reorder navigation items for the desktop sidebar, mobile menu, and mobile
 * bottom bar (always the first five visible items). Supports both drag-and-drop
 * on desktop and accessible Move up / Move down buttons on every device.
 */
export const NavOrderSettings: React.FC = () => {
  const canEdit = useCanEdit();
  const navOrder = useNavOrder();
  const visibleOrder = resolveNavOrder(navOrder, canEdit);
  const isCustom = navOrder !== null;

  const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);

  const commitMove = (fromIndex: number, toIndex: number) => {
    if (fromIndex === toIndex) return;
    const nextVisible = moveNavItem(visibleOrder, fromIndex, toIndex);
    // Keep any hidden tabs (for view-only users) in their existing relative order.
    const visibleSet = new Set<NavTab>(nextVisible);
    const hiddenTabs = (navOrder ?? DEFAULT_NAV_ORDER).filter((id) => !visibleSet.has(id));
    setNavOrder([...nextVisible, ...hiddenTabs]);
  };

  const clearDragState = () => {
    setDraggedIndex(null);
    setDropTargetIndex(null);
  };

  const renderZoneHeader = (title: string, subtitle: string) => (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 pt-1 pb-1.5">
      <span className="text-xs font-semibold uppercase tracking-wide text-sub">{title}</span>
      <span className="text-xs text-sub">{subtitle}</span>
    </div>
  );

  const moveButtonClass =
    "size-11 md:size-8 shrink-0 flex items-center justify-center rounded-md text-sub hover:text-main bg-surface-hover transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed";

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        {renderZoneHeader("Bottom bar on mobile", "First 5 — also top of desktop sidebar")}
        <ul aria-label="Navigation order" className="space-y-1.5">
          {visibleOrder.map((id, idx) => {
            const item = NAV_ITEM_BY_ID[id];
            const Icon = item.icon;
            const isDragging = draggedIndex === idx;
            const isDropTarget = dropTargetIndex === idx && draggedIndex !== null && draggedIndex !== idx;
            const showDivider =
              idx === MOBILE_BOTTOM_NAV_COUNT && visibleOrder.length > MOBILE_BOTTOM_NAV_COUNT;

            return (
              <React.Fragment key={id}>
                {showDivider && (
                  <li aria-hidden="true" className="pt-3 pb-1">
                    <div className="border-t border-subtle mb-2" />
                    {renderZoneHeader("Menu only on mobile", "Shown lower in desktop sidebar")}
                  </li>
                )}
                <li
                  data-nav-id={id}
                  className="list-none"
                >
                  <div
                    draggable
                    onDragStart={(e) => {
                      setDraggedIndex(idx);
                      e.dataTransfer?.setData("text/plain", id);
                      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                      if (dropTargetIndex !== idx) setDropTargetIndex(idx);
                    }}
                    onDragLeave={() => {
                      if (dropTargetIndex === idx) setDropTargetIndex(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (draggedIndex !== null) commitMove(draggedIndex, idx);
                      clearDragState();
                    }}
                    onDragEnd={clearDragState}
                    className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 bg-surface-subtle transition-colors ${
                      isDragging ? "opacity-50" : ""
                    } ${isDropTarget ? "ring-2 ring-accent-main bg-accent-subtle" : ""}`}
                  >
                    <span
                      aria-hidden="true"
                      className="hidden sm:flex items-center justify-center text-sub cursor-grab active:cursor-grabbing"
                    >
                      <GripVertical className="w-4 h-4" strokeWidth={1.75} />
                    </span>
                    <Icon className="w-5 h-5 shrink-0 text-sub" strokeWidth={1.75} aria-hidden="true" />
                    <span className="flex-1 min-w-0 text-base md:text-sm font-medium text-main break-words">
                      {item.label}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => commitMove(idx, idx - 1)}
                        disabled={idx === 0}
                        aria-label={`Move ${item.label} up`}
                        title={`Move ${item.label} up`}
                        className={moveButtonClass}
                      >
                        <ArrowUp className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => commitMove(idx, idx + 1)}
                        disabled={idx === visibleOrder.length - 1}
                        aria-label={`Move ${item.label} down`}
                        title={`Move ${item.label} down`}
                        className={moveButtonClass}
                      >
                        <ArrowDown className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </li>
              </React.Fragment>
            );
          })}
        </ul>
      </div>

      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={resetNavOrder}
          disabled={!isCustom}
          className={`${secondaryButton} inline-flex items-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed`}
        >
          <RotateCcw className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
          Reset order
        </button>
      </div>
    </div>
  );
};
