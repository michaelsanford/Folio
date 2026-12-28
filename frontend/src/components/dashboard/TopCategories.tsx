import React from "react";
import { ChevronRight } from "lucide-react";
import { CategoryChip } from "../common/CategoryChip";
import { Money } from "../common/Money";
import { formatPercent } from "../../utils/format";
import type { CategorySpendPoint } from "../../types";
import { loneText, scrollList, section, sectionHeader, sectionSub, sectionTitle } from "../common/ui";
import { monthName } from "./month";
import { RouteLink } from "../common/RouteLink";
import { categoryParams, rowLink } from "./links";

interface TopCategoriesProps {
  categories: CategorySpendPoint[];
  /** A past month; without it, the current one. */
  month?: string;
  /** The one account the figures are of, when the filter leaves only one. */
  account?: string;
}

/** A month's spending by category, largest first, each leading to its transactions. */
export const TopCategories: React.FC<TopCategoriesProps> = ({ categories, month, account }) => (
  <section className={`${section} flex flex-col`}>
    <div className={sectionHeader}>
      <h2 className={sectionTitle}>Top categories</h2>
      <p className={sectionSub}>Spending {month ? `in ${monthName(month)}` : "this month"}</p>
    </div>
    <div className={`money-stack flex-1 flex flex-col gap-5 md:overflow-y-auto md:max-h-72 ${scrollList}`}>
      {categories.length > 0 ? (
        categories.map((cat) => (
          <RouteLink
            key={cat.category_id}
            view="ledger"
            params={categoryParams(cat.category_id, month, account)}
            className={`block shrink-0 min-h-11 ${rowLink}`}
          >
            <div className="flex items-start justify-between gap-3 text-sm">
              <div className="min-w-0">
                <CategoryChip
                  category={
                    cat.category_id === "uncategorized"
                      ? null
                      : { name: cat.category_name, color: cat.category_color, icon: cat.category_icon }
                  }
                />
              </div>
              <div className="shrink-0 flex items-baseline gap-2">
                <Money value={cat.amount} cents={false} className="text-sub" />
                <span className="w-11 text-right text-sm tabular-nums text-sub">
                  {formatPercent(cat.percentage)}
                </span>
                <ChevronRight size={16} strokeWidth={1.5} aria-hidden="true" className="self-center text-sub" />
              </div>
            </div>
            <div className="mt-2 h-1.5 rounded-full bg-surface-subtle overflow-hidden">
              <div
                className="h-full rounded-full"
                style={{
                  width: `${Math.min(cat.percentage, 100)}%`,
                  backgroundColor: "var(--text-secondary)",
                }}
              />
            </div>
            <span className="sr-only">, see transactions</span>
          </RouteLink>
        ))
      ) : (
        <div className={`h-full py-8 flex items-center justify-center text-center ${loneText}`}>
          No spending {month ? `in ${monthName(month)}` : "this month"}
        </div>
      )}
    </div>
  </section>
);
