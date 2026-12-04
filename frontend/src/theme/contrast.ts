/**
 * WCAG 2 relative luminance and contrast ratio, shared by the theme contrast
 * test and by anything that picks ink for a colour at runtime (avatar
 * initials on a member colour).
 */

/** Parses #rgb or #rrggbb; returns null for anything else. */
export function parseHex(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

const channel = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

export function relativeLuminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) throw new Error(`Not a hex colour: ${hex}`);
  const [r, g, b] = rgb.map((v) => channel(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const INK_DARK = "#000000";
export const INK_LIGHT = "#ffffff";

/** Black or white, whichever contrasts more with the background. */
export function inkFor(backgroundHex: string): typeof INK_DARK | typeof INK_LIGHT {
  return contrastRatio(INK_DARK, backgroundHex) >= contrastRatio(INK_LIGHT, backgroundHex) ? INK_DARK : INK_LIGHT;
}
