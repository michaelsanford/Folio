import { useEffect, useState } from "react";
import { api, type LoanPaymentEstimate, type LoanPaymentEstimateQuery } from "../../services/api";

/** How long typing must pause before the estimate is asked for again. */
export const PAYMENT_ESTIMATE_DEBOUNCE_MS = 300;

/**
 * The server's estimate of a loan's regular payment and first period's
 * interest, for a loan as it is typed in. Asks again once typing pauses;
 * until the new figure arrives the previous one stays. With no query, or when
 * the request fails, there is no estimate.
 */
export function useLoanPaymentEstimate(query: LoanPaymentEstimateQuery | null): LoanPaymentEstimate | null {
  const [estimate, setEstimate] = useState<LoanPaymentEstimate | null>(null);
  // A stable key, so a new object with the same values doesn't ask again.
  const key = query
    ? JSON.stringify([
        query.principal,
        query.interest_rate,
        query.compounding,
        query.payment_frequency,
        query.amortization_months ?? null,
      ])
    : null;

  useEffect(() => {
    if (key === null) return;
    const [principal, interest_rate, compounding, payment_frequency, amortization_months] = JSON.parse(
      key,
    ) as [number, number, LoanPaymentEstimateQuery["compounding"], LoanPaymentEstimateQuery["payment_frequency"], number | null];
    const controller = new AbortController();
    const timer = setTimeout(() => {
      Promise.resolve()
        .then(() =>
          api.getLoanPaymentEstimate(
            { principal, interest_rate, compounding, payment_frequency, amortization_months },
            controller.signal,
          ),
        )
        .then((result) => {
          if (!controller.signal.aborted) setEstimate(result);
        })
        .catch(() => {
          if (!controller.signal.aborted) setEstimate(null);
        });
    }, PAYMENT_ESTIMATE_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key]);

  return key === null ? null : estimate;
}
