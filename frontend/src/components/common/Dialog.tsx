import React, { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { iconButton, sectionSub, sectionTitle } from "./ui";

const WIDTHS = {
  sm: "md:max-w-sm",
  md: "md:max-w-lg",
  lg: "md:max-w-2xl",
  xl: "md:max-w-4xl",
} as const;

export interface DialogProps {
  /** The heading: names the dialog for screen readers too. */
  title: React.ReactNode;
  /** A line under the title; also read out when the dialog opens. */
  description?: React.ReactNode;
  /** Escape, the close button and (unless `dismissOnBackdrop` is false) a click outside. */
  onClose: () => void;
  children: React.ReactNode;
  /** Buttons pinned under the content (Save, Cancel...). */
  footer?: React.ReactNode;
  size?: keyof typeof WIDTHS;
  /** The control to focus on open. Default: the first element marked
   * `data-autofocus`, else the first form field, else the dialog itself. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  /** A click on the backdrop closes it. Turn off where a stray tap would lose
   * typed-in work. Escape and the close button always close. */
  dismissOnBackdrop?: boolean;
  /** Ask before closing (e.g. unsaved changes): return false to stay open. */
  confirmClose?: () => boolean;
  className?: string;
}

const FIELDS = "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])";

/**
 * A modal dialog on the browser's own `<dialog>`: the rest of the page is
 * inert while it is open, Tab stays inside, Escape closes it, and focus
 * returns to whatever opened it. A bottom sheet on phones, centred from `md`
 * up; the content scrolls inside it and wraps, never sideways.
 *
 * Mount it to open it (`{open && <Dialog ...>}`); unmounting closes it.
 */
export const Dialog: React.FC<DialogProps> = ({
  title,
  description,
  onClose,
  children,
  footer,
  size = "md",
  initialFocusRef,
  dismissOnBackdrop = true,
  confirmClose,
  className = "",
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  // Latest handlers without re-running the open effect.
  const close = useRef(() => {});
  close.current = () => {
    if (confirmClose && !confirmClose()) return;
    onClose();
  };
  const backdrop = useRef(dismissOnBackdrop);
  backdrop.current = dismissOnBackdrop;
  const focusRef = useRef(initialFocusRef);
  focusRef.current = initialFocusRef;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    const target =
      focusRef.current?.current ??
      dialog.querySelector<HTMLElement>("[data-autofocus]") ??
      dialog.querySelector<HTMLElement>(FIELDS) ??
      dialog;
    target.focus();

    // The page behind doesn't scroll under the dialog.
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onCancel = (e: Event) => {
      // Escape: close through onClose, so the owner's state decides.
      e.preventDefault();
      close.current();
    };
    // A click on the dialog element itself, not its content, is the backdrop:
    // the pointer equivalent of Escape, so it is attached here rather than as a
    // React handler on a non-interactive element.
    const onBackdrop = (e: MouseEvent) => {
      if (backdrop.current && e.target === dialog) close.current();
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("click", onBackdrop);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("click", onBackdrop);
      document.body.style.overflow = previousOverflow;
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      // Back to whatever opened it, if it's still on the page.
      if (opener && opener.isConnected) opener.focus();
    };
    // Opening happens once per mount; the latest props are read through refs.
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      tabIndex={-1}
      className={`folio-dialog m-0 mt-auto md:m-auto w-full max-w-full ${WIDTHS[size]} border-0 max-h-[92dvh] md:max-h-[90vh] p-0 rounded-t-2xl md:rounded-2xl bg-surface text-main elevation-3 outline-none animate-in sheet-enter ${className}`}
    >
      <div className="flex flex-col max-h-[92dvh] md:max-h-[90vh]">
        <div className="flex items-start justify-between gap-3 p-5 md:px-8 md:pt-7 border-b border-subtle">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className={`${sectionTitle} break-words`}>
              {title}
            </h2>
            {description && (
              <p id={descriptionId} className={`${sectionSub} break-words`}>
                {description}
              </p>
            )}
          </div>
          <button type="button" onClick={() => close.current()} className={iconButton} aria-label="Close">
            <X className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 relative overflow-y-auto p-5 md:px-8 break-words">{children}</div>
        {footer && (
          <div className="flex flex-wrap items-center justify-end gap-3 p-5 md:px-8 pb-[calc(1.25rem+env(safe-area-inset-bottom))] border-t border-subtle">
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
};
