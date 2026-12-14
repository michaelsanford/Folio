import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import {
  FADE_OUT_MS,
  FAST_LOAD_BYPASS_MS,
  RETURNING_SPLASH_DELAY_MS,
  StartupSplash,
  TOP_OUT_HOLD_MS,
  WAKING_DELAY_MS,
  WAKING_MESSAGE,
} from "./StartupSplash";

function mockReducedMotion(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)" ? matches : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe("StartupSplash", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockReducedMotion(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders immediately when delayShowMs is 0 and reveals waking text after 1500ms", async () => {
    render(<StartupSplash />);

    expect(screen.getByTestId("startup-splash")).toBeDefined();
    expect(screen.getByAltText("Folio")).toBeDefined();
    expect(screen.queryByText(WAKING_MESSAGE)).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WAKING_DELAY_MS + 100);
    });
    expect(screen.getByText(WAKING_MESSAGE)).toBeDefined();
  });

  it("skips rendering and notifies exit immediately when a delayed load finishes before delayShowMs", async () => {
    const onExited = vi.fn();
    const { rerender } = render(<StartupSplash delayShowMs={RETURNING_SPLASH_DELAY_MS} onExited={onExited} />);

    expect(screen.queryByTestId("startup-splash")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    rerender(<StartupSplash ready delayShowMs={RETURNING_SPLASH_DELAY_MS} onExited={onExited} />);

    expect(screen.queryByTestId("startup-splash")).toBeNull();
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("reveals after delayShowMs on slow returning loads and reveals waking text 1500ms later", async () => {
    render(<StartupSplash delayShowMs={RETURNING_SPLASH_DELAY_MS} />);

    expect(screen.queryByTestId("startup-splash")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RETURNING_SPLASH_DELAY_MS + 20);
    });
    expect(screen.getByTestId("startup-splash")).toBeDefined();
    expect(screen.queryByText(WAKING_MESSAGE)).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(WAKING_DELAY_MS + 50);
    });
    expect(screen.getByText(WAKING_MESSAGE)).toBeDefined();
  });

  it("performs fast-load bypass when ready before FAST_LOAD_BYPASS_MS", async () => {
    const onExited = vi.fn();
    const { rerender } = render(<StartupSplash onExited={onExited} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    rerender(<StartupSplash ready onExited={onExited} />);

    const splash = screen.getByTestId("startup-splash");
    expect(splash.getAttribute("data-phase")).toBe("fading");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FADE_OUT_MS + 20);
    });
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("tops out, holds, and fades out after a cold start", async () => {
    const onExited = vi.fn();
    const { rerender } = render(<StartupSplash onExited={onExited} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FAST_LOAD_BYPASS_MS + 300);
    });
    rerender(<StartupSplash ready onExited={onExited} />);

    const splash = screen.getByTestId("startup-splash");
    expect(splash.getAttribute("data-topped-out")).toBe("true");
    expect(splash.getAttribute("data-phase")).toBe("topping-out");
    expect(onExited).not.toHaveBeenCalled();

    // Advance enough frames for the two 240ms top-out segments + hold + fade-out
    await act(async () => {
      await vi.advanceTimersByTimeAsync(240 * 2 + TOP_OUT_HOLD_MS + FADE_OUT_MS + 200);
    });
    expect(onExited).toHaveBeenCalledTimes(1);
  });

  it("displays unreachable alert with retry button and resumes waking on retry", () => {
    const onRetry = vi.fn();
    const { rerender } = render(<StartupSplash unreachable onRetry={onRetry} />);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Folio isn’t responding.");
    expect(screen.getByTestId("startup-splash").getAttribute("data-unreachable")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<StartupSplash unreachable={false} onRetry={onRetry} />);
    expect(screen.getByTestId("startup-splash").getAttribute("data-unreachable")).toBe("false");
  });

  it("honors prefers-reduced-motion and completes exit cleanly", async () => {
    mockReducedMotion(true);
    const onExited = vi.fn();
    const { rerender } = render(<StartupSplash onExited={onExited} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(FAST_LOAD_BYPASS_MS + 50);
    });
    rerender(<StartupSplash ready onExited={onExited} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(onExited).toHaveBeenCalledTimes(1);
  });
});
