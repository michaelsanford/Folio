import React from "react";

/** An error shown next to the action that failed. */
export const InlineError: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <p role="alert" className="p-3 rounded-lg bg-negative-subtle text-sm text-negative break-words">
      {message}
    </p>
  ) : null;
