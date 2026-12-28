import type { Transaction } from "../../types";

/** Whether these values would change what a statement was checked against. */
export const changesStatement = (
  txn: Transaction,
  next: { account_id: string; transaction_date: string; amount: number },
): boolean =>
  txn.status === "RECONCILED" &&
  (next.account_id !== txn.account_id ||
    next.transaction_date !== txn.transaction_date.split("T")[0] ||
    Math.abs(next.amount - txn.amount) >= 0.005);
