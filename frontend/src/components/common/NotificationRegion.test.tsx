import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";
import { NotificationRegion, NOTIFICATION_TIMEOUT_MS } from "./NotificationRegion";
import { notify } from "../../services/notifications";

describe("NotificationRegion", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("announces errors assertively and keeps them until dismissed", () => {
    vi.useFakeTimers();
    render(<NotificationRegion />);
    act(() => {
      notify("Couldn't save the budget.", "error");
      notify("Quotes refreshed.", "info");
    });
    expect(screen.getByRole("alert").textContent).toContain("Couldn't save the budget.");
    expect(screen.getByRole("status").textContent).toContain("Quotes refreshed.");

    act(() => {
      vi.advanceTimersByTime(NOTIFICATION_TIMEOUT_MS + 1);
    });
    expect(screen.queryByText("Quotes refreshed.")).toBeNull();
    expect(screen.getByText("Couldn't save the budget.")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss notification" }));
    expect(screen.queryByText("Couldn't save the budget.")).toBeNull();
  });

  it("doesn't dismiss a notice while the pointer is on it", () => {
    vi.useFakeTimers();
    render(<NotificationRegion />);
    act(() => {
      notify("Saved.", "info");
    });
    const notice = screen.getByText("Saved.");
    fireEvent.mouseEnter(notice.closest(".fixed")!);
    act(() => {
      vi.advanceTimersByTime(NOTIFICATION_TIMEOUT_MS * 2);
    });
    expect(screen.getByText("Saved.")).toBeDefined();
    fireEvent.mouseLeave(notice.closest(".fixed")!);
    act(() => {
      vi.advanceTimersByTime(NOTIFICATION_TIMEOUT_MS + 1);
    });
    expect(screen.queryByText("Saved.")).toBeNull();
  });
});
