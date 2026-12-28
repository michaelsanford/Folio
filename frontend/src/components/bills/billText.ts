import type { Account, Bill, BillCadence } from "../../types";

export const CADENCE_LABEL: Record<BillCadence, string> = {
  WEEKLY: "Weekly",
  BIWEEKLY: "Every two weeks",
  MONTHLY: "Monthly",
  BIMONTHLY: "Every two months",
  QUARTERLY: "Quarterly",
  SEMI_ANNUAL: "Twice a year",
  ANNUAL: "Yearly",
};

/** Says which bill this is, before and after someone confirms or dismisses it. */
export const billKey = (bill: Bill): string =>
  bill.status === "MANUAL" && bill.id ? bill.id : `${bill.account_id}|${bill.item_key}`;

/** Soonest first; a bill with no next date goes last. */
const byNextDate = (a: Bill, b: Bill): number =>
  (a.next_date ?? "9999").localeCompare(b.next_date ?? "9999") || a.name.localeCompare(b.name);

export function groupBills(items: readonly Bill[]) {
  const sorted = [...items].sort(byNextDate);
  return {
    active: sorted.filter((b) => b.status !== "DISMISSED" && !b.has_stopped),
    stopped: sorted.filter((b) => b.status !== "DISMISSED" && b.has_stopped),
    dismissed: sorted.filter((b) => b.status === "DISMISSED"),
  };
}

const PAYS_BILLS: readonly string[] = ["CHECKING", "CREDIT_CARD"];

/** Chequing and credit cards first: that is where bills are usually paid from. */
export const sortBillAccounts = (accounts: readonly Account[]): Account[] => {
  const rank = (a: Account) => {
    const i = PAYS_BILLS.indexOf(a.type);
    return i === -1 ? PAYS_BILLS.length : i;
  };
  return [...accounts].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
};
