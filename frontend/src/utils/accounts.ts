import type { Account } from "../types";

/** Closed accounts keep their history but leave lists, pickers and totals. */
export const isOpenAccount = (account: Pick<Account, "is_active">): boolean => account.is_active !== false;

/** The name to show in a list of choices, marking a closed one. */
export const accountOptionName = (account: Account): string =>
  isOpenAccount(account) ? account.name : `${account.name} (closed)`;
