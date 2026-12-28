import type { Account, AccountType } from "../../types";
import { isOpenAccount } from "../../utils/accounts";

/** The kinds of account that get a bank or card statement to check against. */
const TYPES: ReadonlySet<AccountType> = new Set<AccountType>([
  "CHECKING",
  "SAVINGS",
  "HISA",
  "CASH",
  "CREDIT_CARD",
  "LINE_OF_CREDIT",
]);

export const canReconcile = (account: Account): boolean =>
  TYPES.has(account.type) && isOpenAccount(account) && !account.redacted;
