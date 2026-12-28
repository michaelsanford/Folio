import { useEffect, useState } from "react";
import type { ReconcileSheet } from "../../types";
import { api, errorMessage } from "../../services/api";

/**
 * The transactions for an account and statement date. A reply for an earlier
 * choice is ignored; a longer look back or a reload keeps the rows on screen.
 */
export function useSheet(accountId: string, date: string) {
  const key = `${accountId}|${date}`;
  const [back, setBack] = useState<{ key: string; since: string } | null>(null);
  const since = back?.key === key ? back.since : undefined;
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; sheet: ReconcileSheet } | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    let stale = false;
    setLoading(true);
    setFailed(null);
    api
      .getReconcileSheet(accountId, date, since)
      .then((sheet) => {
        if (stale) return;
        setLoaded({ key, sheet });
        setLoading(false);
      })
      .catch((err) => {
        if (stale) return;
        setFailed({ key, message: errorMessage(err) });
        setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [accountId, date, since, key, attempt]);

  return {
    key,
    sheet: loaded?.key === key ? loaded.sheet : null,
    error: failed?.key === key ? failed.message : null,
    loading,
    reload: () => setAttempt((n) => n + 1),
    lookBack: (to: string) => setBack({ key, since: to }),
    forget: () => setLoaded(null),
  };
}
