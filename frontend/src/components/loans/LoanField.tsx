import React, { useId } from "react";
import { fieldLabel } from "../common/ui";

export interface FieldControlProps {
  id: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
}

interface LoanFieldProps {
  label: React.ReactNode;
  /** A sentence under the control, in place of nothing when there is no error. */
  hint?: React.ReactNode;
  error?: string | null;
  /** Gets the props that tie the control to its label, hint and error. */
  children: (props: FieldControlProps) => React.ReactNode;
}

/** A labelled form field: the label, an optional hint and an inline error, all wired to the control. */
export const LoanField: React.FC<LoanFieldProps> = ({ label, hint, error, children }) => {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ");
  return (
    <div>
      <label htmlFor={id} className={fieldLabel}>
        {label}
      </label>
      {children({
        id,
        ...(error ? { "aria-invalid": true as const } : {}),
        ...(describedBy ? { "aria-describedby": describedBy } : {}),
      })}
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-sm text-negative break-words">
          {error}
        </p>
      )}
      {hint && (
        <p id={hintId} className="mt-1 text-xs text-sub break-words">
          {hint}
        </p>
      )}
    </div>
  );
};
