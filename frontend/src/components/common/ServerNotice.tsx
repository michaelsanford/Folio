import React, { useSyncExternalStore } from "react";
import { getServerActivity, subscribeToServerActivity } from "../../services/serverActivity";
import { WAKING_MESSAGE } from "./StartupSplash";

export const SLOW_MESSAGE = "Still working…";

/** One line while a request is slow, above the phone's tab bar; it leaves by itself when the answer arrives. */
export const ServerNotice: React.FC = () => {
  const activity = useSyncExternalStore(subscribeToServerActivity, getServerActivity);
  if (activity === "idle") return null;
  return (
    <div className="self-end max-w-full mb-[calc(4.5rem+env(safe-area-inset-bottom))] md:mb-0 flex items-center gap-3 px-4 py-3 rounded-lg bg-surface elevation-2 text-base text-main animate-in fade-in slide-in-from-bottom-2">
      <span
        className="animate-spin rounded-full h-4 w-4 shrink-0 border-2 border-[var(--border-default)] border-t-[var(--accent-primary)]"
        aria-hidden="true"
      />
      <span className="min-w-0 break-words">{activity === "waking" ? WAKING_MESSAGE : SLOW_MESSAGE}</span>
    </div>
  );
};
