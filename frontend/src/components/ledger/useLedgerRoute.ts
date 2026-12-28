import { useEffect, useRef, useState } from "react";
import { setRouteParams, useRoute, type RouteParams } from "../../utils/route";

export interface TypedValues {
  q: string;
  min: string;
  max: string;
}

const typedFrom = (params: RouteParams): TypedValues => ({
  q: params.q ?? "",
  min: params.min ?? "",
  max: params.max ?? "",
});

const TYPING_PAUSE = 300;

/**
 * The ledger's filters, kept in the address. Typed fields answer at once from a
 * local copy and reach the address after a pause. They are written together, so
 * one field's update never drops what is still pending in another.
 */
export function useLedgerRoute() {
  const route = useRoute();
  const [typed, setTyped] = useState(() => typedFrom(route.params));
  const [seenRoute, setSeenRoute] = useState(route);
  if (route !== seenRoute) {
    // Back, the sidebar or a filter change: the address wins.
    setSeenRoute(route);
    setTyped(typedFrom(route.params));
  }
  const timer = useRef<number | undefined>(undefined);
  // A pending write belongs to the address it was typed on.
  useEffect(() => () => window.clearTimeout(timer.current), [route]);

  const type = (key: keyof TypedValues, value: string) => {
    const next = { ...typed, [key]: value };
    setTyped(next);
    window.clearTimeout(timer.current);
    // Emptying a field takes effect at once.
    timer.current = window.setTimeout(() => setRouteParams(next), value ? TYPING_PAUSE : 0);
  };

  /** Change filters now, along with anything typed but not yet written. */
  const commit = (patch: RouteParams) => {
    window.clearTimeout(timer.current);
    setRouteParams({ ...typed, ...patch });
  };

  return { params: route.params, typed, type, commit };
}
