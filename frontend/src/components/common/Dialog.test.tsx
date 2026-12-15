import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React, { useState } from "react";
import { Dialog } from "./Dialog";

const Harness: React.FC<{ confirmClose?: () => boolean; dismissOnBackdrop?: boolean }> = (props) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Edit goal
      </button>
      {open && (
        <Dialog title="Edit goal" description="Change the target" onClose={() => setOpen(false)} {...props}>
          <label htmlFor="goal-name">Name</label>
          <input id="goal-name" />
        </Dialog>
      )}
    </>
  );
};

const open = () => {
  const opener = screen.getByRole("button", { name: "Edit goal" });
  opener.focus();
  fireEvent.click(opener);
  return opener;
};

describe("Dialog", () => {
  it("is a modal dialog named by its title and described by its description", () => {
    render(<Harness />);
    open();
    const dialog = screen.getByRole("dialog", { name: "Edit goal" });
    expect(dialog.tagName).toBe("DIALOG");
    expect((dialog as HTMLDialogElement).open).toBe(true);
    expect(dialog.getAttribute("aria-describedby")).toBe(screen.getByText("Change the target").id);
  });

  it("focuses the first field, and gives focus back to the opener on close", () => {
    render(<Harness />);
    const opener = open();
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("closes on Escape (the dialog's cancel event)", () => {
    render(<Harness />);
    open();
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("closes on a backdrop click unless told not to, but never on a click inside", () => {
    const { unmount } = render(<Harness />);
    open();
    fireEvent.click(screen.getByLabelText("Name"));
    expect(screen.getByRole("dialog")).toBeDefined();
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
    unmount();

    render(<Harness dismissOnBackdrop={false} />);
    open();
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeDefined();
  });

  it("stays open when confirmClose says no", () => {
    const confirmClose = vi.fn(() => false);
    render(<Harness confirmClose={confirmClose} />);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(confirmClose).toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeDefined();
  });
});
