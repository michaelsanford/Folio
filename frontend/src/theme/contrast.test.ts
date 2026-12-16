/// <reference types="node" />
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { THEMES } from "../context/ThemeContext";
import { compositeOver, contrastRatio as contrast, inkFor } from "./contrast";

// The stylesheet as written (a CSS import would be processed, not raw text).
// Vitest runs from frontend/.
const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf-8");

/**
 * Every theme's text colours must stay readable on every background they sit
 * on. Body, secondary and muted text reach WCAG AAA (7:1) everywhere, so
 * supporting text never reads as greyed out; accents and gain/loss/warning
 * colours reach AA (4.5:1), or AAA in the High contrast theme. Accent and
 * money colours also hold on a hovered row (bg-surface-hover), so a figure
 * stays legible under the pointer.
 */
const PLAIN_TEXT_TOKENS = ["text-primary", "text-secondary", "text-muted", "fin-neutral"] as const;
const COLOURED_TEXT_TOKENS = [
  "accent-primary",
  "accent-subtle-text",
  "fin-positive",
  "fin-negative",
  "fin-warning",
] as const;
/**
 * Accent and money text roles checked on the hover ground as well. The accent
 * as text is accent-subtle-text (links, selected chips); accent-primary is a
 * fill, the focus ring and the nav marker, never a figure on a hovered row.
 */
const HOVER_TOKENS = [
  "accent-subtle-text",
  "fin-positive",
  "fin-negative",
  "fin-warning",
  "fin-neutral",
] as const;
const CATEGORY_TOKENS = [
  "cat-green",
  "cat-teal",
  "cat-cyan",
  "cat-sky",
  "cat-blue",
  "cat-indigo",
  "cat-violet",
  "cat-plum",
  "cat-magenta",
  "cat-brown",
  "cat-olive",
  "cat-slate",
] as const;
const BACKGROUNDS = ["bg-canvas", "bg-surface", "bg-surface-subtle", "bg-sidebar"] as const;

/** Every role a theme block must declare. */
const REQUIRED_TOKENS = [
  "bg-canvas",
  "bg-surface",
  "bg-surface-subtle",
  "bg-surface-hover",
  "bg-sidebar",
  "bg-input",
  "border-subtle",
  "border-default",
  "border-strong",
  "border-control",
  "text-primary",
  "text-secondary",
  "text-muted",
  "accent-primary",
  "accent-primary-hover",
  "accent-subtle",
  "accent-subtle-text",
  "accent-contrast",
  "focus-ring",
  "fin-positive",
  "fin-positive-subtle",
  "fin-negative",
  "fin-negative-subtle",
  "fin-warning",
  "fin-warning-subtle",
  "fin-neutral",
  "danger",
  "scrim",
  "scrollbar-track",
  "scrollbar-thumb",
  ...CATEGORY_TOKENS,
] as const;

function themeBlock(theme: string, mode: string): Record<string, string> {
  const block = css.match(new RegExp(`\\[data-theme="${theme}"\\]\\[data-mode="${mode}"\\]\\s*\\{([^}]*)\\}`));
  if (!block) throw new Error(`no ${theme} ${mode} block in index.css`);
  return Object.fromEntries([...block[1].matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** Hex values only, with var(--x) aliases resolved inside the block. */
function themeTokens(theme: string, mode: string): Record<string, string> {
  const raw = themeBlock(theme, mode);
  const resolveValue = (value: string, depth = 0): string | undefined => {
    if (/^#[0-9a-fA-F]{6}$/.test(value)) return value;
    const alias = /^var\(--([\w-]+)\)$/.exec(value);
    if (alias && depth < 4 && raw[alias[1]]) return resolveValue(raw[alias[1]], depth + 1);
    return undefined;
  };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const hex = resolveValue(v);
    if (hex) out[k] = hex;
  }
  return out;
}

/**
 * Tinted backgrounds the UI puts text on (banners, alerts, badges, chips, selected
 * rows). Each tint is translucent, so it is flattened over every opaque ground it
 * can sit on before measuring. Text roles per tint mirror the classes in use:
 * text-main/text-sub (text-primary/text-secondary) everywhere, plus the matching
 * coloured text (text-negative on bg-negative-subtle, text-accent-subtle on
 * bg-accent-subtle, ...). All are body-size text, so AA is 4.5:1 (7:1 in High
 * contrast, like the rest of this file); no large-text 3:1 allowance is used.
 */
const TINTS: Record<string, readonly string[]> = {
  "accent-subtle": ["text-primary", "text-secondary", "accent-subtle-text", "accent-primary"],
  "fin-positive-subtle": ["text-primary", "text-secondary", "fin-positive"],
  "fin-negative-subtle": ["text-primary", "text-secondary", "fin-negative"],
  "fin-warning-subtle": ["text-primary", "text-secondary", "fin-warning"],
};
const TINT_GROUNDS = ["bg-canvas", "bg-surface", "bg-surface-subtle"] as const;

const cases = THEMES.flatMap((t) => (["dark", "light"] as const).map((mode) => [t.id, mode] as const));

describe("theme contrast", () => {
  it.each(cases)("%s (%s): declares every role", (theme, mode) => {
    const raw = themeBlock(theme, mode);
    expect(REQUIRED_TOKENS.filter((name) => !(name in raw))).toEqual([]);
  });

  it.each(cases)("%s (%s): text is readable on every background", (theme, mode) => {
    const tokens = themeTokens(theme, mode);
    const target = theme === "high-contrast" ? 7 : 4.5;
    const failures: string[] = [];
    const check = (fg: string, min: number, grounds: readonly string[] = BACKGROUNDS) => {
      for (const bg of grounds) {
        const ratio = contrast(tokens[fg], tokens[bg]);
        if (ratio < min) failures.push(`--${fg} ${tokens[fg]} on --${bg} ${tokens[bg]}: ${ratio.toFixed(2)}`);
      }
    };
    for (const fg of PLAIN_TEXT_TOKENS) check(fg, 7);
    for (const fg of COLOURED_TEXT_TOKENS) check(fg, target);
    const onAccent = contrast(tokens["accent-contrast"], tokens["accent-primary"]);
    if (onAccent < target) failures.push(`--accent-contrast on --accent-primary: ${onAccent.toFixed(2)}`);
    expect(failures).toEqual([]);
  });

  it.each(cases)("%s (%s): accent and money colours hold on a hovered row", (theme, mode) => {
    const tokens = themeTokens(theme, mode);
    const target = theme === "high-contrast" ? 7 : 4.5;
    const failures = HOVER_TOKENS.map((fg) => [fg, contrast(tokens[fg], tokens["bg-surface-hover"])] as const)
      .filter(([, ratio]) => ratio < target)
      .map(([fg, ratio]) => `--${fg} ${tokens[fg]} on --bg-surface-hover ${tokens["bg-surface-hover"]}: ${ratio.toFixed(2)}`);
    expect(failures).toEqual([]);
  });

  it.each(cases)("%s (%s): text is readable on tinted banners, badges and chips", (theme, mode) => {
    const tokens = themeTokens(theme, mode);
    const raw = themeBlock(theme, mode);
    const target = theme === "high-contrast" ? 7 : 4.5;
    const failures: string[] = [];
    for (const [tint, texts] of Object.entries(TINTS)) {
      for (const ground of TINT_GROUNDS) {
        const bg = compositeOver(raw[tint], tokens[ground]);
        for (const fg of texts) {
          const ratio = contrast(tokens[fg], bg);
          const key = `${theme}/${mode}: --${fg} on --${tint} over --${ground}`;
          if (ratio < target) failures.push(`${key}: ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it.each(cases)("%s (%s): primary text out-contrasts secondary text", (theme, mode) => {
    const tokens = themeTokens(theme, mode);
    const failures = BACKGROUNDS.filter(
      (bg) => contrast(tokens["text-primary"], tokens[bg]) <= contrast(tokens["text-secondary"], tokens[bg]),
    );
    expect(failures).toEqual([]);
  });

  it.each(cases)("%s (%s): category colours are readable on every background", (theme, mode) => {
    const tokens = themeTokens(theme, mode);
    const target = theme === "high-contrast" ? 7 : 4.5;
    const failures: string[] = [];
    for (const fg of CATEGORY_TOKENS) {
      for (const bg of BACKGROUNDS) {
        const ratio = contrast(tokens[fg], tokens[bg]);
        if (ratio < target) failures.push(`--${fg} ${tokens[fg]} on --${bg}: ${ratio.toFixed(2)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it.each(cases)("%s (%s): field underlines and the focus ring reach 3:1", (theme, mode) => {
    const tokens = themeTokens(theme, mode);
    const failures: string[] = [];
    for (const fg of ["border-control", "focus-ring"]) {
      for (const bg of [...BACKGROUNDS, "bg-input"]) {
        const ratio = contrast(tokens[fg], tokens[bg]);
        if (ratio < 3) failures.push(`--${fg} ${tokens[fg]} on --${bg}: ${ratio.toFixed(2)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it.each(cases)("%s (%s): focus ring and danger alias their roles", (theme, mode) => {
    const raw = themeBlock(theme, mode);
    expect(raw["focus-ring"]).toBe("var(--accent-primary)");
    expect(raw["danger"]).toBe("var(--fin-negative)");
  });

  it("High contrast borders stand out from the surfaces (3:1)", () => {
    for (const mode of ["dark", "light"]) {
      const t = themeTokens("high-contrast", mode);
      expect(contrast(t["border-default"], t["bg-surface"])).toBeGreaterThanOrEqual(3);
    }
  });

  it("theme swatches in ThemeContext match index.css", () => {
    for (const t of THEMES) {
      expect(themeTokens(t.id, "light")["bg-canvas"]).toBe(t.lightCanvasHex.toLowerCase());
      expect(themeTokens(t.id, "dark")["bg-canvas"]).toBe(t.darkCanvasHex.toLowerCase());
    }
  });
});

describe("inkFor", () => {
  it("picks ink that reaches 4.5:1 on mid and extreme colours", () => {
    for (const bg of ["#000000", "#ffffff", "#10b981", "#6366f1", "#f59e0b", "#ef4444", "#777777"]) {
      expect(contrast(inkFor(bg), bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
