/**
 * The live theme colours avatars are drawn in. Read from the root element's
 * custom properties and re-read when the theme or colour mode changes, so an
 * avatar always matches the page around it.
 */
export interface AvatarPalette {
  accent: string;
  pos: string;
  neg: string;
  text: string;
  text2: string;
  surface: string;
  dark: boolean;
}

/** Folio Emerald dark: used until the theme is applied, and in tests. */
const FALLBACK: AvatarPalette = {
  accent: "#3fae86",
  pos: "#5bbf8a",
  neg: "#e2725b",
  text: "#ece6dd",
  text2: "#b5ada1",
  surface: "#201c19",
  dark: true,
};

const HEX = /^#(?:[0-9a-f]{3}){1,2}$/i;

const read = (): AvatarPalette => {
  const root = globalThis.document?.documentElement;
  if (!root) return FALLBACK;
  const style = getComputedStyle(root);
  const get = (name: string, fallback: string) => {
    const v = style.getPropertyValue(name).trim();
    return HEX.test(v) ? v : fallback;
  };
  return {
    accent: get("--accent-primary", FALLBACK.accent),
    pos: get("--fin-positive", FALLBACK.pos),
    neg: get("--fin-negative", FALLBACK.neg),
    text: get("--text-primary", FALLBACK.text),
    text2: get("--text-secondary", FALLBACK.text2),
    surface: get("--bg-surface", FALLBACK.surface),
    dark: root.getAttribute("data-mode") !== "light",
  };
};

let current: AvatarPalette | null = null;
let key = "";
const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

const attrsKey = () => {
  const root = globalThis.document?.documentElement;
  return root ? `${root.getAttribute("data-theme")}|${root.getAttribute("data-mode")}` : "";
};

export const getAvatarPalette = (): AvatarPalette => {
  const k = attrsKey();
  if (!current || k !== key) {
    key = k;
    current = read();
  }
  return current;
};

export const subscribeAvatarPalette = (listener: () => void): (() => void) => {
  listeners.add(listener);
  if (!observer && typeof MutationObserver !== "undefined" && globalThis.document) {
    observer = new MutationObserver(() => {
      current = null;
      listeners.forEach((l) => l());
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-mode"] });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && observer) {
      observer.disconnect();
      observer = null;
    }
  };
};

const rgb = (h: string): number[] => {
  let s = h.replace("#", "");
  if (s.length === 3) s = [...s].map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16));
};

/** `a` blended toward `b` by `t` (0 = a, 1 = b). */
export const mix = (a: string, b: string, t: number): string => {
  const A = rgb(a);
  const B = rgb(b);
  return `#${A.map((v, i) => Math.round(v * (1 - t) + B[i] * t).toString(16).padStart(2, "0")).join("")}`;
};

/** Eight tints: four from the theme, four fixed per mode. Index 0–7 is what the profile stores. */
export const avatarTints = (P: AvatarPalette): string[] => [
  P.accent,
  P.pos,
  P.neg,
  P.text2,
  ...(P.dark ? ["#b49cf0", "#e0b25a", "#7fb6e0", "#e89cc4"] : ["#6a4fb0", "#a8650f", "#2f6f9f", "#a33b72"]),
];

export const TINT_NAMES = ["Accent", "Gain", "Loss", "Ink", "Violet", "Amber", "Sky", "Rose"] as const;
