import React from "react";
import { Money, type MoneySuffix, type MoneyTone } from "./Money";

export interface FigureItem {
  label: string;
  value: number;
  signed?: boolean;
  tone?: MoneyTone;
  currency?: string;
  suffix?: MoneySuffix;
  /** The figure the stack is about: label in text-primary, semibold. */
  strong?: boolean;
}

export interface FiguresProps {
  items: FigureItem[];
  /** Applies to every row, so the column never mixes cents and whole dollars. */
  cents?: boolean;
  className?: string;
}

/**
 * Label and amount pairs whose decimals line up: labels on the left, amounts
 * right-aligned in one column. A rate suffix hangs past the column edge; the
 * list reserves the room only when one is present. Debt carries no icon: name
 * it in the label and pass a positive value.
 */
export const Figures: React.FC<FiguresProps> = ({ items, cents = true, className }) => (
  <dl
    className={`money-stack grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 m-0 ${className ?? ""}`}
  >
    {items.map((item) => (
      <div key={item.label} className="contents">
        <dt
          className={`min-w-0 break-words text-sm ${item.strong ? "text-main font-semibold" : "text-sub"}`}
        >
          {item.label}
        </dt>
        <dd className="m-0 text-right">
          <Money value={item.value} signed={item.signed} tone={item.tone} currency={item.currency} suffix={item.suffix} cents={cents} />
        </dd>
      </div>
    ))}
  </dl>
);
