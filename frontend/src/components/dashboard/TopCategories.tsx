import React from "react";
import { CategoryChip } from "../common/CategoryChip";
import { Money } from "../common/Money";
import { formatPercent } from "../../utils/format";
import type { CategorySpendPoint } from "../../types";
import { loneText, scrollList, section, sectionHeader, sectionSub, sectionTitle } from "../common/ui";
import { monthName } from "./month";

/** A month's spending by category, largest first. `month` is a past one; without it, the current month. */
export const TopCategories: React.FC<{ categories: CategorySpendPoint[]; month?: string }> = ({ categories, month }) => (
  <section className={`${section} flex flex-col`}>
    <div className={sectionHeader}>
      <h2 className={sectionTitle}>Top categories</h2>
      <p className={sectionSub}>Spending {month ? `in ${monthName(month)}` : "this month"}</p>
    </div>
    <div className={`money-stack flex-1 flex flex-col gap-5 md:overflow-y-auto md:max-h-72 ${scrollList}`}>
      {categories.length > 0 ? (
        categories.map((cat) => (
          <div key={cat.category_id}>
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
          </div>
        ))
      ) : (
        <div className={`h-full py-8 flex items-center justify-center text-center ${loneText}`}>
          No spending {month ? `in ${monthName(month)}` : "this month"}
        </div>
      )}
    </div>
  </section>
);
