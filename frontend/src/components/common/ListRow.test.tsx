import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import React from "react";
import { ListRow } from "./ListRow";

const renderRow = (props: React.ComponentProps<typeof ListRow>) =>
  render(
    <ul className="money-stack">
      <ListRow {...props} />
    </ul>
  );

describe("ListRow", () => {
  it("shows what and how much, then the meta joined with a middle dot", () => {
    renderRow({ title: "Metro", amount: -42.5, signed: true, meta: ["2026-11-26", "Visa"] });
    expect(screen.getByText("Metro")).toBeDefined();
    expect(screen.getByText("2026-11-26 · Visa")).toBeDefined();
    expect(document.querySelector(".money")).not.toBeNull();
  });

  it("shows a person as their avatar alone, named for screen readers and as a tooltip", () => {
    renderRow({ title: "Metro", member: { name: "Sarah", color: "#EC4899" } });
    const avatar = screen.getByRole("img", { name: "Sarah" });
    expect(avatar.getAttribute("title")).toBe("Sarah");
    expect(screen.queryByText("Sarah")).toBeNull();
  });

  it("shows the Uncategorized chip for a null category and none when omitted", () => {
    const { unmount } = renderRow({ title: "Metro", category: null });
    expect(document.querySelector("[data-uncategorized]")).not.toBeNull();
    unmount();
    renderRow({ title: "Metro" });
    expect(document.querySelector(".category-chip")).toBeNull();
  });

  it("is one button when it opens something, and plain otherwise", () => {
    const onClick = vi.fn();
    const { unmount } = renderRow({ title: "Metro", onClick, chevron: true });
    fireEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);
    unmount();
    renderRow({ title: "Metro" });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps a leading control outside the row's button", () => {
    renderRow({ title: "Metro", onClick: vi.fn(), leading: <input type="checkbox" aria-label="Select Metro" /> });
    const box = screen.getByRole("checkbox", { name: "Select Metro" });
    expect(box.closest("button")).toBeNull();
  });
});
