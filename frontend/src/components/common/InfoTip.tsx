import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ExternalLink, Info } from "lucide-react";

export interface InfoTipProps {
  /** Accessible button label, e.g. "CRA registered account rules". */
  label: string;
  /** Optional short heading shown at the top of the tooltip. */
  title?: string;
  /** Body text describing the rule or warning. */
  description: React.ReactNode;
  /** Optional documentation URL (opens in a new tab). */
  href?: string;
  /** Link label shown when href is provided. */
  linkLabel?: string;
  /** "subtle" renders a muted Info icon; "negative" renders a subtle negative-tinted AlertTriangle icon. */
  tone?: "subtle" | "negative";
  className?: string;
}

const HOVER_CLOSE_DELAY_MS = 150;
const VIEWPORT_MARGIN = 12;
const GAP = 8;

/**
 * Subtle inline icon that opens a hover/click/keyboard-accessible popover
 * with a concise explanation and an optional new-tab documentation link.
 */
export const InfoTip: React.FC<InfoTipProps> = ({
  label,
  title,
  description,
  href,
  linkLabel = "CRA rules on Canada.ca",
  tone = "subtle",
  className,
}) => {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeAll = useCallback(
    (returnFocus = false) => {
      clearCloseTimer();
      setOpen(false);
      setPinned(false);
      if (returnFocus) triggerRef.current?.focus();
    },
    [clearCloseTimer]
  );

  const scheduleClose = useCallback(() => {
    if (pinned) return;
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      closeTimerRef.current = null;
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearCloseTimer, pinned]);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const panelWidth = panelRef.current?.offsetWidth || 320;
    const panelHeight = panelRef.current?.offsetHeight || 140;

    const fitsBelow = rect.bottom + GAP + panelHeight <= window.innerHeight - VIEWPORT_MARGIN;
    const moreRoomAbove = rect.top > window.innerHeight - rect.bottom;
    const top =
      !fitsBelow && moreRoomAbove
        ? Math.max(VIEWPORT_MARGIN, rect.top - panelHeight - GAP)
        : Math.min(rect.bottom + GAP, Math.max(VIEWPORT_MARGIN, window.innerHeight - panelHeight - VIEWPORT_MARGIN));

    const centeredLeft = rect.left + rect.width / 2 - panelWidth / 2;
    const maxLeft = Math.max(VIEWPORT_MARGIN, window.innerWidth - panelWidth - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, centeredLeft), maxLeft);

    setCoords({ top, left });
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      closeAll(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        closeAll(true);
      }
    };

    const onResize = () => closeAll(false);
    const onScroll = (e: Event) => {
      if (panelRef.current && e.target instanceof Node && panelRef.current.contains(e.target)) return;
      closeAll(false);
    };

    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);

    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, closeAll]);

  // Hovering the panel keeps it open. Attached here: the panel is a dialog,
  // and pointer hover is only a convenience (focus and Escape work without it).
  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    panel.addEventListener("mouseenter", clearCloseTimer);
    panel.addEventListener("mouseleave", scheduleClose);
    return () => {
      panel.removeEventListener("mouseenter", clearCloseTimer);
      panel.removeEventListener("mouseleave", scheduleClose);
    };
  }, [open, clearCloseTimer, scheduleClose]);

  const handleTriggerClick = () => {
    clearCloseTimer();
    if (open && pinned) {
      closeAll(false);
    } else {
      setPinned(true);
      setOpen(true);
    }
  };

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (open && e.key === "Tab" && !e.shiftKey && linkRef.current) {
      e.preventDefault();
      linkRef.current.focus();
    }
  };

  const handleLinkKeyDown = (e: React.KeyboardEvent<HTMLAnchorElement>) => {
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      triggerRef.current?.focus();
    } else if (e.key === "Tab" && !e.shiftKey) {
      closeAll(false);
    }
  };

  const toneClasses =
    tone === "negative"
      ? "text-negative hover:bg-negative-subtle"
      : "text-sub hover:text-main hover:bg-surface-hover";

  const Icon = tone === "negative" ? AlertTriangle : Info;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        onClick={handleTriggerClick}
        onMouseEnter={() => {
          clearCloseTimer();
          setOpen(true);
        }}
        onMouseLeave={scheduleClose}
        onKeyDown={handleTriggerKeyDown}
        className={`inline-flex items-center justify-center rounded-full shrink-0 size-8 md:size-6 transition-colors cursor-pointer ${toneClasses} ${className ?? ""}`}
      >
        <Icon className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
      </button>

      {open &&
        createPortal(
          <div
            ref={panelRef}
            id={panelId}
            role="dialog"
            aria-label={title ?? label}
            style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
            className="fixed z-[130] w-80 max-w-[calc(100vw-1.5rem)] rounded-lg bg-surface elevation-2 border border-subtle p-3.5 text-left text-sm text-sub leading-relaxed animate-in fade-in"
          >
            {title && (
              <div className={`font-semibold mb-1 ${tone === "negative" ? "text-negative" : "text-main"}`}>
                {title}
              </div>
            )}
            <div className="break-words">{description}</div>
            {href && (
              <a
                ref={linkRef}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                onKeyDown={handleLinkKeyDown}
                className="mt-2.5 inline-flex items-center gap-1.5 font-medium text-accent-subtle hover:underline underline-offset-4"
              >
                <span>{linkLabel}</span>
                <ExternalLink className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              </a>
            )}
          </div>,
          // Inside an open modal <dialog> everything outside it is inert.
          triggerRef.current?.closest("dialog") ?? document.body
        )}
    </>
  );
};
