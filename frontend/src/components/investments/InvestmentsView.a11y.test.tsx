import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { InvestmentsView } from "./InvestmentsView";
import { ThemeProvider } from "../../context/ThemeContext";
import { ApiError, api } from "../../services/api";
import type { Account, HoldingValuation, PerformanceResponse } from "../../types";

vi.mock("../common/LazyChart", () => ({
  LazyChart: ({ ariaLabel }: { ariaLabel: string }) => <div data-testid="mock-chart" aria-label={ariaLabel} role="img" />,
}));

const account: Account = {
  id: "acc-1",
  name: "Michael's TFSA",
  type: "TFSA",
  currency: "CAD",
  current_balance: 0,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const holding = (symbol: string, market_value: number): HoldingValuation => ({
  holding_id: symbol,
  security_id: symbol,
  symbol,
  asset_class: "ETF",
  quantity: "10",
  cost_basis: market_value,
  market_value,
  unrealized_gain: 0,
  unrealized_gain_pct: 0,
  price: 1,
  price_as_of: "2026-10-25",
  is_priced: true,
});

const base: PerformanceResponse = {
  account_id: "acc-1",
  as_of: "2026-10-25",
  market_value: 10000,
  cost_basis: 10000,
  unrealized_gain: 0,
  contributions: 10000,
  withdrawals: 0,
  net_invested: 10000,
  market_growth: 0,
  holdings: [holding("VFV.TO", 4800), holding("XEQT.TO", 4000), holding("CASH.TO", 1200)],
  returns: {},
  unpriced_holdings: [],
};

const renderView = () =>
  render(
    <ThemeProvider defaultTheme="folio-emerald" defaultMode="dark">
      <InvestmentsView accounts={[account]} onDataModified={vi.fn()} />
    </ThemeProvider>
  );

describe("InvestmentsView accessibility", () => {
  let alertSpy: ReturnType<typeof vi.fn>;
  let confirmSpy: ReturnType<typeof vi.fn>;
  const originalTitle = document.title;

  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.setItem("folio.quotes.autoRefreshed", "1");
    alertSpy = vi.fn();
    confirmSpy = vi.fn(() => true);
    window.alert = alertSpy as never;
    window.confirm = confirmSpy as never;
    vi.spyOn(api, "getPerformance").mockResolvedValue(base);
    vi.spyOn(api, "getInvestmentActivities").mockResolvedValue([]);
    vi.spyOn(api, "getFxRate").mockResolvedValue({ pair: "USDCAD", rate: null });
    vi.spyOn(api, "lookupSymbol").mockResolvedValue({ query: "X", found: false } as never);
  });

  afterEach(() => {
    expect(alertSpy).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    document.title = originalTitle;
  });

  it("has an h1 and sets the document title, restoring it on unmount", async () => {
    document.title = "Before";
    const view = renderView();
    expect(screen.getByRole("heading", { level: 1, name: "Investments" })).toBeDefined();
    expect(document.title).toBe("Investments · Folio");
    view.unmount();
    expect(document.title).toBe("Before");
  });

  it("asks inline before deleting a holding; Cancel keeps it", async () => {
    const remove = vi.spyOn(api, "deleteHolding").mockResolvedValue(undefined as never);
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "Delete VFV.TO" }));
    expect(screen.getByText("Delete VFV.TO from Michael's TFSA?")).toBeDefined();
    expect(remove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/Delete VFV.TO from/)).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it("deletes the holding once confirmed", async () => {
    const remove = vi.spyOn(api, "deleteHolding").mockResolvedValue(undefined as never);
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "Delete XEQT.TO" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete for good" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("XEQT.TO"));
    expect(await screen.findByText("Deleted XEQT.TO from Michael's TFSA.")).toBeDefined();
  });

  it("says why a delete failed, inline", async () => {
    vi.spyOn(api, "deleteHolding").mockRejectedValue(new ApiError("The server is busy.", 503));
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: "Delete XEQT.TO" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete for good" }));
    expect(await screen.findByText(/Couldn't delete XEQT.TO. The server is busy./)).toBeDefined();
  });

  it("describes the charts from their data", async () => {
    renderView();
    await screen.findByRole("heading", { name: "Allocation by position" });
    const labels = screen.getAllByTestId("mock-chart").map((c) => c.getAttribute("aria-label"));
    expect(labels).toContain("Allocation by position: VFV.TO 48%, XEQT.TO 40%, CASH.TO 12%");
    expect(labels.some((l) => l?.startsWith("Gain or loss by position, largest first: "))).toBe(true);
    expect(labels.some((l) => l?.startsWith("Contributions and growth: you added"))).toBe(true);
  });

  it("uses decimal keyboards for the numeric fields and stacks them on phones", async () => {
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /^Add holding$/ }));
    for (const name of ["Quantity", "Total cost", "Commission", "Price today"]) {
      expect(screen.getByLabelText(name).getAttribute("inputmode")).toBe("decimal");
    }
    const grid = screen.getByLabelText("Quantity").closest(".grid")!;
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain("md:grid-cols-3");
  });

  it("shows a save error inline and shows Saving… while it works", async () => {
    let fail: (e: unknown) => void = () => {};
    const create = vi
      .spyOn(api, "createHolding")
      .mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    renderView();
    fireEvent.click(await screen.findByRole("button", { name: /^Add holding$/ }));
    fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: "VFV.TO" } });
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Total cost"), { target: { value: "1400" } });
    const form = screen.getByLabelText("Quantity").closest("form")!;
    fireEvent.submit(form);

    const saving = await screen.findByRole("button", { name: "Saving…" });
    expect((saving as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(form); // no double submit
    expect(create).toHaveBeenCalledTimes(1);

    fail(new ApiError("That symbol is not allowed.", 422));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't save the holding. That symbol is not allowed.");
    expect(screen.getByRole("button", { name: "Save holding" })).toBeDefined();
  });

  it("shows a loading state, then an error with Retry", async () => {
    const get = vi.spyOn(api, "getPerformance");
    get.mockRejectedValueOnce(new ApiError("The server is busy.", 503));
    renderView();
    const alert = await screen.findByText("Couldn't load your holdings.");
    expect(alert.closest("[role=alert]")?.textContent).toContain("The server is busy.");

    get.mockResolvedValue(base);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Delete VFV.TO" })).toBeDefined();
    expect(screen.queryByText("Couldn't load your holdings.")).toBeNull();
  });

  it("marks the holdings busy while loading", async () => {
    vi.spyOn(api, "getPerformance").mockImplementation(() => new Promise(() => {}));
    renderView();
    const section = (await screen.findByRole("heading", { name: "Holdings" })).closest("section")!;
    await waitFor(() => expect(section.getAttribute("aria-busy")).toBe("true"));
    expect(screen.getByRole("status").textContent).toBe("Loading positions…");
  });

  it("explains an empty account and offers the first step", async () => {
    vi.spyOn(api, "getPerformance").mockResolvedValue({ ...base, holdings: [], market_value: 0 });
    renderView();
    expect(await screen.findByText("No holdings yet")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add your first holding" }));
    expect(screen.getByRole("dialog", { name: "Add holding" })).toBeDefined();
  });
});
