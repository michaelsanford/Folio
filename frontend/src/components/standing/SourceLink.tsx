import React from "react";
import { ExternalLink } from "lucide-react";
import type { ComparisonSource } from "../../types";

/** Where a published figure comes from and when it is of, in a new tab. */
export const SourceLink: React.FC<{ source: ComparisonSource }> = ({ source }) => (
  <a
    href={source.url}
    target="_blank"
    rel="noopener noreferrer"
    className="text-accent-subtle underline underline-offset-4 break-words"
  >
    {source.name}, {source.period}
    <ExternalLink className="ml-1 inline w-3.5 h-3.5 align-[-0.125em]" strokeWidth={1.75} aria-hidden="true" />
    <span className="sr-only"> (opens in a new tab)</span>
  </a>
);
