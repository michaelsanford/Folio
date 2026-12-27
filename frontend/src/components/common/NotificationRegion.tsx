import React, { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Info, X } from "lucide-react";
import { subscribeToNotifications } from "../../services/notifications";
import type { AppNotification } from "../../services/notifications";

/** How long an information or warning notice stays before dismissing itself. */
export const NOTIFICATION_TIMEOUT_MS = 10000;

const Notice: React.FC<{ notification: AppNotification; onDismiss: (id: number) => void }> = ({
  notification: n,
  onDismiss,
}) => {
  const Icon = n.tone === "info" ? Info : AlertTriangle;
  const toneClass = n.tone === "error" ? "text-negative" : n.tone === "warning" ? "text-warning" : "text-sub";
  return (
    <div className="pointer-events-auto flex items-start gap-3 p-4 rounded-lg bg-surface elevation-2 text-base text-main animate-in fade-in slide-in-from-bottom-2">
      <Icon className={`w-5 h-5 mt-0.5 shrink-0 ${toneClass}`} strokeWidth={1.5} aria-hidden="true" />
      <span className="flex-1 min-w-0 break-words">{n.message}</span>
      <button
        type="button"
        onClick={() => onDismiss(n.id)}
        aria-label="Dismiss notification"
        className="size-11 md:size-8 -mr-2 -my-2 md:-my-1 inline-flex items-center justify-center rounded-full text-sub hover:text-main bg-surface-hover transition-colors cursor-pointer shrink-0"
      >
        <X className="w-4 h-4" strokeWidth={1.5} />
      </button>
    </div>
  );
};

/**
 * Renders notices published through `services/notifications`.
 *
 * Errors are announced at once (an assertive live region) and stay until
 * dismissed: they usually need acting on. Information and warnings are
 * announced politely and dismiss themselves after a while, but not while the
 * pointer or keyboard focus is on them. Both live regions are always mounted so
 * screen readers announce notices as they are added. `children` are announced
 * politely below the notices, and decide for themselves when to show.
 */
export const NotificationRegion: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const timers = useRef(new Map<number, number>());
  const paused = useRef(false);

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    timers.current.delete(id);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, []);

  const dismissLater = useCallback(
    (n: AppNotification) => {
      if (n.tone === "error" || paused.current || timers.current.has(n.id)) return;
      timers.current.set(
        n.id,
        window.setTimeout(() => dismiss(n.id), NOTIFICATION_TIMEOUT_MS),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const active = timers.current;
    const unsubscribe = subscribeToNotifications((notification) => {
      setNotifications((prev) => {
        // Collapse repeats of the same message (several requests can hit the
        // same conflict at once) into the newest one.
        const kept = prev.filter((n) => n.message !== notification.message);
        return [...kept, notification].slice(-3);
      });
      dismissLater(notification);
    });
    return () => {
      unsubscribe();
      active.forEach((timer) => window.clearTimeout(timer));
      active.clear();
    };
  }, [dismissLater]);

  const pause = () => {
    paused.current = true;
    timers.current.forEach((timer) => window.clearTimeout(timer));
    timers.current.clear();
  };
  const resume = (e: React.FocusEvent | React.MouseEvent) => {
    // Focus moving between two notices isn't leaving the region.
    if ("relatedTarget" in e && e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
    paused.current = false;
    notifications.forEach(dismissLater);
  };

  const errors = notifications.filter((n) => n.tone === "error");
  const others = notifications.filter((n) => n.tone !== "error");

  return (
    <div
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocus={pause}
      onBlur={resume}
      className="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:right-4 sm:max-w-sm z-[60] flex flex-col gap-2 pointer-events-none"
    >
      <div role="alert" aria-live="assertive" className="flex flex-col gap-2">
        {errors.map((n) => (
          <Notice key={n.id} notification={n} onDismiss={dismiss} />
        ))}
      </div>
      <div role="status" aria-live="polite" className="flex flex-col gap-2">
        {others.map((n) => (
          <Notice key={n.id} notification={n} onDismiss={dismiss} />
        ))}
        {children}
      </div>
    </div>
  );
};
