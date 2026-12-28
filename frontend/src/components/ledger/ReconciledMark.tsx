import React from "react";
import { CircleCheck } from "lucide-react";

/** A row that has been checked against a statement. Spans only: it sits inside row buttons. */
export const ReconciledMark: React.FC = () => (
  <span role="img" aria-label="Reconciled" title="Reconciled" className="inline-flex align-middle text-sub">
    <CircleCheck size={14} strokeWidth={1.5} aria-hidden="true" />
  </span>
);
