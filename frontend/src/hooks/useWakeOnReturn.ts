import { useEffect } from "react";
import { api } from "../services/api";
import { hasPendingRequests, isAfterQuietSpell } from "../services/serverActivity";

/**
 * Wakes the server when someone comes back to Folio after a quiet spell, so it
 * is often ready by their first click. It sends one small request per return,
 * and none while the app is in the background.
 */
export function useWakeOnReturn(): void {
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      if (!isAfterQuietSpell() || hasPendingRequests()) return;
      // Nobody asked for this, so a failure stays quiet: the next real request reports it.
      api.wake().catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, []);
}
