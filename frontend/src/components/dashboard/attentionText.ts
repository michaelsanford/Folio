import type { AttentionItem } from "../../types";
import { formatDate, formatMoney, formatNumber } from "../../utils/format";
import type { NavTab, RouteParams } from "../../utils/route";

export interface AttentionLine {
  key: string;
  text: string;
  view: NavTab;
  params: RouteParams;
}

const days = (n: number) => `${formatNumber(n)} ${n === 1 ? "day" : "days"}`;

/** Whole dollars, except for amounts that would round to nothing. */
const rounded = (value: number, currency: string) =>
  formatMoney(value, { currency, cents: Math.abs(value) < 1 });

/**
 * One item in words, and where it is fixed; null for a kind this build doesn't
 * know. `budgetMonth` names the current month when another month is on screen.
 */
export function attentionLine(item: AttentionItem, currency: string, budgetMonth?: string): AttentionLine | null {
  switch (item.kind) {
    case "uncategorized":
      return {
        key: item.kind,
        text: `${formatNumber(item.count)} ${item.count === 1 ? "transaction needs" : "transactions need"} a category`,
        view: "ledger",
        params: { uncategorized: "1" },
      };
    case "stale_account":
      return {
        key: `${item.kind}:${item.account_id}`,
        text: `Nothing new in ${item.account_name} since ${formatDate(item.last_date, "long")}`,
        view: "ingestion",
        params: {},
      };
    case "over_budget":
      return {
        key: `${item.kind}:${item.category_id}`,
        text: `${item.category_name} is ${rounded(item.over, currency)} over budget ${
          budgetMonth ? `in ${budgetMonth}` : "this month"
        }`,
        view: "budgeting",
        params: {},
      };
    case "term_ending": {
      const date = formatDate(item.end_date, "long");
      const when =
        item.days > 0
          ? `ends ${date}, in ${days(item.days)}`
          : item.days < 0
            ? `ended ${date}, ${days(-item.days)} ago`
            : `ends today, ${date}`;
      return {
        key: `${item.kind}:${item.account_id}`,
        text: `${item.account_name} term ${when}`,
        view: "loans",
        params: { account: item.account_id },
      };
    }
    case "shortfall":
      return {
        key: item.kind,
        text: `Cash could run short: about ${rounded(item.lowest_balance, currency)} on ${formatDate(item.date, "long")}`,
        view: "budgeting",
        params: { section: "forecast" },
      };
    case "price_increase": {
      const money = (value: number) => formatMoney(value, { currency: item.currency });
      return {
        key: `${item.kind}:${item.account_id}:${item.item_key}`,
        text: `${item.name} went up from ${money(item.previous_amount)} to ${money(item.amount)}, about ${rounded(
          item.yearly_increase,
          item.currency,
        )} more a year`,
        view: "budgeting",
        params: { section: "bills" },
      };
    }
    default:
      return null;
  }
}
