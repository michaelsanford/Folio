import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import React from "react";
import { FilterChips, ToggleChip } from "./FilterChips";

const options = [
  { id: "person", label: "Person" },
  { id: "category", label: "Category" },
  { id: "notes", label: "Notes", count: 3 },
];

describe("FilterChips", () => {
  it("picks one view in single mode, with no check or plus marks", () => {
    const onChange = vi.fn();
    render(<FilterChips label="View" options={options} value="category" onChange={onChange} />);
    const group = screen.getByRole("group", { name: "View" });
    const chips = within(group).getAllByRole("button");
    expect(chips.map((c) => c.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    expect(group.querySelector("svg")).toBeNull();
    fireEvent.click(chips[0]);
    expect(onChange).toHaveBeenCalledWith("person");
  });

  it("toggles several on in multiple mode, keeping the options' order", () => {
    const onChange = vi.fn();
    render(<FilterChips multiple label="Show columns" prefix="Show" options={options} value={["notes"]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /Person/ }));
    expect(onChange).toHaveBeenLastCalledWith(["person", "notes"]);
    fireEvent.click(screen.getByRole("button", { name: /Notes/ }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it("marks state with an icon on every chip, not only the fill, and shows counts", () => {
    render(<FilterChips multiple label="Show columns" options={options} value={["person"]} onChange={vi.fn()} />);
    for (const chip of screen.getAllByRole("button")) expect(chip.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("button", { name: /Notes/ }).textContent).toContain("3");
  });

  it("keeps the visible prefix out of the group's spoken name", () => {
    render(<FilterChips multiple label="Show columns" prefix="Show" options={options} value={[]} onChange={vi.fn()} />);
    expect(screen.getByText("Show").getAttribute("aria-hidden")).toBe("true");
  });
});

describe("ToggleChip", () => {
  it("is a pressed or unpressed button that flips on click", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ToggleChip pressed={false} onChange={onChange}>Bulk edit</ToggleChip>);
    const chip = screen.getByRole("button", { name: "Bulk edit" });
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip);
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<ToggleChip pressed onChange={onChange}>Bulk edit</ToggleChip>);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(chip.querySelector("svg")).not.toBeNull();
  });
});
