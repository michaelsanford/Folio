/**
 * The person's avatar choice. localStorage paints the first load;
 * usePreferencesSync applies and saves the copy in their profile, so it follows
 * them across devices. Null means "never chosen": a card stack from their email.
 */
export type AvatarStyle = "glyph" | "cards" | "guilloche" | "candles";

export interface AvatarChoice {
  style: AvatarStyle;
  /** Glyph family: an icon name. */
  glyph?: string;
  /** Glyph family: index into the theme's eight tints. */
  tint?: number;
  /** Drawn families: a rolled seed; absent means "from your email". */
  seed?: string;
}

export const AVATAR_STYLES: readonly AvatarStyle[] = ["glyph", "cards", "guilloche", "candles"];
export const DEFAULT_AVATAR: AvatarChoice = Object.freeze({ style: "cards" });

const STORAGE_KEY = "folio.avatar";

/** Keeps only what the server accepts; anything else is dropped. */
export const sanitizeAvatar = (value: unknown): AvatarChoice | null => {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (!AVATAR_STYLES.includes(v.style as AvatarStyle)) return null;
  const out: AvatarChoice = { style: v.style as AvatarStyle };
  if (typeof v.glyph === "string" && /^[A-Za-z]{1,32}$/.test(v.glyph)) out.glyph = v.glyph;
  if (typeof v.tint === "number" && Number.isInteger(v.tint) && v.tint >= 0 && v.tint <= 7) out.tint = v.tint;
  if (typeof v.seed === "string" && /^[a-z0-9]{1,16}$/.test(v.seed)) out.seed = v.seed;
  return out;
};

const load = (): AvatarChoice | null => {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return raw ? sanitizeAvatar(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
};

let current: AvatarChoice | null = load();
const listeners = new Set<() => void>();

export const getAvatarPref = (): AvatarChoice | null => current;

export const setAvatarPref = (value: AvatarChoice | null): void => {
  const next = sanitizeAvatar(value);
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  try {
    if (next) globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next));
    else globalThis.localStorage?.removeItem(STORAGE_KEY);
  } catch {
    /* storage unavailable: the choice lasts for this session only */
  }
  listeners.forEach((l) => l());
};

export const subscribeAvatarPref = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
