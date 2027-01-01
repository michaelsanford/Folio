import type { AttentionItem } from "../../types";
import { formatDate, formatMoney, formatNumber, formatPercent } from "../../utils/format";
import type { NavTab, RouteParams } from "../../utils/route";

export type AttentionTone = "negative" | "warning" | "positive";

export type AttentionGlyph =
  | "shortfall"
  | "loan"
  | "budget"
  | "ticker_up"
  | "ticker_down"
  | "import"
  | "uncategorized";

export type AttentionTrailing =
  | { kind: "figure"; primary: string; secondary?: string; tone: AttentionTone; direction?: "up" | "down" }
  | { kind: "pill"; label: string; tone: AttentionTone; dashed?: boolean };

export interface AttentionLine {
  key: string;
  kind: AttentionItem["kind"];
  view: NavTab;
  params: RouteParams;
  glyph: AttentionGlyph;
  tone: AttentionTone;
  title: string;
  ariaLabel: string;
  subtitle?: string;
  priceTransition?: { direction: "up" | "down"; from: string; to: string; since: string };
  budgetBar?: { summary: string; limitShare: number };
  trailing: AttentionTrailing;
}

const days = (n: number) => `${formatNumber(n)} ${n === 1 ? "day" : "days"}`;

/** Whole dollars, except for amounts that would round to nothing. */
const rounded = (value: number, currency: string) =>
  formatMoney(value, { currency, cents: Math.abs(value) < 1 });

/**
 * One item as a structured graphical row model, and where it is fixed; null for
 * a kind this build doesn't know. `budgetMonth` names the current month when
 * another month is on screen.
 */
export function attentionLine(item: AttentionItem, currency: string, budgetMonth?: string): AttentionLine | null {
  switch (item.kind) {
    case "uncategorized": {
      const countText = formatNumber(item.count);
      const summary = `${countText} ${item.count === 1 ? "transaction needs" : "transactions need"} a category`;
      return {
        key: item.kind,
        kind: item.kind,
        view: "ledger",
        params: { uncategorized: "1" },
        glyph: "uncategorized",
        tone: "warning",
        title: "Uncategorized",
        subtitle: summary,
        ariaLabel: summary,
        trailing: { kind: "pill", label: countText, tone: "warning", dashed: true },
      };
    }
    case "stale_account":
      return {
        key: `${item.kind}:${item.account_id}`,
        kind: item.kind,
        view: "ingestion",
        params: {},
        glyph: "import",
        tone: "warning",
        title: item.account_name,
        subtitle: `Last activity ${formatDate(item.last_date, "medium")}`,
        ariaLabel: `Nothing new in ${item.account_name} since ${formatDate(item.last_date, "long")}`,
        trailing: { kind: "pill", label: `${formatNumber(item.days)}d stale`, tone: "warning" },
      };
    case "over_budget": {
      const overText = rounded(item.over, currency);
      const spentText = rounded(item.spent, currency);
      const availableText = rounded(item.available, currency);
      const monthSuffix = budgetMonth ? ` · ${budgetMonth}` : "";
      const budgetBar =
        item.available > 0
          ? {
              summary: `${spentText} / ${availableText}${monthSuffix}`,
              limitShare: item.spent > 0 ? Math.max(0, Math.min(1, item.available / item.spent)) : 0,
            }
          : {
              summary: `${spentText} spent · no budget left${monthSuffix}`,
              limitShare: 0,
            };
      const pct =
        item.available > 0 ? formatPercent(Math.round((item.spent / item.available) * 100)) : undefined;
      return {
        key: `${item.kind}:${item.category_id}`,
        kind: item.kind,
        view: "budgeting",
        params: {},
        glyph: "budget",
        tone: "negative",
        title: item.category_name,
        budgetBar,
        ariaLabel: `${item.category_name} is ${overText} over budget ${
          budgetMonth ? `in ${budgetMonth}` : "this month"
        }`,
        trailing: { kind: "figure", primary: `${overText} over`, secondary: pct, tone: "negative" },
      };
    }
    case "term_ending": {
      const longDate = formatDate(item.end_date, "long");
      const mediumDate = formatDate(item.end_date, "medium");
      if (item.days < 0) {
        return {
          key: `${item.kind}:${item.account_id}`,
          kind: item.kind,
          view: "loans",
          params: { account: item.account_id },
          glyph: "loan",
          tone: "negative",
          title: item.account_name,
          subtitle: `Term ended ${mediumDate}`,
          ariaLabel: `${item.account_name} term ended ${longDate}, ${days(-item.days)} ago`,
          trailing: { kind: "pill", label: `Ended ${formatNumber(-item.days)}d ago`, tone: "negative" },
        };
      }
      if (item.days === 0) {
        return {
          key: `${item.kind}:${item.account_id}`,
          kind: item.kind,
          view: "loans",
          params: { account: item.account_id },
          glyph: "loan",
          tone: "warning",
          title: item.account_name,
          subtitle: `Term ends today, ${mediumDate}`,
          ariaLabel: `${item.account_name} term ends today, ${longDate}`,
          trailing: { kind: "pill", label: "Ends today", tone: "warning" },
        };
      }
      return {
        key: `${item.kind}:${item.account_id}`,
        kind: item.kind,
        view: "loans",
        params: { account: item.account_id },
        glyph: "loan",
        tone: "warning",
        title: item.account_name,
        subtitle: `Term ends ${mediumDate}`,
        ariaLabel: `${item.account_name} term ends ${longDate}, in ${days(item.days)}`,
        trailing: { kind: "pill", label: `${formatNumber(item.days)}d left`, tone: "warning" },
      };
    }
    case "shortfall": {
      const lowText = rounded(item.lowest_balance, currency);
      const subtitle =
        item.first_date !== item.date
          ? `Dips below zero ${formatDate(item.first_date, "month")} · lowest ${formatDate(item.date, "medium")}`
          : `Lowest on ${formatDate(item.date, "medium")}`;
      return {
        key: item.kind,
        kind: item.kind,
        view: "budgeting",
        params: { section: "forecast" },
        glyph: "shortfall",
        tone: "negative",
        title: "Cash shortfall",
        subtitle,
        ariaLabel: `Cash could run short: about ${lowText} on ${formatDate(item.date, "long")}`,
        trailing: { kind: "figure", primary: lowText, tone: "negative" },
      };
    }
    case "price_increase": {
      const money = (value: number) => formatMoney(value, { currency: item.currency });
      const delta = item.amount - item.previous_amount;
      const isUp = delta >= 0;
      const pct = item.previous_amount > 0 ? (Math.abs(delta) / item.previous_amount) * 100 : null;
      const deltaLabel = `${money(Math.abs(delta))}${pct !== null ? ` (${formatPercent(pct)})` : ""}`;
      const yearlyText = rounded(item.yearly_increase, item.currency);
      return {
        key: `${item.kind}:${item.account_id}:${item.item_key}`,
        kind: item.kind,
        view: "budgeting",
        params: { section: "bills" },
        glyph: isUp ? "ticker_up" : "ticker_down",
        tone: isUp ? "negative" : "positive",
        title: item.name,
        priceTransition: {
          direction: isUp ? "up" : "down",
          from: money(item.previous_amount),
          to: money(item.amount),
          since: formatDate(item.increased_on, "long"),
        },
        ariaLabel: `${item.name} went up from ${money(item.previous_amount)} to ${money(item.amount)}, about ${yearlyText} more a year`,
        trailing: {
          kind: "figure",
          direction: isUp ? "up" : "down",
          primary: deltaLabel,
          secondary: `${isUp ? "+" : "−"}${yearlyText}/yr`,
          tone: isUp ? "negative" : "positive",
        },
      };
    }
    default:
      return null;
  }
}
