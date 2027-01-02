import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider } from "../../context/ThemeContext";
import { ThemePickerModal } from "./ThemePickerModal";

afterEach(cleanup);

describe("ThemePickerModal", () => {
  it("is a dialog whose choices are labelled groups of pressed/unpressed buttons", () => {
    const onClose = vi.fn();
    render(
      <ThemeProvider>
        <ThemePickerModal isOpen onClose={onClose} />
      </ThemeProvider>,
    );
    const dialog = screen.getByRole("dialog", { name: "Appearance" });
    expect(dialog.tagName).toBe("DIALOG");
    const modeGroup = screen.getByRole("group", { name: "Colour mode" });
    const buttons = Array.from(modeGroup.querySelectorAll("button"));
    expect(buttons).toHaveLength(3);
    expect(buttons.every((b) => b.getAttribute("aria-pressed") !== null)).toBe(true);
    expect(buttons.filter((b) => b.getAttribute("aria-pressed") === "true")).toHaveLength(1);
    // Opening focuses the active Colour mode button (System by default), not the number-format select at the bottom.
    const initialActiveMode = buttons.find((b) => b.getAttribute("aria-pressed") === "true");
    expect(initialActiveMode?.textContent).toContain("System");
    expect(document.activeElement).toBe(initialActiveMode);
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(screen.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Saved to your profile across devices")).toBeDefined();
    expect(screen.queryByText("Saved on this device")).toBeNull();

    const typeGroup = screen.getByRole("group", { name: "Type style" });
    const typeButtons = Array.from(typeGroup.querySelectorAll("button"));
    expect(typeButtons.map((b) => b.textContent?.trim())).toEqual(["Friendly", "Broadsheet", "Terminal"]);
    expect(typeGroup.textContent).not.toContain("Net worth");

    // Section order: Colour mode, Type style, Colour themes, Numbers and currency, Navigation.
    const headings = Array.from(dialog.querySelectorAll("h3")).map((h) => h.textContent?.trim());
    expect(headings).toEqual([
      "Colour mode",
      "Type style",
      "Colour themes",
      "Numbers and currency",
      "Navigation",
    ]);

    const themesGroup = screen.getByRole("group", { name: "Colour themes" });
    expect(themesGroup.querySelectorAll("button")).toHaveLength(15);
    expect(screen.queryByRole("group", { name: "Financial palettes" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Developer themes" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Accessibility" })).toBeNull();

    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalled();
  });
});
