import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { CategoryStylePicker, radioGroupIndex, type CategoryStyle } from "./CategoryStylePicker";
import { CategoryChip } from "./CategoryChip";
import { CATEGORY_COLORS, CATEGORY_ICONS } from "../../constants/categoryStyle";

afterEach(cleanup);

function Harness() {
  const [style, setStyle] = useState<CategoryStyle>({ color: "slate", icon: "receipt-text" });
  return <CategoryStylePicker name="Groceries" color={style.color} icon={style.icon} onChange={setStyle} />;
}

describe("CategoryStylePicker", () => {
  it("offers twelve colours and 46 icons as radio groups, each named", () => {
    render(<Harness />);
    const colours = within(screen.getByRole("radiogroup", { name: "Colour" })).getAllByRole("radio");
    const icons = within(screen.getByRole("radiogroup", { name: "Icon" })).getAllByRole("radio");
    expect(colours).toHaveLength(CATEGORY_COLORS.length);
    expect(colours).toHaveLength(12);
    expect(icons).toHaveLength(CATEGORY_ICONS.length);
    expect(icons).toHaveLength(46);
    for (const r of [...colours, ...icons]) {
      expect(r.getAttribute("aria-label")).toBeTruthy();
      expect(r.getAttribute("title")).toBe(r.getAttribute("aria-label"));
    }
  });

  it("starts at slate and the receipt, with one tab stop per group", () => {
    render(<Harness />);
    expect(screen.getByRole("radio", { name: "Slate" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Receipt text" }).getAttribute("aria-checked")).toBe("true");
    const colours = within(screen.getByRole("radiogroup", { name: "Colour" })).getAllByRole("radio");
    expect(colours.filter((r) => r.tabIndex === 0)).toHaveLength(1);
  });

  it("moves and selects with the arrows, wrapping, and jumps with Home and End", () => {
    render(<Harness />);
    const slate = screen.getByRole("radio", { name: "Slate" });
    fireEvent.keyDown(slate, { key: "ArrowRight" });
    const green = screen.getByRole("radio", { name: "Green" });
    expect(green.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(green);
    fireEvent.keyDown(green, { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: "Slate" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(screen.getByRole("radio", { name: "Green" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("radio", { name: "Slate" }).getAttribute("aria-checked")).toBe("true");
  });

  it("previews the chip with the chosen icon", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("radio", { name: "Paw print" }));
    expect(screen.getByRole("radio", { name: "Paw print" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Groceries")).toBeDefined();
  });

  it("computes radio-group indices", () => {
    expect(radioGroupIndex("ArrowDown", 11, 12)).toBe(0);
    expect(radioGroupIndex("ArrowUp", 0, 12)).toBe(11);
    expect(radioGroupIndex("End", 3, 12)).toBe(11);
    expect(radioGroupIndex("a", 3, 12)).toBeNull();
  });
});

describe("CategoryChip", () => {
  it("colours only the icon, never the name", () => {
    const { container } = render(<CategoryChip category={{ name: "Pets", color: "brown", icon: "paw-print" }} />);
    expect(container.querySelector("svg")!.getAttribute("class")).toContain("text-cat-brown");
    expect(container.querySelector(".category-chip")!.className).toContain("text-main");
  });

  it("falls back to slate and the receipt for unknown styles", () => {
    const { container } = render(<CategoryChip category={{ name: "Legacy", color: "#6366F1", icon: "tag" }} />);
    expect(container.querySelector("svg")!.getAttribute("class")).toContain("text-cat-slate");
  });

  it("shows Uncategorized as a fixed dashed warning state", () => {
    const { container } = render(<CategoryChip category={null} />);
    const chip = container.querySelector(".category-chip")!;
    expect(chip.textContent).toBe("Uncategorized");
    expect(chip.className).toContain("border-dashed");
    expect(chip.className).toContain("text-warning");
  });
});
