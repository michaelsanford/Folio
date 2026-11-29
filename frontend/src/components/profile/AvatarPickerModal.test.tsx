import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AvatarPickerModal } from "./AvatarPickerModal";
import { getAvatarPref, setAvatarPref } from "../../utils/avatarPref";

describe("AvatarPickerModal", () => {
  beforeEach(() => {
    localStorage.clear();
    setAvatarPref(null);
  });

  it("starts on a card stack from your email when nothing is saved", () => {
    render(<AvatarPickerModal isOpen onClose={() => {}} />);
    expect(screen.getByRole("tab", { name: "Cards" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "From your email" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("saves a chosen glyph and tint", () => {
    const onClose = vi.fn();
    render(<AvatarPickerModal isOpen onClose={onClose} />);
    fireEvent.click(screen.getByRole("tab", { name: "Glyphs" }));
    fireEvent.click(screen.getByRole("button", { name: "Piggy bank" }));
    fireEvent.click(screen.getByRole("button", { name: "Amber" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(getAvatarPref()).toEqual({ style: "glyph", glyph: "PiggyBank", tint: 5 });
    expect(onClose).toHaveBeenCalled();
  });

  it("rolls new random candles and saves the one picked", () => {
    render(<AvatarPickerModal isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Candles" }));
    const first = screen.getByRole("button", { name: "Random 1" }).innerHTML;
    fireEvent.click(screen.getByRole("button", { name: "Roll" }));
    expect(screen.getByRole("button", { name: "Random 1" }).innerHTML).not.toBe(first);
    fireEvent.click(screen.getByRole("button", { name: "Random 3" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const saved = getAvatarPref();
    expect(saved?.style).toBe("candles");
    expect(saved?.seed).toMatch(/^[a-z0-9]{1,16}$/);
  });

  it("goes back to the email version", () => {
    setAvatarPref({ style: "guilloche", seed: "abc" });
    render(<AvatarPickerModal isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Use my email" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(getAvatarPref()).toEqual({ style: "guilloche" });
  });

  it("leaves the saved avatar alone on Cancel", () => {
    setAvatarPref({ style: "cards", seed: "zzz" });
    render(<AvatarPickerModal isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Glyphs" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(getAvatarPref()).toEqual({ style: "cards", seed: "zzz" });
  });

  it("labels every emblem and tint", () => {
    render(<AvatarPickerModal isOpen onClose={() => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Glyphs" }));
    const dialog = screen.getByRole("dialog");
    for (const b of within(dialog).getAllByRole("button")) {
      expect(b.getAttribute("aria-label") || b.textContent?.trim()).toBeTruthy();
    }
  });
});
