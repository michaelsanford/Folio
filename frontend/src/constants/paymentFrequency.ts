import type { PaymentFrequency } from "../types";

export interface PaymentFrequencyMeta {
  value: PaymentFrequency;
  /** Option label, e.g. "Accelerated bi-weekly". */
  label: string;
  /** What a single payment is called, e.g. "Bi-weekly payment". */
  paymentLabel: string;
  perYear: number;
  /** One line on how the frequency works, shown under the picker. */
  hint: string;
}

/** Customary Canadian mortgage and loan payment cadences, in the order lenders list them. */
export const PAYMENT_FREQUENCIES: ReadonlyArray<PaymentFrequencyMeta> = [
  {
    value: "MONTHLY",
    label: "Monthly",
    paymentLabel: "Monthly payment",
    perYear: 12,
    hint: "12 payments a year.",
  },
  {
    value: "SEMI_MONTHLY",
    label: "Semi-monthly",
    paymentLabel: "Semi-monthly payment",
    perYear: 24,
    hint: "24 payments a year, twice a month.",
  },
  {
    value: "BIWEEKLY",
    label: "Bi-weekly",
    paymentLabel: "Bi-weekly payment",
    perYear: 26,
    hint: "26 payments a year, every second week, over the same amortization.",
  },
  {
    value: "ACCELERATED_BIWEEKLY",
    label: "Accelerated bi-weekly",
    paymentLabel: "Bi-weekly payment",
    perYear: 26,
    hint: "26 payments of half the monthly payment: one extra monthly payment a year, paid off years sooner.",
  },
  {
    value: "WEEKLY",
    label: "Weekly",
    paymentLabel: "Weekly payment",
    perYear: 52,
    hint: "52 payments a year over the same amortization.",
  },
  {
    value: "ACCELERATED_WEEKLY",
    label: "Accelerated weekly",
    paymentLabel: "Weekly payment",
    perYear: 52,
    hint: "52 payments of a quarter of the monthly payment: one extra monthly payment a year, paid off years sooner.",
  },
];

/** Metadata for a frequency; unset or unknown means monthly, as on the server. */
export function paymentFrequencyMeta(value: string | null | undefined): PaymentFrequencyMeta {
  return PAYMENT_FREQUENCIES.find((f) => f.value === value) ?? PAYMENT_FREQUENCIES[0];
}
