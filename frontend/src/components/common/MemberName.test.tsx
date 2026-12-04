import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemberAvatar, MemberName, memberInitials } from "./MemberName";
import { contrastRatio } from "../../theme/contrast";

afterEach(cleanup);

// The eight member colours (MEMBER_COLORS in backend/app/api/household.py, PRESET_MEMBER_COLORS in HouseholdModal).
const MEMBER_COLOURS = ["#3B82F6", "#10B981", "#8B5CF6", "#F59E0B", "#EC4899", "#06B6D4", "#F97316", "#64748B"];

const rgbToHex = (rgb: string) =>
  "#" +
  rgb
    .match(/\d+/g)!
    .slice(0, 3)
    .map((n) => Number(n).toString(16).padStart(2, "0"))
    .join("");
const toHex = (c: string) => (c.startsWith("#") ? c : rgbToHex(c));

describe("memberInitials", () => {
  it("uses one letter below 28px and two from 28px", () => {
    expect(memberInitials("Sarah Tremblay", 20)).toBe("S");
    expect(memberInitials("Sarah Tremblay", 28)).toBe("ST");
    expect(memberInitials("Michael", 32)).toBe("MI");
    expect(memberInitials("  ", 32)).toBe("?");
  });
});

describe("MemberAvatar", () => {
  it.each(MEMBER_COLOURS)("puts initials on %s with ink reaching 4.5:1", (colour) => {
    const { container } = render(<MemberAvatar member={{ name: "Sarah", color: colour }} size={28} />);
    const el = container.querySelector<HTMLElement>("[data-initials]")!;
    const ratio = contrastRatio(toHex(el.style.color), toHex(el.style.backgroundColor));
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  it("falls back to the accent tint for a colour that isn't hex", () => {
    const { container } = render(<MemberAvatar member={{ name: "Sam", color: "teal" }} />);
    expect(container.querySelector("[data-initials]")!.className).toContain("bg-accent-subtle");
  });

  it("is decorative beside a name and labelled when alone", () => {
    const decorative = render(<MemberName member={{ name: "Sarah", color: "#10B981" }} />);
    expect(decorative.container.querySelector("[data-initials]")!.getAttribute("aria-hidden")).toBe("true");
    expect(decorative.container.textContent).toBe("SSarah");
    cleanup();
    const alone = render(<MemberAvatar member={{ name: "Sarah", color: "#10B981" }} label="Sarah" />);
    const el = alone.container.querySelector("[data-initials]")!;
    expect(el.getAttribute("role")).toBe("img");
    expect(el.getAttribute("aria-label")).toBe("Sarah");
    expect(el.getAttribute("title")).toBe("Sarah");
  });
});
