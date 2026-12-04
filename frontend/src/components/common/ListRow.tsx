import React from "react";
import { ChevronRight } from "lucide-react";
import { Money, type MoneySuffix, type MoneyTone } from "./Money";
import { CategoryChip, type CategoryStyleLike } from "./CategoryChip";
import { MemberAvatar, type MemberLike } from "./MemberName";

export interface ListRowProps {
  title: React.ReactNode;
  amount?: number;
  signed?: boolean;
  tone?: MoneyTone;
  suffix?: MoneySuffix;
  /** Shown in place of an amount. */
  trailing?: React.ReactNode;
  /** Joined with " · " on the second line. */
  meta?: string[];
  /** null shows Uncategorized; omit for rows without categories. */
  category?: CategoryStyleLike | null;
  /** The person's avatar alone, labelled with their name. */
  member?: MemberLike;
  /** Extra content on the second line (a badge, a lock). */
  extra?: React.ReactNode;
  onClick?: () => void;
  chevron?: boolean;
  selected?: boolean;
  /** Leading control, e.g. a checkbox in bulk edit. */
  leading?: React.ReactNode;
  className?: string;
}

/**
 * A read-only, tappable row for phones and narrow tables: what and how much,
 * then when, the category chip and whose. At least 52px. Put rows in a
 * `<ul className="money-stack">` so amounts share one decimal column. It never
 * edits in place: a tap opens the details.
 */
export const ListRow: React.FC<ListRowProps> = ({
  title,
  amount,
  signed,
  tone,
  suffix,
  trailing,
  meta,
  category,
  member,
  extra,
  onClick,
  chevron,
  selected,
  leading,
  className,
}) => {
  const hasSecondLine = (meta && meta.length > 0) || category !== undefined || member || extra;
  const body = (
    <>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-baseline justify-between gap-3">
          <span className="min-w-0 break-words text-base text-main">{title}</span>
          <span className="shrink-0 text-right">
            {amount !== undefined ? <Money value={amount} signed={signed} tone={tone} suffix={suffix} /> : trailing}
          </span>
        </span>
        {hasSecondLine ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-sub">
            {meta && meta.length > 0 ? <span className="break-words">{meta.join(" · ")}</span> : null}
            {category !== undefined ? <CategoryChip category={category} /> : null}
            {member ? <MemberAvatar member={member} size={20} label={member.name} /> : null}
            {extra}
          </span>
        ) : null}
      </span>
      {chevron ? <ChevronRight size={20} strokeWidth={1.5} aria-hidden="true" className="shrink-0 self-center text-sub" /> : null}
    </>
  );
  const rowClass = `flex w-full min-h-[52px] items-start gap-3 py-2.5 text-left ${selected ? "bg-accent-subtle" : ""}`;
  return (
    <li className={`border-b border-subtle ${className ?? ""}`}>
      <div className="flex items-start gap-3">
        {leading ? <span className="pt-3">{leading}</span> : null}
        {onClick ? (
          <button type="button" onClick={onClick} className={`${rowClass} cursor-pointer active:bg-[var(--bg-surface-hover)]`}>
            {body}
          </button>
        ) : (
          <div className={rowClass}>{body}</div>
        )}
      </div>
    </li>
  );
};
