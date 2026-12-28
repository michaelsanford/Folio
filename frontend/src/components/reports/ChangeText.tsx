import React from "react";
import type { ReportChange } from "./reportText";

/** A change in words and sign; the colour only repeats whether it is good news. */
export const ChangeText: React.FC<{ change: ReportChange }> = ({ change }) => {
  if (change.good === null) return <span className="text-sub">{change.text}</span>;
  return (
    <span className={`font-semibold tabular-nums break-words ${change.good ? "text-positive" : "text-negative"}`}>
      <span aria-hidden="true">{change.direction === "up" ? "▲" : "▼"} </span>
      {change.text}
      <span className="sr-only">, {change.good ? "better" : "worse"}</span>
    </span>
  );
};
