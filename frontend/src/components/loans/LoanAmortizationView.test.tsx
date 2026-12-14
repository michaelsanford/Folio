import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import React from "react";
import { LoanAmortizationView } from "./LoanAmortizationView";
import { ThemeProvider } from "../../context/ThemeContext";
import type { Account, AmortizationScheduleResponse } from "../../types";
import { api } from "../../services/api";
import { setSession } from "../../utils/session";
import { addMonthsIso, todayIsoDate } from "../../utils/loanMath";

const capturedBarOptions: any[] = [];

vi.mock("../common/LazyChart", () => ({
  LazyChart: ({ option }: { option: any }) => {
    capturedBarOptions.push(option);
    return <div data-testid="lazy-chart" />;
  },
}));

vi.mock("../../services/api", () => ({
  api: {
    getAmortizationSchedule: vi.fn(),
    getLoanRenewalDraft: vi.fn(),
    createLoanTerm: vi.fn(),
    updateLoanTerm: vi.fn(),
    createLoanPrepayment: vi.fn(),
    updateLoanPrepayment: vi.fn(),
    deleteLoanPrepayment: vi.fn(),
  },
}));

const today = todayIsoDate();
const nextMonth = addMonthsIso(today, 1) ?? "2027-01-15";
const nextMonthTwo = addMonthsIso(today, 2) ?? "2027-02-15";

const mortgageAccount: Account = {
  id: "mort-1",
  name: "Home Mortgage",
  type: "MORTGAGE",
  currency: "CAD",
  current_balance: 390000,
  interest_rate: 4.5,
  compounding: "SEMI_ANNUAL",
  payment_frequency: "ACCELERATED_BIWEEKLY",
  monthly_payment: 1400,
  is_active: true,
  created_at: "2025-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  current_term: {
    id: "term-2",
    account_id: "mort-1",
    start_date: "2024-01-01",
    balance_as_of_date: "2025-01-01",
    balance_as_of: 405000,
    interest_rate: 4.5,
    compounding: "SEMI_ANNUAL",
    payment_frequency: "ACCELERATED_BIWEEKLY",
    payment: 1400,
    term_months: 60,
    amortization_months: 264,
  },
};

const sampleSchedule: AmortizationScheduleResponse = {
  account_id: "mort-1",
  account_name: "Home Mortgage",
  original_principal: 420000,
  current_balance: 390000,
  interest_rate: 4.5,
  compounding: "SEMI_ANNUAL",
  loan_term_months: 60,
  payment: 1400,
  payment_frequency: "ACCELERATED_BIWEEKLY",
  payments_per_year: 26,
  monthly_payment: 3033.33,
  escrow_payment: 0,
  total_interest: 145000,
  total_cost: 535000,
  payoff_date: "2044-06-01",
  today_balance: 389500,
  balance_as_of_date: "2025-01-01",
  balance_as_of: 405000,
  term_start_date: "2024-01-01",
  term_maturity_date: "2029-01-01",
  remaining_interest: 112000,
  remaining_payments: 420,
  total_prepayments: 5000,
  baseline_payoff_date: "2045-08-01",
  interest_saved_by_prepayments: 8400,
  months_saved_by_prepayments: 14,
  negative_amortization: false,
  terms: [
    {
      id: "term-2",
      start_date: "2024-01-01",
      maturity_date: "2029-01-01",
      balance_as_of_date: "2025-01-01",
      balance_as_of: 405000,
      interest_rate: 4.5,
      compounding: "SEMI_ANNUAL",
      payment_frequency: "ACCELERATED_BIWEEKLY",
      payment: 1400,
      escrow: 0,
      term_months: 60,
      amortization_months: 264,
      interest_in_term: 42000,
    },
  ],
  prepayments: [
    {
      id: "prep-1",
      account_id: "mort-1",
      type: "LUMP_SUM",
      amount: 5000,
      effective_date: nextMonth,
      end_date: null,
      note: "Year-end bonus",
    },
  ],
  schedule: [
    {
      period: 1,
      payment_date: "2024-06-01",
      payment: 1400,
      principal: 700,
      interest: 700,
      escrow: 0,
      total_payment: 1400,
      remaining_balance: 403600,
      row_type: "PAYMENT",
      extra_principal: 0,
    },
    {
      period: 20,
      payment_date: nextMonth,
      payment: 1400,
      principal: 800,
      interest: 600,
      escrow: 0,
      total_payment: 1400,
      remaining_balance: 388700,
      row_type: "PAYMENT",
      extra_principal: 0,
    },
    {
      period: 0,
      payment_date: nextMonth,
      payment: 0,
      principal: 0,
      interest: 0,
      escrow: 0,
      total_payment: 5000,
      remaining_balance: 383700,
      row_type: "LUMP_SUM",
      extra_principal: 5000,
      note: "Year-end bonus",
    },
    {
      period: 21,
      payment_date: nextMonthTwo,
      payment: 1400,
      principal: 810,
      interest: 590,
      escrow: 0,
      total_payment: 1400,
      remaining_balance: 382890,
      row_type: "PAYMENT",
      extra_principal: 0,
    },
  ],
};

describe("LoanAmortizationView", () => {
  beforeEach(() => {
    capturedBarOptions.length = 0;
    vi.clearAllMocks();
    setSession(
      {
        user_key: "u1",
        role: "OWNER",
        can_edit: true,
        is_owner: true,
        can_manage_people: true,
        member_id: "m1",
        shared_household: false,
      } as never,
      [],
    );
    vi.mocked(api.getAmortizationSchedule).mockResolvedValue(sampleSchedule);
    vi.mocked(api.getLoanRenewalDraft).mockResolvedValue({
      start_date: "2029-01-01",
      balance_as_of_date: "2029-01-01",
      balance_as_of: 325000,
      next_payment_date: "2029-01-12",
      interest_rate: 4.5,
      compounding: "SEMI_ANNUAL",
      payment_frequency: "ACCELERATED_BIWEEKLY",
      payment: 1400,
      escrow: 0,
      term_months: 60,
      amortization_months: 204,
    });
    vi.mocked(api.createLoanTerm).mockResolvedValue(mortgageAccount.current_term!);
    vi.mocked(api.updateLoanTerm).mockResolvedValue(mortgageAccount.current_term!);
    vi.mocked(api.createLoanPrepayment).mockResolvedValue(sampleSchedule.prepayments![0]);
  });

  const renderView = (onDataModified = vi.fn()) =>
    render(
      <ThemeProvider>
        <LoanAmortizationView accounts={[mortgageAccount]} onDataModified={onDataModified} />
      </ThemeProvider>,
    );

  it("renders today-first KPIs, upcoming rows by default, and monthly-grouped chart", async () => {
    renderView();

    await waitFor(() => expect(screen.getByText("Balance today")).toBeDefined());
    expect(screen.getByText("Bi-weekly payment")).toBeDefined();
    expect(screen.getByText(/renews 2029-01-01/)).toBeDefined();
    expect(screen.getByText(/Saves \$8,400/)).toBeDefined();
    expect(screen.getAllByText(/Year-end bonus/).length).toBeGreaterThan(0);

    // Past 2024 row is hidden under Upcoming default, then revealed under Full term.
    expect(screen.queryByText("2024-06-01")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Full term" }));
    expect(screen.getAllByText("2024-06-01").length).toBeGreaterThan(0);

    // Chart buckets upcoming rows by calendar month (2 distinct months, <= 12 bars).
    const chartOpt = capturedBarOptions.at(-1);
    expect(chartOpt.xAxis.data.length).toBeLessThanOrEqual(12);
    expect(chartOpt.series.some((s: any) => s.name === "Extra principal")).toBe(true);
  });

  it("opens Update balance, Renew term, and Add prepayment dialogs and saves", async () => {
    const onDataModified = vi.fn();
    renderView(onDataModified);

    await waitFor(() => expect(screen.getByRole("button", { name: "Update balance" })).toBeDefined());

    fireEvent.click(screen.getByRole("button", { name: "Update balance" }));
    fireEvent.change(screen.getByLabelText("Amount owing"), { target: { value: "385000" } });
    fireEvent.submit(screen.getByLabelText("Amount owing").closest("form")!);
    await waitFor(() =>
      expect(api.updateLoanTerm).toHaveBeenCalledWith(
        "mort-1",
        "term-2",
        expect.objectContaining({ balance_as_of: 385000, update_account_balance: true }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Renew term" }));
    await waitFor(() => expect(api.getLoanRenewalDraft).toHaveBeenCalledWith("mort-1"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save new term" })).toBeDefined());
    fireEvent.submit(screen.getByRole("button", { name: "Save new term" }).closest("form")!);
    await waitFor(() =>
      expect(api.createLoanTerm).toHaveBeenCalledWith(
        "mort-1",
        expect.objectContaining({
          start_date: "2029-01-01",
          balance_as_of: 325000,
          payment_frequency: "ACCELERATED_BIWEEKLY",
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Add prepayment" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "2500" } });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "Spring extra" } });
    fireEvent.submit(screen.getByLabelText("Amount").closest("form")!);
    await waitFor(() =>
      expect(api.createLoanPrepayment).toHaveBeenCalledWith(
        "mort-1",
        expect.objectContaining({ type: "LUMP_SUM", amount: 2500, note: "Spring extra" }),
      ),
    );
  });
});
