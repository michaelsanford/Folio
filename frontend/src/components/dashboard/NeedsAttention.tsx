import React, { useState } from "react";
import { useFormatPrefs } from "../../hooks/useFormatPrefs";
import { useCanEdit } from "../../hooks/useSession";
import type { AttentionResponse } from "../../types";
import { RouteLink } from "../common/RouteLink";
import { secondaryButton, section, sectionTitle } from "../common/ui";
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
      <ul id="needs-attention-list">
        {(all ? lines : lines.slice(0, FIRST_SHOWN)).map((line) => (
          <li key={line.key}>
            <RouteLink
              view={line.view}
              params={line.params}
              className="flex w-fit max-w-full items-center min-h-11 md:min-h-9 py-1 text-base text-main underline underline-offset-4 decoration-[var(--text-secondary)] break-words"
            >
              <span className="min-w-0 break-words">{line.text}</span>
            </RouteLink>
          </li>
        ))}
      </ul>
      {lines.length > FIRST_SHOWN && (
        <button
          type="button"
          aria-expanded={all}
          aria-controls="needs-attention-list"
          onClick={() => setAll((open) => !open)}
          className={`${secondaryButton} -ml-4`}
        >
          {all ? "Show fewer" : `Show all (${lines.length})`}
        </button>
      )}
    </section>
  );
};
