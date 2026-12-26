import React, { useId, useRef, useState } from "react";
import { REGION_LABELS } from "../../constants/comparison";
import type { ComparisonRegion, FamilyType } from "../../types";
import { updateAboutMe } from "../../utils/aboutMe";
import { checkboxClass, fieldLabel, inputClass, secondaryButton, selectClass } from "../common/ui";
import {
  EMPTY_ABOUT,
  effectiveRegion,
  postalPrefix,
  readDraft,
  regionChoices,
  type AboutDraft,
  type AboutErrors,
} from "./aboutYou";

const FAMILY_TYPES: ReadonlyArray<readonly [FamilyType, string]> = [
  ["family", "A family (two or more people)"],
  ["person", "A person living on their own"],
];

const hint = "mt-1 text-sm text-sub break-words";
const errorText = "mt-1 text-base md:text-sm text-negative break-words";
const choice = "min-h-11 md:min-h-8 flex items-center gap-3 text-base md:text-sm text-main cursor-pointer";

interface AboutYouPanelProps {
  /** The dialog's Save button submits this form. */
  formId: string;
  draft: AboutDraft;
  setDraft: (draft: AboutDraft) => void;
  onSaved: () => void;
}

/** What the dashboard's comparison goes by: age, area, family and pension. All optional. */
export const AboutYouPanel: React.FC<AboutYouPanelProps> = ({ formId, draft, setDraft, onSaved }) => {
  const uid = useId();
  const [errors, setErrors] = useState<AboutErrors>({});
  const yearRef = useRef<HTMLInputElement>(null);
  const postalRef = useRef<HTMLInputElement>(null);

  const change = (patch: Partial<AboutDraft>) => setDraft({ ...draft, ...patch });
  const prefix = postalPrefix(draft.postalCode);
  const { defaultLabel, regions } = regionChoices(prefix);
  const isEmpty = JSON.stringify(draft) === JSON.stringify(EMPTY_ABOUT);

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const { errors: found, value } = readDraft(draft, new Date().getFullYear());
    setErrors(found);
    if (found.birthYear) yearRef.current?.focus();
    else if (found.postalCode) postalRef.current?.focus();
    else {
      updateAboutMe(value);
      onSaved();
    }
  };

  return (
    <form id={formId} onSubmit={save} noValidate className="flex flex-col gap-6">
      <p className="text-base md:text-sm text-main break-words">
        Only you can see this, not the rest of your household. Every field is optional.
      </p>

      <div>
        <label htmlFor={`${uid}-year`} className={fieldLabel}>
          Birth year
        </label>
        <input
          ref={yearRef}
          id={`${uid}-year`}
          type="text"
          inputMode="numeric"
          autoComplete="bday-year"
          maxLength={4}
          value={draft.birthYear}
          onChange={(e) => {
            setErrors({ ...errors, birthYear: undefined });
            change({ birthYear: e.target.value });
          }}
          aria-invalid={!!errors.birthYear}
          aria-describedby={`${uid}-year-hint${errors.birthYear ? ` ${uid}-year-error` : ""}`}
          className={inputClass}
        />
        {errors.birthYear && (
          <p id={`${uid}-year-error`} role="alert" className={errorText}>
            {errors.birthYear}
          </p>
        )}
        <p id={`${uid}-year-hint`} className={hint}>
          Used to compare you with families of your age
        </p>
      </div>

      <div>
        <label htmlFor={`${uid}-postal`} className={fieldLabel}>
          Postal code
        </label>
        <input
          ref={postalRef}
          id={`${uid}-postal`}
          type="text"
          autoComplete="postal-code"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={8}
          value={draft.postalCode}
          onChange={(e) => {
            setErrors({ ...errors, postalCode: undefined });
            change({ postalCode: e.target.value });
          }}
          // Leaving the field shows exactly what will be kept.
          onBlur={() => prefix && change({ postalCode: prefix })}
          aria-invalid={!!errors.postalCode}
          aria-describedby={`${uid}-postal-hint${errors.postalCode ? ` ${uid}-postal-error` : ""}`}
          className={inputClass}
        />
        {errors.postalCode && (
          <p id={`${uid}-postal-error`} role="alert" className={errorText}>
            {errors.postalCode}
          </p>
        )}
        <p id={`${uid}-postal-hint`} className={hint}>
          Folio keeps only the first three characters{prefix ? ` (${prefix})` : ""}. They name an area, not your address.
        </p>
      </div>

      <div>
        <label htmlFor={`${uid}-region`} className={fieldLabel}>
          Compare with
        </label>
        <select
          id={`${uid}-region`}
          value={effectiveRegion(draft)}
          onChange={(e) => change({ region: e.target.value as ComparisonRegion | "" })}
          className={selectClass}
        >
          <option value="">{defaultLabel}</option>
          {regions.map((r) => (
            <option key={r} value={r}>
              {REGION_LABELS[r]}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="min-w-0">
        <legend className={fieldLabel}>Compare me as</legend>
        {FAMILY_TYPES.map(([value, label]) => (
          <label key={value} className={choice}>
            <input
              type="radio"
              name={`${uid}-family`}
              checked={draft.familyType === value}
              onChange={() => change({ familyType: value })}
              className="size-5 md:size-4 shrink-0 accent-[var(--accent-primary)] cursor-pointer"
            />
            {label}
          </label>
        ))}
      </fieldset>

      <div>
        <label className={choice}>
          <input
            type="checkbox"
            checked={draft.pension}
            onChange={(e) => change({ pension: e.target.checked })}
            aria-describedby={`${uid}-pension-hint`}
            className={`${checkboxClass} shrink-0`}
          />
          I have a workplace pension whose value isn't in Folio
        </label>
        <p id={`${uid}-pension-hint`} className={hint}>
          Its value is on your annual pension statement: the account balance for a defined contribution plan, or the
          transfer (commuted) value for a defined benefit plan. Your plan administrator can tell you too. Once you add it
          as an account, untick this.
        </p>
      </div>

      <div>
        <button
          type="button"
          disabled={isEmpty}
          onClick={() => {
            setErrors({});
            setDraft(EMPTY_ABOUT);
          }}
          className={`${secondaryButton} -ml-4`}
        >
          Clear all of this
        </button>
        <p className={hint}>Nothing changes until you save</p>
      </div>
    </form>
  );
};
