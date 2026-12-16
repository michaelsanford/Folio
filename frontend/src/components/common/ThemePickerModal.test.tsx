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
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(screen.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("group", { name: "Financial palettes" })).toBeDefined();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(onClose).toHaveBeenCalled();
  });
});
