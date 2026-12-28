import React, { useState } from "react";
import { validDay } from "../reports/reportParams";
import { fieldLabel, inputClass } from "../common/ui";

/** Keeps what is being typed; only a whole, real date is passed on. */
export const StatementDateField: React.FC<{
  value: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}> = ({ value, disabled, onChange }) => {
  const [typed, setTyped] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    setTyped(value);
  }
  return (
    <div className="min-w-0 flex-1 basis-40">
      <label htmlFor="reconcile-date" className={fieldLabel}>
        Statement date
      </label>
      <input
        id="reconcile-date"
        type="date"
        min="1900-01-01"
        max="2100-12-31"
        disabled={disabled}
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          if (validDay(e.target.value)) onChange(e.target.value);
        }}
        onBlur={() => {
          if (!validDay(typed)) setTyped(value);
        }}
        className={inputClass}
      />
    </div>
  );
};
