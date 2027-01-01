/**
 * The person's custom ordering of navigation tabs, shared across the desktop
 * sidebar, the mobile hamburger menu, and the mobile bottom bar (which always
 * shows the first MOBILE_BOTTOM_NAV_COUNT visible items).
 *
 * `null` means the default order. localStorage paints the first load;
 * usePreferencesSync then applies and saves the copy in the user's profile,
 * and clearPersonalPrefs forgets it on sign-out.
 */
import { useSyncExternalStore } from "react";
import { DEFAULT_NAV_ORDER, NAV_ITEM_BY_ID } from "../constants/navItems";
import type { NavTab } from "./route";

const STORAGE_KEY = "folio.nav.order";
const VALID_TABS = new Set<string>(DEFAULT_NAV_ORDER);

const isDefaultOrder = (order: readonly NavTab[]): boolean =>
  order.length === DEFAULT_NAV_ORDER.length && order.every((id, i) => id === DEFAULT_NAV_ORDER[i]);

/**
 * Normalizes a stored or untrusted order into either a full unique permutation
 * of DEFAULT_NAV_ORDER or `null` when empty, invalid, or identical to default.
 */
export const sanitizeNavOrder = (value: unknown): NavTab[] | null => {
  if (!Array.isArray(value)) return null;
  const seen = new Set<NavTab>();
  const picked: NavTab[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !VALID_TABS.has(entry)) continue;
    const id = entry as NavTab;
    if (seen.has(id)) continue;
    seen.add(id);
    picked.push(id);
  }
  if (picked.length === 0) return null;
  const full = [...picked, ...DEFAULT_NAV_ORDER.filter((id) => !seen.has(id))];
  return isDefaultOrder(full) ? null : full;
};

/**
 * Resolves the visible tab order for the current user's role. Role filtering
 * happens after ordering so view-only users still get five valid tabs in the
 * mobile bottom bar even if editor-only tabs sit near the top.
 */
export const resolveNavOrder = (custom: readonly NavTab[] | null, canEdit: boolean): NavTab[] => {
  const full = custom
    ? [...custom, ...DEFAULT_NAV_ORDER.filter((id) => !custom.includes(id))]
    : [...DEFAULT_NAV_ORDER];
  return canEdit ? full : full.filter((id) => !NAV_ITEM_BY_ID[id].editorOnly);
};

/** Returns a new array with the item at `fromIndex` moved to `toIndex`. */
export const moveNavItem = (order: readonly NavTab[], fromIndex: number, toIndex: number): NavTab[] => {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= order.length ||
    toIndex >= order.length
  ) {
    return [...order];
  }
  const next = [...order];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
};

const load = (): NavTab[] | null => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return raw ? sanitizeNavOrder(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
};

let current: NavTab[] | null = load();
const listeners = new Set<() => void>();

export const getNavOrder = (): NavTab[] | null => current;

/** Replaces the saved order (`null` restores the default order). */
export const setNavOrder = (value: unknown): void => {
  const next = sanitizeNavOrder(value);
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  try {
    if (next === null) globalThis.localStorage?.removeItem(STORAGE_KEY);
    else globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* storage unavailable: the choice lasts for this session only */
  }
  listeners.forEach((l) => l());
};

/** Resets navigation back to the default order. */
export const resetNavOrder = (): void => setNavOrder(null);

export const subscribeNavOrder = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useNavOrder = (): NavTab[] | null =>
  useSyncExternalStore(subscribeNavOrder, getNavOrder, getNavOrder);
