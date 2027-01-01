import React, { useState } from "react";
import { useFormatPrefs } from "../../hooks/useFormatPrefs";
import { useCanEdit } from "../../hooks/useSession";
import type { AttentionResponse } from "../../types";
import { secondaryButton, section, sectionTitle } from "../common/ui";
import { AttentionRow } from "./AttentionRow";
import { attentionLine } from "./attentionText";

export const FIRST_SHOWN = 5;

interface NeedsAttentionProps {
  attention: AttentionResponse | null;
  /** The current month's name, when the dashboard is showing another one. */
  budgetMonth?: string;
}

/** Things worth a look today, each leading to where it is fixed. Draws nothing when there are none. */
export const NeedsAttention: React.FC<NeedsAttentionProps> = ({ attention, budgetMonth }) => {
  useFormatPrefs();
  const canEdit = useCanEdit();
  const [all, setAll] = useState(false);

  const lines = (attention?.items ?? [])
    // Someone who can only view can't fix these.
    .filter((item) => canEdit || (item.kind !== "uncategorized" && item.kind !== "stale_account"))
    .flatMap((item) => attentionLine(item, attention!.currency, budgetMonth) ?? []);
  if (lines.length === 0) return null;

  return (
    <section className={section} aria-labelledby="needs-attention">
      <h2 id="needs-attention" className={`${sectionTitle} mb-2`}>
        Needs attention
      </h2>
      <ul
        id="needs-attention-list"
        className="border-y border-subtle divide-y divide-[var(--border-subtle)]"
      >
        {(all ? lines : lines.slice(0, FIRST_SHOWN)).map((line) => (
          <li key={line.key}>
            <AttentionRow line={line} />
          </li>
        ))}
      </ul>
      {lines.length > FIRST_SHOWN && (
        <button
          type="button"
          aria-expanded={all}
          aria-controls="needs-attention-list"
          onClick={() => setAll((open) => !open)}
          className={`${secondaryButton} mt-1 -ml-4`}
        >
          {all ? "Show fewer" : `Show all (${lines.length})`}
        </button>
      )}
    </section>
  );
};
