import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { InfoTip } from "./InfoTip";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("InfoTip", () => {
  const defaultProps = {
    label: "CRA registered account rules",
    title: "Registered accounts",
    description: "Registered accounts are held individually.",
    href: "https://www.canada.ca/en/services/taxes/savings-and-pension-plans.html",
    linkLabel: "CRA registered plans (Canada.ca)",
  };

  it("is closed by default and opens on click with description and new-tab link", () => {
    render(<InfoTip {...defaultProps} />);

    const trigger = screen.getByRole("button", { name: "CRA registered account rules" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(defaultProps.description)).toBeNull();

    fireEvent.click(trigger);

    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const dialog = screen.getByRole("dialog", { name: "Registered accounts" });
    expect(dialog.textContent).toContain(defaultProps.description);

    const link = screen.getByRole("link", { name: /CRA registered plans/i }) as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe(defaultProps.href);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");

    fireEvent.click(trigger);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens on hover, stays open when moving into the popover, and closes after leaving both", () => {
    vi.useFakeTimers();
    render(<InfoTip {...defaultProps} />);

    const trigger = screen.getByRole("button", { name: "CRA registered account rules" });
    fireEvent.mouseEnter(trigger);
    expect(screen.getByRole("dialog")).toBeDefined();

    fireEvent.mouseLeave(trigger);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    const dialog = screen.getByRole("dialog");
    fireEvent.mouseEnter(dialog);

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(screen.getByRole("dialog")).toBeDefined();

    fireEvent.mouseLeave(dialog);
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes on Escape and returns focus to the trigger button", () => {
    render(<InfoTip {...defaultProps} />);

    const trigger = screen.getByRole("button", { name: "CRA registered account rules" });
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeDefined();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on outside mousedown", () => {
    render(
      <div>
        <InfoTip {...defaultProps} />
        <button type="button">Outside</button>
      </div>
    );

    fireEvent.click(screen.getByRole("button", { name: "CRA registered account rules" }));
    expect(screen.getByRole("dialog")).toBeDefined();

    fireEvent.mouseDown(screen.getByRole("button", { name: "Outside" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("applies negative tone styling to the trigger button", () => {
    render(<InfoTip {...defaultProps} tone="negative" />);
    const trigger = screen.getByRole("button", { name: "CRA registered account rules" });
    expect(trigger.className).toContain("text-negative");
  });
});

describe("InfoTip keyboard", () => {
  it("is a button that toggles open and closed, and Escape closes it", () => {
    render(<InfoTip label="About fees" description="Fees explained." />);
    const button = screen.getByRole("button", { name: "About fees" });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Fees explained.")).toBeDefined();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Fees explained.")).toBeNull();
  });
});
