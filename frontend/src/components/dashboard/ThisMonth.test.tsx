import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import type { CashFlowSummary, PreviousCashFlow } from "../../types";
import { ThisMonth } from "./ThisMonth";

const previous: PreviousCashFlow = {
  start: "2026-11-01",
  end: "2026-11-25",
  has_records: true,
  total_income: 4_000,
  total_expenses: 2_000,
  net_savings: 2_000,
};
const flow = (extra: Partial<CashFlowSummary> = {}): CashFlowSummary => ({
  total_income: 4_400,
  total_expenses: 2_500,
  net_savings: 1_900,
  savings_rate: 43.2,
  previous,
  ...extra,
});

describe("ThisMonth", () => {
  it("says how each figure moved, in words and in colour", () => {
    render(<ThisMonth cashFlow={flow()} />);
    const income = screen.getByRole("button", { name: "Income up $400 (10%) vs Nov 1–25 , better" });
    const expenses = screen.getByRole("button", { name: "Expenses up $500 (25%) vs Nov 1–25 , worse" });
    const savings = screen.getByRole("button", { name: "Net savings down $100 vs Nov 1–25 , worse" });
    expect(income.textContent).toContain("▲");
    expect(income.querySelector(".text-positive")).not.toBeNull();
    // Spending more points up, but is not good news.
    expect(expenses.textContent).toContain("▲");
    expect(expenses.querySelector(".text-negative")).not.toBeNull();
    expect(savings.textContent).toContain("▼");
    expect(savings.textContent).not.toContain("%");
  });

  it("shows both amounts on request", () => {
    render(<ThisMonth cashFlow={flow()} />);
    const line = screen.getByRole("button", { name: /^Income/ });
    const details = document.getElementById(line.getAttribute("aria-controls")!)!;
    expect(line.getAttribute("aria-expanded")).toBe("false");
    expect(details.hidden).toBe(true);
    fireEvent.click(line);
    expect(line.getAttribute("aria-expanded")).toBe("true");
    expect(details.hidden).toBe(false);
    expect(within(details).getByText("This month so far").parentElement!.textContent).toContain("$4,400.00");
    expect(within(details).getByText("Nov 1–25").parentElement!.textContent).toContain("$4,000.00");
  });

  it("says when nothing changed", () => {
    render(<ThisMonth cashFlow={flow({ total_income: 4_000.2 })} />);
    const line = screen.getByRole("button", { name: /^Income/ });
    expect(line.textContent).toContain("No change");
    expect(line.textContent).not.toMatch(/[▲▼]|better|worse/);
  });

  it("has nothing to compare with after an empty month", () => {
    render(<ThisMonth cashFlow={flow({ previous: { ...previous, has_records: false } })} />);
    expect(screen.getAllByText("Nothing to compare yet")).toHaveLength(3);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([null, undefined])("shows the figures alone when the server sends no earlier period (%s)", (none) => {
    render(<ThisMonth cashFlow={flow({ previous: none })} />);
    expect(screen.getByText("43.2% of income")).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/compare/)).toBeNull();
  });
});
