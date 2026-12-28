import React from "react";
import { Tag as TagIcon } from "lucide-react";
import type { TagRef } from "../../types";
import { categoryColorClass } from "../../constants/categoryStyle";

/** Like a category chip: the colour is on the icon only, so the name keeps full contrast. */
export const tagChipClass =
  "inline-flex max-w-full items-center gap-1.5 rounded-full bg-surface-subtle px-2.5 py-0.5 text-sm text-main break-words";

export const TagMark: React.FC<{ color: string | null }> = ({ color }) => (
  <TagIcon size={14} strokeWidth={1.75} aria-hidden="true" className={`shrink-0 ${categoryColorClass(color)}`} />
);

export const TagChip: React.FC<{ tag: Pick<TagRef, "name" | "color"> }> = ({ tag }) => (
  <span className={tagChipClass}>
    <TagMark color={tag.color} />
    <span className="min-w-0 break-words">{tag.name}</span>
  </span>
);
