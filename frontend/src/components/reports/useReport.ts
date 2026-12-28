import { useEffect, useState } from "react";
import { api, errorMessage } from "../../services/api";
import type { ReportParams, ReportResponse } from "../../types";

interface Answer {
  /** The request this answers. */
  asked: string;
  report: ReportResponse | null;
  query: ReportParams | null;
  error: string | null;
}

/**
 * The report for `query`. The last one stays up while the next loads, with the
 * query it answered, so its links match its figures. Late replies are dropped.
 */
export function useReport(query: ReportParams | null) {
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const key = JSON.stringify(query);
  const asked = `${attempt} ${key}`;

  useEffect(() => {
    const wanted = JSON.parse(key) as ReportParams | null;
    if (!wanted) return;
    let live = true;
    api.getReport(wanted).then(
      (report) => {
        if (live) setAnswer({ asked, report, query: wanted, error: null });
      },
      (err) => {
        if (live) setAnswer({ asked, report: null, query: null, error: errorMessage(err) });
      },
    );
    return () => {
      live = false;
    };
  }, [key, asked]);

  const loading = query !== null && answer?.asked !== asked;
  return {
    report: query ? (answer?.report ?? null) : null,
    /** What `report` answered. */
    answered: query ? (answer?.query ?? null) : null,
    error: query && !loading ? (answer?.error ?? null) : null,
    loading,
    retry: () => setAttempt((n) => n + 1),
  };
}
