import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CategoryDialog } from "./CategoryDialog";
import { api, ApiError } from "../../services/api";
import type { Category } from "../../types";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const pets: Category = {
  id: "cat-pets",
  name: "Pets",
  slug: "pets",
  color: "brown",
  icon: "paw-print",
  type: "EXPENSE",
  is_budgeted: true,
  is_rollover: true,
  sort_order: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

describe("CategoryDialog", () => {
  it("creates a category at Slate and the receipt by default", async () => {
    const created = { ...pets, id: "cat-new", name: "Hobbies", color: "slate", icon: "receipt-text" } as Category;
    const create = vi.spyOn(api, "createCategory").mockResolvedValue(created);
    const onSaved = vi.fn();
    render(<CategoryDialog open onClose={vi.fn()} onSaved={onSaved} />);

    expect(screen.getByRole("dialog", { name: "Add category" })).toBeDefined();
    const name = screen.getByLabelText("Name");
    expect(document.activeElement).toBe(name);
    expect(screen.getByRole("radio", { name: "Slate" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Receipt text" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.change(name, { target: { value: "  Hobbies " } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        name: "Hobbies",
        color: "slate",
        icon: "receipt-text",
        type: "EXPENSE",
        is_rollover: false,
      })
    );
    expect(onSaved).toHaveBeenCalledWith(created);
  });

  it("edits a category with the chosen colour and icon, without a type field", async () => {
    const update = vi.spyOn(api, "updateCategory").mockResolvedValue({ ...pets, color: "teal", icon: "gift" });
    render(<CategoryDialog open category={pets} onClose={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "Edit category" })).toBeDefined();
    expect(screen.queryByLabelText("Type")).toBeNull();
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Pets");

    fireEvent.click(screen.getByRole("radio", { name: "Teal" }));
    fireEvent.click(screen.getByRole("radio", { name: "Gift" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("cat-pets", {
        name: "Pets",
        color: "teal",
        icon: "gift",
        is_rollover: true,
      })
    );
  });

  it("shows the server's error inline and stays open", async () => {
    const alertSpy = vi.fn();
    vi.stubGlobal("alert", alertSpy);
    vi.spyOn(api, "createCategory").mockRejectedValue(new ApiError("A category with that name already exists.", 409));
    const onSaved = vi.fn();
    render(<CategoryDialog open onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Pets" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn’t save the category. A category with that name already exists."
    );
    expect(alertSpy).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("asks for a name before saving", () => {
    const create = vi.spyOn(api, "createCategory");
    render(<CategoryDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));
    expect(screen.getByRole("alert").textContent).toContain("name");
    expect(create).not.toHaveBeenCalled();
  });

  it("disables Save and says Saving… while the request runs", async () => {
    vi.spyOn(api, "createCategory").mockReturnValue(new Promise(() => {}));
    render(<CategoryDialog open onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Pets" } });
    fireEvent.click(screen.getByRole("button", { name: "Add category" }));
    const saving = (await screen.findByRole("button", { name: "Saving…" })) as HTMLButtonElement;
    expect(saving.disabled).toBe(true);
  });

  it("is a dialog named by its title", () => {
    render(<CategoryDialog open category={pets} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Edit category" })).toBeDefined();
  });

  it("closes on Escape and Cancel", () => {
    const onClose = vi.fn();
    render(<CategoryDialog open onClose={onClose} onSaved={vi.fn()} />);
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
