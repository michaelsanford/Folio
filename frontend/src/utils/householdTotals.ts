import { isAssetAccount } from "../constants/canadianAccountTypes";
import type { Account, FxRates } from "../types";

export const HOME_RATES: FxRates = { CAD: 1 };

export interface HouseholdTotals {
  assets: number;
  /** Owed is positive; a credit is negative. */
  debt: number;
  netWorth: number;
  /** Currencies in use without a known rate: their accounts are left out. */
  unconverted: string[];
}

/** What the accounts add up to in the household currency, at the server's stored rates. */
export function householdTotals(accounts: Account[], rates: FxRates = HOME_RATES): HouseholdTotals {
  let assets = 0;
  let debt = 0;
  const unconverted = new Set<string>();
  for (const account of accounts) {
    const currency = (account.currency || "CAD").toUpperCase();
    const rate = rates[currency];
    if (rate === undefined) {
      unconverted.add(currency);
      continue;
    }
    const value = account.current_balance * rate;
    if (isAssetAccount(account.type)) assets += value;
    else debt += value;
  }
  return { assets, debt, netWorth: assets - debt, unconverted: [...unconverted].sort() };
}
