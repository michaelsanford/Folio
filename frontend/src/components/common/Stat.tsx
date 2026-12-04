import React from "react";
import { Money, type MoneyTone } from "./Money";

export interface StatProps {
  label: React.ReactNode;
  /** A money figure; omit and pass children for anything else. */
  value?: number;
  size?: "row" | "l" | "hero";
  signed?: boolean;
  tone?: MoneyTone;
  /** Stats in one grid all show cents or all hide them. */
  cents?: boolean;
  /** Explains or compares ("47.3% of income"); never a bare second number. */
  caption?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}

/**
 * A labelled figure: label, amount, one line of context. Lay several out in a
 * `.stats` grid, straight on the page; there they right-align as a whole so
 * figures that wrap onto a second row share a decimal column. Stat takes no
 * suffix: the label says what kind of figure it is.
 */
export const Stat: React.FC<StatProps> = ({
  label,
  value,
  size = "l",
  signed,
  tone,
  cents,
  caption,
  children,
  className,
}) => (
  <div className={`flex flex-col gap-1 min-w-0 ${className ?? ""}`}>
    <span className="text-sm text-sub break-words">{label}</span>
    {value !== undefined ? <Money value={value} size={size} signed={signed} tone={tone} cents={cents} /> : children}
    {caption ? <span className="text-sm text-sub break-words">{caption}</span> : null}
  </div>
);

/** The grid that holds Stat tiles: auto-fit, 180px minimum, right-aligned tiles. */
export const Stats: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <div className={`stats ${className ?? ""}`}>{children}</div>
);
