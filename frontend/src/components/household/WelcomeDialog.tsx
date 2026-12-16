import React, { useId, useRef, useState } from "react";
import type { Me, Relationship } from "../../types";
import { api, errorMessage } from "../../services/api";
import { Dialog } from "../common/Dialog";
import { fieldLabel, inputClass, primaryButton, secondaryButton } from "../common/ui";

interface WelcomeDialogProps {
  me: Me;
  /** Called after the name is saved (reload the session and members). */
  onSaved: () => void;
  /** "Not now": ask again next session. */
  onSkip: () => void;
}

const RELATIONSHIPS: ReadonlyArray<readonly [Relationship, string]> = [
  ["Self", "Myself, the household owner"],
  ["Partner", "Partner or spouse"],
  ["Dependent", "Dependent or child"],
  ["Roommate", "Roommate or housemate"],
  ["Other", "Other household member"],
];



/** A first guess at a name: the profile name, else the part of the email before the @. */
const suggestedName = (me: Me): string => {
  if (me.display_name) return me.display_name;
  const local = (me.email ?? "").split("@")[0].split(/[._+-]/)[0];
  return local ? local.charAt(0).toUpperCase() + local.slice(1) : "";
};

/**
 * Asked once, on first sign-in, of anyone the household doesn't know by name
 * yet: it names them everywhere ("Added by …", the "Mine" filter) and creates
 * their household member.
 */
export const WelcomeDialog: React.FC<WelcomeDialogProps> = ({ me, onSaved, onSkip }) => {
  const [name, setName] = useState(() => suggestedName(me));
  const [relationship, setRelationship] = useState<Relationship>(me.is_owner ? "Self" : "Other");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const formId = useId();
  const nameId = useId();
  const relationshipId = useId();
  const nameRef = useRef<HTMLInputElement>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    if (!name.trim()) {
      setError("Enter the name you’d like to go by.");
      nameRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api.people.welcome({ name: name.trim(), relationship });
      onSaved();
    } catch (err) {
      setError(`Couldn’t save your name. ${errorMessage(err)}`);
      setSaving(false);
    }
  };

  // Escape or the close button is "Not now"; a stray tap outside is ignored.
  return (
    <Dialog
      title="Welcome to Folio — what should we call you?"
      description="Your name shows on what you add and change, and links you to your accounts."
      size="sm"
      onClose={onSkip}
      dismissOnBackdrop={false}
      initialFocusRef={nameRef}
      footer={
        <>
          <button type="button" onClick={onSkip} className={secondaryButton}>
            Not now
          </button>
          <button type="submit" form={formId} disabled={saving} className={primaryButton}>
            {saving ? "Saving…" : "Continue"}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate className="space-y-5">
        {error && (
          <div role="alert" className="p-3 rounded-lg bg-negative-subtle text-sm text-negative break-words">
            {error}
          </div>
        )}

        <div>
          <label htmlFor={nameId} className={fieldLabel}>
            Your name
          </label>
          <input
            ref={nameRef}
            id={nameId}
            type="text"
            maxLength={100}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor={relationshipId} className={fieldLabel}>
            In this household you are
          </label>
          <select
            id={relationshipId}
            value={relationship}
            onChange={(e) => setRelationship(e.target.value as Relationship)}
            className={inputClass}
          >
            {RELATIONSHIPS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>
      </form>
    </Dialog>
  );
};
