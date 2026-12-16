import React, { useId } from "react";

type NativeInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "type" | "value" | "onChange" | "defaultValue"
>;

export interface NumberFieldProps extends NativeInputProps {
  /** `null` renders an empty field, so the user can clear it and type afresh. */
  value: number | null;
  onValueChange: (value: number | null) => void;
  /** Parse as a whole number (terms, priorities) instead of a decimal. */
  integer?: boolean;
  /** Marks the field invalid and links this message to it (shown by the caller, or by `errorId`). */
  error?: string;
}

/** Parses a number input's text; an empty or unparsable field is `null`, never 0. */
export function parseNumberInput(raw: string, integer = false): number | null {
  if (raw.trim() === "") return null;
  const parsed = integer ? parseInt(raw, 10) : parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * A numeric input that can be left blank. Controlling an input with
 * `parseFloat(v) || 0` snaps a cleared field back to 0, so typing "13" after
 * deleting the 0 gives "013". Callers store `null` for blank and decide what a
 * blank means when they save (usually `?? 0`).
 */
export const NumberField: React.FC<NumberFieldProps> = ({
  value,
  onValueChange,
  integer = false,
  inputMode,
  error,
  id,
  "aria-describedby": describedBy,
  ...rest
}) => {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const errorId = `${fieldId}-error`;
  const described = [describedBy, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return (
    <>
      <input
        {...rest}
        id={fieldId}
        type="number"
        inputMode={inputMode ?? (integer ? "numeric" : "decimal")}
        value={value ?? ""}
        aria-invalid={error ? true : rest["aria-invalid"]}
        aria-describedby={described}
        onChange={(e) => onValueChange(parseNumberInput(e.target.value, integer))}
      />
      {error ? (
        <span id={errorId} className="block mt-1 text-sm text-danger break-words">
          {error}
        </span>
      ) : null}
    </>
  );
};
