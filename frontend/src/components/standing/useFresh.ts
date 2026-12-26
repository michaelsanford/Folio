import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../services/api";

interface FreshState<T> {
  data: T | null;
  /** What `data` was asked with. */
  key: string | null;
  error: string | null;
  loading: boolean;
}

/**
 * Loads something, and again whenever `key` or `figures` changes or `retry` is
 * called. The last answer stays while a newer one is on its way, and only the
 * newest request may answer. A null `load` asks for nothing.
 */
export function useFresh<T>(load: (() => Promise<T>) | null, key: string, figures: unknown) {
  const [state, setState] = useState<FreshState<T>>({ data: null, key: null, error: null, loading: true });
  const [attempt, setAttempt] = useState(0);
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const active = load !== null;

  useEffect(() => {
    const run = latestLoad.current;
    if (!active || !run) return;
    let superseded = false;
    setState((s) => ({ ...s, error: null, loading: true }));
    run().then(
      (data) => {
        if (!superseded) setState({ data, key, error: null, loading: false });
      },
      (err) => {
        if (!superseded) setState((s) => ({ ...s, error: errorMessage(err), loading: false }));
      }
    );
    return () => {
      superseded = true;
    };
  }, [active, key, figures, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, retry };
}
