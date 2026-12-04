import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Picker, optionText, type PickerOption } from "./Picker";

afterEach(cleanup);

const OPTIONS: PickerOption[] = [
  { value: "", category: null },
  { value: "groceries", category: { name: "Groceries", color: "olive", icon: "shopping-cart" } },
  { value: "gas", category: { name: "Gas and fuel", color: "blue", icon: "fuel" } },
  { value: "gifts", category: { name: "Gifts", color: "plum", icon: "gift" } },
  { value: "pets", category: { name: "Pets and vet", color: "brown", icon: "paw-print" } },
];

function Harness({ onChange = vi.fn(), initial = "groceries" }: { onChange?: (v: string) => void; initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <Picker
      label="Category"
      options={OPTIONS}
      value={value}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

const button = () => screen.getByRole("button");
const listbox = () => screen.getByRole("listbox");
const activeText = () => {
  const id = listbox().getAttribute("aria-activedescendant")!;
  return document.getElementById(id)!.textContent;
};

describe("Picker", () => {
  it("is a button that announces a listbox and is named by its label and value", () => {
    render(<Harness />);
    const b = button();
    expect(b.getAttribute("aria-haspopup")).toBe("listbox");
    expect(b.getAttribute("aria-expanded")).toBe("false");
    const labelledBy = b.getAttribute("aria-labelledby")!.split(" ");
    expect(document.getElementById(labelledBy[0])!.textContent).toBe("Category");
    expect(b.textContent).toContain("Groceries");
  });

  it("opens on Down and Up, focusing the list on the chosen option", () => {
    render(<Harness />);
    fireEvent.keyDown(button(), { key: "ArrowDown" });
    expect(button().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(listbox());
    expect(activeText()).toBe("Groceries");
    fireEvent.keyDown(listbox(), { key: "Escape" });
    fireEvent.keyDown(button(), { key: "ArrowUp" });
    expect(screen.queryByRole("listbox")).not.toBeNull();
  });

  it("moves with the arrows and jumps with Home and End", () => {
    render(<Harness />);
    fireEvent.keyDown(button(), { key: "ArrowDown" });
    fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    expect(activeText()).toBe("Gas and fuel");
    fireEvent.keyDown(listbox(), { key: "ArrowUp" });
    fireEvent.keyDown(listbox(), { key: "ArrowUp" });
    expect(activeText()).toBe("Uncategorized");
    fireEvent.keyDown(listbox(), { key: "ArrowUp" });
    expect(activeText()).toBe("Uncategorized");
    fireEvent.keyDown(listbox(), { key: "End" });
    expect(activeText()).toBe("Pets and vet");
    fireEvent.keyDown(listbox(), { key: "Home" });
    expect(activeText()).toBe("Uncategorized");
  });

  it("jumps to a name as you type, and cycles on a repeated letter", () => {
    render(<Harness />);
    fireEvent.keyDown(button(), { key: "ArrowDown" });
    fireEvent.keyDown(listbox(), { key: "p" });
    expect(activeText()).toBe("Pets and vet");
    fireEvent.keyDown(listbox(), { key: "Home" });
    fireEvent.keyDown(listbox(), { key: "g" });
    expect(activeText()).toBe("Groceries");
    fireEvent.keyDown(listbox(), { key: "g" });
    expect(activeText()).toBe("Gas and fuel");
    fireEvent.keyDown(listbox(), { key: "g" });
    expect(activeText()).toBe("Gifts");
  });

  it("chooses with Enter, closes and returns focus to the button", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.keyDown(button(), { key: "ArrowDown" });
    fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    fireEvent.keyDown(listbox(), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("gas");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(button());
    expect(button().textContent).toContain("Gas and fuel");
  });

  it("chooses with Space", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.keyDown(button(), { key: "ArrowDown" });
    fireEvent.keyDown(listbox(), { key: "End" });
    fireEvent.keyDown(listbox(), { key: " " });
    expect(onChange).toHaveBeenCalledWith("pets");
  });

  it("closes on Escape without changing the value and returns focus", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.keyDown(button(), { key: "ArrowDown" });
    fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    fireEvent.keyDown(listbox(), { key: "Escape" });
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it("marks the chosen option selected (with a check) and the rest not", () => {
    render(<Harness />);
    fireEvent.click(button());
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(5);
    expect(options[1].getAttribute("aria-selected")).toBe("true");
    expect(options[0].getAttribute("aria-selected")).toBe("false");
    expect(options[1].querySelector("svg.invisible")).toBeNull();
    expect(options[0].querySelector("svg.invisible")).not.toBeNull();
  });

  it("shows Uncategorized as the dashed warning chip", () => {
    render(<Harness initial="" />);
    expect(button().querySelector("[data-uncategorized]")).not.toBeNull();
  });

  it("chooses with a click", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(button());
    fireEvent.click(screen.getByRole("option", { name: /Gifts/ }));
    expect(onChange).toHaveBeenCalledWith("gifts");
  });

  it("names an inline picker by its aria-label", () => {
    render(<Picker variant="inline" ariaLabel="Category for Metro" options={OPTIONS} value="groceries" />);
    expect(screen.getByRole("button", { name: "Category for Metro" })).toBeDefined();
  });

  it("does not open when disabled", () => {
    render(<Picker label="Member" options={OPTIONS} value="gas" disabled />);
    fireEvent.keyDown(button(), { key: "ArrowDown" });
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("reads members and plain options by name", () => {
    expect(optionText({ value: "m1", member: { name: "Sarah", color: "#2e9d6a" } })).toBe("Sarah");
    expect(optionText({ value: "x", label: "Joint or unassigned" })).toBe("Joint or unassigned");
  });
});
