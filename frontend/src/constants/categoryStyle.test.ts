/// <reference types="node" />
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CATEGORY_COLORS,
  CATEGORY_COLOR_LABELS,
  CATEGORY_ICONS,
  CATEGORY_ICON_COMPONENTS,
  DEFAULT_CATEGORY_COLOR,
  DEFAULT_CATEGORY_ICON,
  categoryColor,
  categoryColorClass,
  categoryColorVar,
  categoryIcon,
  categoryIconLabel,
} from "./categoryStyle";

// The server validates the same names (backend/app/core/category_style.py).
// Vitest runs from frontend/.
const python = readFileSync(resolve(process.cwd(), "../backend/app/core/category_style.py"), "utf-8");

/** The quoted names inside `Name = Literal[ ... ]`. */
function literal(name: string): string[] {
  const body = python.match(new RegExp(`${name} = Literal\\[([^\\]]*)\\]`))?.[1];
  if (!body) throw new Error(`${name} not found in category_style.py`);
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

describe("category styles", () => {
  it("offers exactly the colours and icons the server accepts, in the same order", () => {
    expect([...CATEGORY_COLORS]).toEqual(literal("CategoryColor"));
    expect(CATEGORY_ICONS).toEqual(literal("CategoryIcon"));
    expect(CATEGORY_COLORS).toHaveLength(12);
    expect(CATEGORY_ICONS).toHaveLength(46);
  });

  it("shares the server's defaults", () => {
    expect(python).toContain(`DEFAULT_COLOR: CategoryColor = "${DEFAULT_CATEGORY_COLOR}"`);
    expect(python).toContain(`DEFAULT_ICON: CategoryIcon = "${DEFAULT_CATEGORY_ICON}"`);
  });

  it("names every colour and draws every icon", () => {
    for (const c of CATEGORY_COLORS) expect(CATEGORY_COLOR_LABELS[c]).toMatch(/^[A-Z][a-z]+$/);
    for (const i of CATEGORY_ICONS) {
      expect(CATEGORY_ICON_COMPONENTS[i]).toBeDefined();
      expect(categoryIconLabel(i)).toMatch(/^[A-Z0-9]/);
    }
  });

  it("falls back to the defaults for unknown or legacy values", () => {
    expect(categoryColor("#F97316")).toBe("slate");
    expect(categoryColor(undefined)).toBe("slate");
    expect(categoryColor("teal")).toBe("teal");
    expect(categoryIcon("utensils-crossed")).toBe("receipt-text");
    expect(categoryIcon("coffee")).toBe("coffee");
    expect(categoryColorClass("#000")).toBe("text-cat-slate");
    expect(categoryColorVar("plum")).toBe("var(--cat-plum)");
  });
});
