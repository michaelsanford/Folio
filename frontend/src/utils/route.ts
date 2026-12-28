/**
 * Where the app is, kept in the browser's history: `/?view=ledger&category=…`.
 *
 * Back, Forward, refresh and bookmarks work because the address is the state:
 * views read their filters from `useRoute()` and change them through
 * `navigate` or `setRouteParams`.
 *
 * The address reaches the server and its logs on every reload, so only ids,
 * dates and fixed words go in it. What someone typed (search text, amounts)
 * stays in this tab, attached to its history entry, and is gone at sign-out.
 */
import { useSyncExternalStore } from "react";

const NAV_TABS = [
  "dashboard",
  "ledger",
  "budgeting",
  "goals",
  "loans",
  "ingestion",
  "rules",
  "investments",
  "accounts",
  "reports",
] as const;

export type NavTab = (typeof NAV_TABS)[number];

/** Shown in the address: ids, dates and fixed words only. */
const PUBLIC_KEYS = [
  "account",
  "category",
  "person",
  "tag",
  "from",
  "to",
  "month",
  "year",
  "uncategorized",
  "sort",
  "order",
  "section",
  "group",
  "item",
  "kind",
  "range",
  "compare",
] as const;
/** Typed by the person: kept in this tab only. */
const PRIVATE_KEYS = ["q", "min", "max"] as const;

export type RouteParams = Partial<Record<(typeof PUBLIC_KEYS)[number] | (typeof PRIVATE_KEYS)[number], string>>;

export interface Route {
  view: NavTab;
  params: RouteParams;
}

export type Navigate = (view: NavTab, params?: RouteParams) => void;

interface Options {
  /** Change the current history entry instead of adding one. */
  replace?: boolean;
}

const SAFE_VALUE = /^[\w.,:-]{1,200}$/;
const STORE_KEY = "folio_route_typed";
const MAX_ENTRIES = 50;

const isTab = (view: string | null): view is NavTab => (NAV_TABS as readonly (string | null)[]).includes(view);

/** The route an address names; unknown views and parameters are left out. */
export function parseRoute(search: string): Route {
  const query = new URLSearchParams(search);
  const view = query.get("view");
  const params: RouteParams = {};
  if (!isTab(view)) return { view: "dashboard", params };
  for (const key of PUBLIC_KEYS) {
    const value = query.get(key);
    if (value && SAFE_VALUE.test(value)) params[key] = value;
  }
  return { view, params };
}

/** The address of a route, without anything the person typed. */
export function routeHref({ view, params }: Route): string {
  const query = new URLSearchParams();
  const shown = PUBLIC_KEYS.filter((key) => SAFE_VALUE.test(params[key] ?? ""));
  if (view !== "dashboard" || shown.length > 0) query.set("view", view);
  for (const key of shown) query.set(key, params[key] as string);
  const text = query.toString();
  return text ? `/?${text}` : "/";
}

type Typed = Record<string, RouteParams>;

function readTyped(): Typed {
  try {
    return (JSON.parse(sessionStorage.getItem(STORE_KEY) ?? "{}") as Typed | null) ?? {};
  } catch {
    return {};
  }
}

function writeTyped(entry: string, params: RouteParams): void {
  const typed: RouteParams = {};
  for (const key of PRIVATE_KEYS) if (params[key]) typed[key] = params[key];
  const { [entry]: _old, ...others } = readTyped();
  const all: [string, RouteParams][] = Object.entries(others);
  if (Object.keys(typed).length > 0) all.push([entry, typed]);
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(all.slice(-MAX_ENTRIES))));
  } catch {
    // Private mode or full: only lost on Back and reload.
  }
}

// Not crypto.randomUUID: it is missing when the app is opened over plain http on a home network.
const newEntryId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const entryId = (): string | null => {
  const state = window.history.state as { folioEntry?: unknown } | null;
  return typeof state?.folioEntry === "string" ? state.folioEntry : null;
};

const onApp = () => window.location.pathname !== "/oauth/authorize";

function readRoute(): Route {
  if (typeof window === "undefined" || !onApp()) return { view: "dashboard", params: {} };
  const route = parseRoute(window.location.search);
  const entry = entryId();
  return entry ? { ...route, params: { ...route.params, ...readTyped()[entry] } } : route;
}

let current: Route | null = null;
const listeners = new Set<() => void>();

const snapshot = (): Route => (current ??= readRoute());

function refresh(): void {
  current = readRoute();
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("popstate", refresh);
    // The address may have changed while nothing was listening.
    current = null;
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("popstate", refresh);
  };
}

/** Go to a view, with only the given parameters. */
export function navigate(view: NavTab, params: RouteParams = {}, { replace = false }: Options = {}): void {
  const href = routeHref({ view, params });
  const same = onApp() && href === window.location.pathname + window.location.search;
  // Choosing the page you are already on adds nothing to go back to.
  const inPlace = replace || same;
  const entry = (inPlace && entryId()) || newEntryId();
  writeTyped(entry, params);
  window.history[inPlace ? "replaceState" : "pushState"]({ folioEntry: entry }, "", href);
  refresh();
}

/**
 * Change some parameters of the current view; `undefined` or "" removes one.
 * Replaces the history entry by default, so Back leaves the page rather than
 * stepping through every filter that was tried.
 */
export function setRouteParams(patch: RouteParams, { replace = true }: Options = {}): void {
  const { view, params } = readRoute();
  navigate(view, { ...params, ...patch }, { replace });
}

/** Forget what was typed: the session is over and someone else may sign in next. */
export function forgetTyped(): void {
  try {
    sessionStorage.removeItem(STORE_KEY);
  } catch {
    // Nothing was stored.
  }
  refresh();
}

/** After signing out: also return to the start. */
export function resetRoute(): void {
  forgetTyped();
  if (onApp()) navigate("dashboard", {}, { replace: true });
}

export const useRoute = (): Route => useSyncExternalStore(subscribe, snapshot);
