import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import React from "react";
import { RulesManagerView } from "./RulesManagerView";
import { api } from "../../services/api";
import { mockViewport } from "../../test/viewport";
import type { Category, Account, CategorizationRule, ClassificationStatus, ClassificationResult } from "../../types";

const mockCategories: Category[] = [
  {
    id: "cat-dining",
    name: "Dining & Coffee",
    slug: "dining",
    color: "olive",
    icon: "coffee",
    type: "EXPENSE",
    is_budgeted: true,
    is_rollover: false,
    sort_order: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "cat-groceries",
    name: "Groceries",
    slug: "groceries",
    color: "green",
    icon: "shopping-cart",
    type: "EXPENSE",
    is_budgeted: true,
    is_rollover: false,
    sort_order: 2,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const mockAccounts: Account[] = [
  {
    id: "acc-1",
    name: "RBC Visa Infinite",
    type: "CREDIT_CARD",
    currency: "CAD",
    current_balance: -450.25,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const mockRules: CategorizationRule[] = [
  {
    id: "rule-1",
    category_id: "cat-dining",
    pattern: "TIM HORTONS",
    pattern_type: "CONTAINS",
    priority: 1,
    normalized_payee_override: "Tim Hortons",
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

const mockStatus: ClassificationStatus = {
  bedrock_enabled: true,
  bedrock_model_id: "amazon.nova-micro-v1:0",
  bedrock_region: "ca-central-1",
  confidence_threshold: 0.75,
  rules_count: 1,
  historical_matches_available: true,
};

const mockEvaluationResult: ClassificationResult = {
  matched: true,
  category_id: "cat-dining",
  category_name: "Dining & Coffee",
  category_color: "olive",
  normalized_payee: "Tim Hortons",
  confidence: 0.95,
  tier: "HEURISTIC",
  reason: "Matched Canadian bilingual dining taxonomy: 'tim hortons' with 95% confidence",
  rule_id: null,
};

describe("RulesManagerView & Auto-Classification Engine", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, "getRules").mockResolvedValue(mockRules);
    vi.spyOn(api.classification, "getStatus").mockResolvedValue(mockStatus);
    vi.spyOn(api.classification, "evaluate").mockResolvedValue(mockEvaluationResult);
    vi.spyOn(api.classification, "autoClassifyUncategorized").mockResolvedValue({
      classified_count: 12,
      remaining_count: 2,
    });
  });

  it("renders Active Rules tab by default and displays configured rules", async () => {
    render(<RulesManagerView categories={mockCategories} accounts={mockAccounts} />);

    expect(screen.getByText("Rules")).toBeDefined();
    expect(screen.getByText("Active rules")).toBeDefined();
    expect(screen.getByText("Classification engine")).toBeDefined();

    await waitFor(() => {
      expect(screen.getAllByText("TIM HORTONS").length).toBeGreaterThan(0);
      expect(screen.getAllByText("Tim Hortons").length).toBeGreaterThan(0);
    });
  });

  it("switches to Classification Engine & Sandbox tab and renders 4-tier status banner", async () => {
    render(<RulesManagerView categories={mockCategories} accounts={mockAccounts} />);

    const sandboxTabButton = screen.getByRole("button", { name: /Classification engine/i });
    fireEvent.click(sandboxTabButton);

    await waitFor(() => {
      expect(screen.getByText("Classification tiers")).toBeDefined();
      expect(screen.getByText("Local rules")).toBeDefined();
      expect(screen.getByText("User history")).toBeDefined();
      expect(screen.getByText("Heuristics")).toBeDefined();
      expect(screen.getByText("AI model")).toBeDefined();
      expect(screen.getByText("Enabled")).toBeDefined();
    });
  });

  it("evaluates live transaction in Sandbox and renders full classification diagnostic card", async () => {
    render(<RulesManagerView categories={mockCategories} accounts={mockAccounts} />);

    // Switch to Sandbox
    fireEvent.click(screen.getByRole("button", { name: /Classification engine/i }));

    await waitFor(() => {
      expect(screen.getByText("Classifier sandbox")).toBeDefined();
    });

    const payeeInput = screen.getByPlaceholderText(/TIM HORTONS/i);
    fireEvent.change(payeeInput, { target: { value: "TIM HORTONS #4921 TORONTO ON" } });

    const classifyBtn = screen.getByRole("button", { name: /Classify/i });
    fireEvent.click(classifyBtn);

    await waitFor(() => {
      expect(api.classification.evaluate).toHaveBeenCalledWith(
        expect.objectContaining({
          raw_payee: "TIM HORTONS #4921 TORONTO ON",
          enable_bedrock: true,
        })
      );
    });

    // Check results card
    await waitFor(() => {
      expect(screen.getByText("Result")).toBeDefined();
      expect(screen.getByText("Dining & Coffee")).toBeDefined();
      expect(screen.getAllByText("Heuristics").length).toBeGreaterThan(1);
      expect(screen.getByText("95%")).toBeDefined();
      expect(screen.getByText("High confidence")).toBeDefined();
      expect(screen.getByText("Reason")).toBeDefined();
      expect(
        screen.getByText(/Matched Canadian bilingual dining taxonomy/i)
      ).toBeDefined();
    });
  });

  it("runs batch auto-classification of uncategorized transactions", async () => {
    const onDataModified = vi.fn();
    render(
      <RulesManagerView
        categories={mockCategories}
        accounts={mockAccounts}
        onDataModified={onDataModified}
      />
    );

    // Switch to Sandbox tab
    fireEvent.click(screen.getByRole("button", { name: /Classification engine/i }));

    await waitFor(() => {
      expect(screen.getByText("Classify uncategorized transactions")).toBeDefined();
    });

    // Slider check
    const slider = screen.getByLabelText(/Minimum confidence/i);
    expect(slider).toBeDefined();
    fireEvent.change(slider, { target: { value: "0.80" } });

    // Run batch auto-classify button
    const runBtn = screen.getByRole("button", { name: /Run auto-classification/i });
    fireEvent.click(runBtn);

    await waitFor(() => {
      expect(api.classification.autoClassifyUncategorized).toHaveBeenCalledWith(
        expect.objectContaining({
          min_confidence: 0.8,
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText("Auto-classification complete")).toBeDefined();
      expect(
        screen.getByText("12 transactions classified, 2 remaining uncategorized")
      ).toBeDefined();
      expect(onDataModified).toHaveBeenCalled();
    });
  });

  it("keeps phone rule rows read-only and deletes from the sheet after confirming", async () => {
    const del = vi.spyOn(api, "deleteRule").mockResolvedValue(undefined as never);
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    mockViewport("phone");
    render(<RulesManagerView categories={mockCategories} accounts={mockAccounts} />);

    const row = await screen.findByRole("button", { name: "Rule TIM HORTONS, details and actions" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(row.querySelector("button")).toBeNull();

    fireEvent.click(row);
    const sheet = screen.getByRole("dialog", { name: "TIM HORTONS" });
    expect(within(sheet).getByText("Tim Hortons")).toBeDefined();
    fireEvent.click(within(sheet).getByRole("button", { name: "Delete rule" }));
    expect(confirm).toHaveBeenCalled();
    await waitFor(() => expect(del).toHaveBeenCalledWith("rule-1"));
    vi.unstubAllGlobals();
  });

  it("mounts only the table on a desktop, and says loading before the rules arrive", async () => {
    mockViewport("desktop");
    render(<RulesManagerView categories={mockCategories} accounts={mockAccounts} />);
    expect(screen.queryByText("No rules yet")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("Loading rules");

    const table = await screen.findByRole("table");
    await within(table).findByText("TIM HORTONS");
    expect(screen.queryByRole("button", { name: /details and actions/ })).toBeNull();
    vi.unstubAllGlobals();
  });

  it("shows rule categories as chips and picks the new rule's category from a picker", async () => {
    const create = vi.spyOn(api, "createRule").mockResolvedValue(mockRules[0]);
    render(<RulesManagerView categories={mockCategories} accounts={mockAccounts} />);

    await waitFor(() => expect(document.querySelectorAll(".category-chip").length).toBeGreaterThan(0));
    expect(screen.getAllByText("Dining & Coffee").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /New rule/i }));
    fireEvent.change(screen.getByLabelText(/Pattern/i), { target: { value: "LOBLAWS" } });
    const picker = screen.getByRole("button", { name: /Category/i, expanded: false });
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("option", { name: /Groceries/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save rule" }));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ pattern: "LOBLAWS", category_id: "cat-groceries" })),
    );
  });

  it("draws long rule lists 200 at a time with a Show more button", async () => {
    mockViewport("desktop");
    const many: CategorizationRule[] = Array.from({ length: 450 }, (_, n) => ({
      ...mockRules[0],
      id: `rule-${n}`,
      pattern: `PATTERN ${n}`,
      priority: n,
    }));
    vi.spyOn(api, "getRules").mockResolvedValue(many);
    render(<RulesManagerView categories={mockCategories} accounts={mockAccounts} />);

    const table = await screen.findByRole("table");
    await within(table).findByText("PATTERN 0");
    expect(within(table).getAllByRole("row")).toHaveLength(201); // header + 200
    expect(screen.getByText("Showing 200 of 450 rules")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(within(table).getAllByRole("row")).toHaveLength(401);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(within(table).getAllByRole("row")).toHaveLength(451);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    vi.unstubAllGlobals();
  });
});
