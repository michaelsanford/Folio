import { paymentFrequencyMeta } from "../constants/paymentFrequency";
import type { LoanCompounding, PaymentFrequency } from "../types";

export function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addMonthsIso(isoDate: string, months: number): string | null {
  if (!isoDate || !Number.isFinite(months) || months <= 0) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const target = new Date(year, monthIdx + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, lastDay));
  const y = target.getFullYear();
  const m = String(target.getMonth() + 1).padStart(2, "0");
  const d = String(target.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function periodicRate(
  annualRate: number,
  compounding: LoanCompounding,
  paymentsPerYear: number,
): number {
  if (annualRate <= 0 || paymentsPerYear <= 0) return 0;
  const nominal = annualRate / 100;
  if (compounding === "SEMI_ANNUAL") {
    return (1 + nominal / 2) ** (2 / paymentsPerYear) - 1;
  }
  if (paymentsPerYear === 12) {
    return nominal / 12;
  }
  return (1 + nominal / 12) ** (12 / paymentsPerYear) - 1;
}

export function estimatePeriodInterest(
  balance: number,
  annualRate: number,
  compounding: LoanCompounding,
  frequency: PaymentFrequency,
): number {
  if (balance <= 0 || annualRate <= 0) return 0;
  const perYear = paymentFrequencyMeta(frequency).perYear;
  return balance * periodicRate(annualRate, compounding, perYear);
}

export function estimateRegularPayment(
  principal: number,
  annualRate: number,
  amortizationMonths: number,
  compounding: LoanCompounding,
  frequency: PaymentFrequency,
): number {
  if (principal <= 0 || amortizationMonths <= 0) return 0;
  const monthlyRate = periodicRate(annualRate, compounding, 12);
  const monthly =
    monthlyRate <= 0
      ? principal / amortizationMonths
      : (principal * (monthlyRate * (1 + monthlyRate) ** amortizationMonths)) /
        ((1 + monthlyRate) ** amortizationMonths - 1);
  if (frequency === "MONTHLY") return Math.round(monthly * 100) / 100;
  if (frequency === "ACCELERATED_BIWEEKLY") return Math.round((monthly / 2) * 100) / 100;
  if (frequency === "ACCELERATED_WEEKLY") return Math.round((monthly / 4) * 100) / 100;
  const perYear = paymentFrequencyMeta(frequency).perYear;
  const periods = Math.max(1, Math.ceil((amortizationMonths * perYear) / 12 - 1e-9));
  const rate = periodicRate(annualRate, compounding, perYear);
  if (rate <= 0) return Math.round((principal / periods) * 100) / 100;
  return Math.round(((principal * (rate * (1 + rate) ** periods)) / ((1 + rate) ** periods - 1)) * 100) / 100;
}

export function formatYearsMonths(totalMonths: number): string {
  const yrs = Math.floor(totalMonths / 12);
  const mos = totalMonths % 12;
  const parts: string[] = [];
  if (yrs > 0) parts.push(`${yrs} ${yrs === 1 ? "yr" : "yrs"}`);
  if (mos > 0) parts.push(`${mos} ${mos === 1 ? "mo" : "mos"}`);
  return parts.join(" ") || "0 mos";
}
