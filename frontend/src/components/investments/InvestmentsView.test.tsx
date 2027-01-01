import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { InvestmentsView, summarizeRefresh } from "./InvestmentsView";
import { ThemeProvider } from "../../context/ThemeContext";
import { ApiError, api } from "../../services/api";
import type { Account, PerformanceResponse, QuoteRefreshResponse } from "../../types";

vi.mock("../common/LazyChart", () => ({
  LazyChart: () => <div data-testid="mock-chart" />,
}));

const mockAccount: Account = {
  id: "acc-tfsa-1",
  name: "TFSA Wealthsimple",
  type: "TFSA",
  currency: "CAD",
  current_balance: 10000,
  is_active: true,
  institution: "Wealthsimple",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const mockPerformance: PerformanceResponse = {
  account_id: "inv-1",
  as_of: "2026-10-25",
  market_value: 12500,
  cost_basis: 10000,
  unrealized_gain: 2500,

  contributions: 10000,
  withdrawals: 0,
  net_invested: 10000,
  market_growth: 2500,
  holdings: [
    {
      holding_id: "h1",
      security_id: "s1",
      symbol: "XEQT.TO",
      name: "iShares Core Equity ETF",
      asset_class: "ETF",
      quantity: "100",
      cost_basis: 2800,
      market_value: 3250,
      unrealized_gain: 450,
      unrealized_gain_pct: 16.07,
      price: 32.5,
      price_as_of: "2026-10-25",
      is_priced: true,

    },
  ],
  returns: {},
  unpriced_holdings: [],
};

const renderWithTheme = (ui: React.ReactElement) => {
  return render(
    <ThemeProvider defaultTheme="folio-emerald" defaultMode="dark">
      {ui}
    </ThemeProvider>
  );
};

const refreshResult = (overrides: Partial<QuoteRefreshResponse> = {}): QuoteRefreshResponse => ({
  updated_count: 2,
  failed_count: 0,
  quotes: [
    { symbol: "XEQT.TO", listing: "XEQT.TO", price: 32.5, currency: "CAD", as_of_date: "2026-10-25",
      source: "YAHOO", session: "REGULAR", quoted_at: null, previous_close: 32.1 },
    { symbol: "VFV.TO", listing: "VFV.TO", price: 145.2, currency: "CAD", as_of_date: "2026-10-25",
      source: "TMX", session: "REGULAR", quoted_at: null, previous_close: 144 },
  ],
  failed_symbols: [],
  failures: [],
  usdcad_fx_rate: 1.385,
  accounts_revalued: 1,
  skipped_count: 0,
  skipped_symbols: [],
  skipped_closed: [],
  skipped_recent: [],
  skipped_manual: [],
  timed_out: false,
  refreshed_at: "2026-10-25T14:42:00Z",
  ...overrides,
});

describe("InvestmentsView quotes", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    vi.spyOn(api, "getPerformance").mockResolvedValue(mockPerformance);
    vi.spyOn(api, "getInvestmentActivities").mockResolvedValue([]);
    vi.spyOn(api, "getFxRate").mockResolvedValue({
      pair: "USDCAD",
      rate: 1.385,
      source: "Bank of Canada",
      as_of_date: "2026-10-25",
    });
    vi.spyOn(api, "fetchAutomatedQuotes").mockResolvedValue(refreshResult());
  });

  it("shows the Bank of Canada rate and explains the delayed-quote marker", async () => {
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    expect(screen.getByText(/Delayed about 15 minutes/i)).toBeDefined();
    expect(screen.getByText(/Bank of Canada FX daily/i)).toBeDefined();
    await waitFor(() => {
      expect(screen.getAllByText("1.3850").length).toBeGreaterThan(0);
    });
    expect(api.fetchAutomatedQuotes).toHaveBeenCalledTimes(1);
    expect(api.getFxRate).not.toHaveBeenCalled();
  });

  it("falls back to getFxRate when automatic refresh omits the rate", async () => {
    vi.mocked(api.fetchAutomatedQuotes).mockResolvedValueOnce(
      refreshResult({ usdcad_fx_rate: null })
    );
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await waitFor(() => {
      expect(api.getFxRate).toHaveBeenCalledWith("USDCAD");
      expect(screen.getAllByText("1.3850").length).toBeGreaterThan(0);
    });
  });

  it("falls back to getFxRate when automatic refresh fails", async () => {
    vi.mocked(api.fetchAutomatedQuotes).mockRejectedValueOnce(new Error("offline"));
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await waitFor(() => {
      expect(api.getFxRate).toHaveBeenCalledWith("USDCAD");
      expect(screen.getAllByText("1.3850").length).toBeGreaterThan(0);
    });
  });

  it("fetches the FX rate directly when quotes were already refreshed this session", async () => {
    sessionStorage.setItem("folio.quotes.autoRefreshed", "1");
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await waitFor(() => {
      expect(api.getFxRate).toHaveBeenCalledWith("USDCAD");
      expect(screen.getAllByText("1.3850").length).toBeGreaterThan(0);
    });
    expect(api.fetchAutomatedQuotes).not.toHaveBeenCalled();
  });

  it("refreshes quotes by itself once per session, quietly", async () => {
    const first = renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await waitFor(() => expect(api.fetchAutomatedQuotes).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/Quotes updated/)).toBeDefined();
    expect(screen.queryByText(/^Updated 2/)).toBeNull();
    first.unmount();

    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await screen.findByRole("heading", { name: "Holdings" });
    expect(api.fetchAutomatedQuotes).toHaveBeenCalledTimes(1);
    // The time of the last refresh survives the revisit.
    expect(screen.getByText(/Quotes updated/)).toBeDefined();
  });

  it("refreshes on demand and says exactly what happened", async () => {
    sessionStorage.setItem("folio.quotes.autoRefreshed", "1");
    vi.mocked(api.fetchAutomatedQuotes).mockResolvedValueOnce(
      refreshResult({
        skipped_closed: ["ZAG.TO"],
        failed_count: 1,
        failed_symbols: ["XYZ"],
        failures: [{ symbol: "XYZ", reason: "not found" }],
      })
    );
    const onDataModified = vi.fn();
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={onDataModified} />);
    fireEvent.click(screen.getByRole("button", { name: /Refresh prices/i }));

    expect(
      await screen.findByText("Updated 2 (Yahoo 1, TMX 1) · Market closed: 1 · Couldn't quote: XYZ (not found)")
    ).toBeDefined();
    expect(onDataModified).toHaveBeenCalled();
  });

  it("reports a failed refresh", async () => {
    sessionStorage.setItem("folio.quotes.autoRefreshed", "1");
    vi.mocked(api.fetchAutomatedQuotes).mockRejectedValueOnce(new ApiError("Network connection failure", 503));
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Refresh prices/i }));
    expect(await screen.findByText(/Network connection failure/i)).toBeDefined();
  });

  it("fetches the performance once on mount when the automatic refresh runs, after the new quotes", async () => {
    let finishRefresh: (r: QuoteRefreshResponse) => void = () => {};
    vi.mocked(api.fetchAutomatedQuotes).mockImplementationOnce(
      () => new Promise<QuoteRefreshResponse>((resolve) => { finishRefresh = resolve; })
    );
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await waitFor(() => expect(api.fetchAutomatedQuotes).toHaveBeenCalledTimes(1));
    // The refresh is about to reload the report, so the page does not load it first.
    expect(api.getPerformance).not.toHaveBeenCalled();
    expect(screen.getAllByText("Loading positions…").length).toBeGreaterThan(0);

    finishRefresh(refreshResult());
    await waitFor(() => expect(api.getPerformance).toHaveBeenCalledTimes(1));
    expect(api.getPerformance).toHaveBeenCalledWith(mockAccount.id);
    await screen.findByText(/Quotes updated/);
    expect(api.getPerformance).toHaveBeenCalledTimes(1);
  });

  it("still loads once on mount when the automatic refresh fails", async () => {
    vi.mocked(api.fetchAutomatedQuotes).mockRejectedValueOnce(new Error("offline"));
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await waitFor(() => expect(api.getPerformance).toHaveBeenCalledTimes(1));
    expect(api.getPerformance).toHaveBeenCalledWith(mockAccount.id);
    await screen.findByRole("heading", { name: "Holdings" });
    expect(api.getPerformance).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/offline/)).toBeNull();
  });

  it("fetches the performance once on mount when quotes were already refreshed this session", async () => {
    sessionStorage.setItem("folio.quotes.autoRefreshed", "1");
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await screen.findByRole("heading", { name: "Holdings" });
    await waitFor(() => expect(api.getPerformance).toHaveBeenCalledTimes(1));
    expect(api.fetchAutomatedQuotes).not.toHaveBeenCalled();
  });
});

describe("summarizeRefresh", () => {
  it("names skips by reason", () => {
    expect(
      summarizeRefresh(refreshResult({ quotes: [], updated_count: 0, skipped_recent: ["A"], skipped_manual: ["B"] }))
    ).toBe("Updated 0 · Already current: 1 · Priced by hand today: B");
  });

  it("shows a price in its own currency and in full below a dollar", async () => {
    const holding = { ...mockPerformance.holdings[0], price: 0.045, price_currency: "USD", market_value: 56.25 };
    vi.spyOn(api, "getPerformance").mockResolvedValue({ ...mockPerformance, holdings: [holding] });
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    const table = await screen.findByRole("table", { name: /Holdings in/ });
    expect(table.textContent).toContain("US$0.045");
    expect(table.textContent).toContain("$56.25");
  });

  it("says when a price can't be converted", async () => {
    const holding = {
      ...mockPerformance.holdings[0], price: 300, price_currency: "USD", missing_rate: "USD", is_priced: false,
    };
    vi.spyOn(api, "getPerformance").mockResolvedValue({
      ...mockPerformance, holdings: [holding], unpriced_holdings: [holding.symbol],
    });
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    expect((await screen.findAllByText("No USD exchange rate")).length).toBeGreaterThan(0);
    expect(document.body.textContent).toContain("No exchange rate for USD yet, so XEQT.TO is shown at cost");
    expect(document.body.textContent).not.toContain("No price recorded for");
  });

  it("says when purchases were counted as money put in, and only then", async () => {
    const spy = vi.spyOn(api, "getPerformance").mockResolvedValue({ ...mockPerformance, implied_contributions: 6000 });
    const { unmount } = renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await waitFor(() =>
      expect(document.body.textContent).toMatch(/These returns count \$6,000\.00 of purchases as money you put in/),
    );
    unmount();
    spy.mockResolvedValue(mockPerformance);
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    await screen.findByText(/A dash means/);
    expect(document.body.textContent).not.toContain("These returns count");
  });

  it.each([
    [undefined, "Contributions less withdrawals"],
    ["WITH_PURCHASES", "Including purchases without a recorded contribution"],
    ["COST", "What you paid for holdings, since no contributions are recorded"],
  ] as const)("says what the money added is based on (%s)", async (basis, caption) => {
    vi.spyOn(api, "getPerformance").mockResolvedValue({ ...mockPerformance, net_invested_basis: basis });
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    expect(await screen.findByText(caption)).toBeDefined();
  });
});

describe("InvestmentsView accounts and typed numbers", () => {
  const second: Account = { ...mockAccount, id: "acc-rrsp-1", name: "RRSP" };
  const holding = (symbol: string): PerformanceResponse => ({
    ...mockPerformance,
    holdings: [{ ...mockPerformance.holdings[0], holding_id: symbol, symbol }],
  });
  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.setItem("folio.quotes.autoRefreshed", "1");
    vi.spyOn(api, "getFxRate").mockResolvedValue({ pair: "USDCAD", rate: null });
    vi.spyOn(api, "getPerformance").mockResolvedValue(mockPerformance);
    vi.spyOn(api, "getInvestmentActivities").mockResolvedValue([]);
    vi.spyOn(api, "revalueInvestments").mockResolvedValue({} as never);
  });

  it("clears the old account's holdings on switching and drops its late reply", async () => {
    const replies = new Map<string, (p: PerformanceResponse) => void>();
    vi.mocked(api.getPerformance).mockImplementation((id) => new Promise((r) => replies.set(id, r)));
    renderWithTheme(<InvestmentsView accounts={[mockAccount, second]} onDataModified={vi.fn()} />);
    await act(async () => replies.get(mockAccount.id)!(holding("AAA.TO")));
    fireEvent.click(screen.getAllByRole("button", { name: "Delete AAA.TO" })[0]);
    const pick = (id: string) => fireEvent.change(screen.getByLabelText("Account"), { target: { value: id } });

    pick(second.id);
    expect(screen.queryAllByText(/AAA\.TO/)).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Delete for good" })).toBeNull();
    const slowSecond = replies.get(second.id)!;
    pick(mockAccount.id);
    await act(async () => replies.get(mockAccount.id)!(holding("AAA.TO")));
    await act(async () => slowSecond(holding("BBB.TO")));
    expect(screen.queryAllByText("BBB.TO")).toHaveLength(0);
    expect(screen.getAllByText("AAA.TO").length).toBeGreaterThan(0);
  });

  const enterPrices = async (text: string) => {
    renderWithTheme(<InvestmentsView accounts={[mockAccount]} onDataModified={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: /Enter prices/ }));
    const quotes = screen.getByLabelText("Quotes");
    fireEvent.change(quotes, { target: { value: text } });
    fireEvent.submit(quotes.closest("form")!);
  };

  it("reads a decimal comma in pasted prices", async () => {
    const upsert = vi.spyOn(api, "upsertPrices").mockResolvedValue([]);
    await enterPrices("vfv.to,145,20\nXEQT.TO,33.8512\nBIG.TO,1,234.50");
    await waitFor(() => expect(upsert).toHaveBeenCalled());
    expect(upsert.mock.calls[0][0].map((q) => [q.symbol, q.price])).toEqual([
      ["VFV.TO", "145.20"],
      ["XEQT.TO", "33.8512"],
      ["BIG.TO", "1234.50"],
    ]);
  });

  it.each(["VFV.TO,145,200", "VFV.TO", "VFV.TO,abc", ",145.20"])("refuses the unclear line %s", async (line) => {
    const upsert = vi.spyOn(api, "upsertPrices").mockResolvedValue([]);
    await enterPrices(`XEQT.TO,33.85\n${line}`);
    expect((await screen.findByRole("alert")).textContent).toContain(`Couldn't read the line "${line}"`);
    expect(upsert).not.toHaveBeenCalled();
  });
});
