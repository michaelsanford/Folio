import React, { useId, useMemo, useState } from "react";
import type { Account, AccountType } from "../../types";
import { api, errorMessage } from "../../services/api";
import {
  ACCOUNT_CATEGORY_LABELS,
  CANADIAN_ACCOUNT_TYPES,
  type AccountCategoryGroup,
} from "../../constants/canadianAccountTypes";

import { compactSelectClass, labelText, primaryButton, secondaryButton } from "../common/ui";

// Kept as exports for existing importers; 44px and 16px on phones (see ui.ts).
export { compactSelectClass };
export const compactInputClass =
  "h-11 md:h-9 px-2.5 rounded-t-lg rounded-b-none border-0 border-b-2 border-default bg-surface-subtle text-base md:text-sm text-main placeholder:text-sub focus:outline-none focus:border-[var(--accent-primary)]";

const CATEGORY_ORDER: AccountCategoryGroup[] = ["CASH", "REGISTERED", "INVESTMENT", "DEBT", "ASSET"];

/** Where an imported account's rows go: an existing account, or a new one described here. */
export interface AccountResolutionDraft {
  mode: "create" | "existing";
  /** The file matches a closed account and nothing has been chosen yet. */
  undecided?: boolean;
  existing_account_id: string;
  /** Sent when creating, so retrying an import never makes the account twice. */
  client_account_id: string;
  name: string;
  type: AccountType;
  institution: string;
  account_number_mask: string;
  currency: string;
}

/** A random UUID. `crypto.randomUUID` is missing when Folio is served over plain http. */
export function newClientId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

/** Asks, inline, before an edited import review is thrown away. */
export const DiscardPrompt: React.FC<{
  onDiscard: () => void;
  onKeep: () => void;
  message?: string;
  keepLabel?: string;
}> = ({ onDiscard, onKeep, message = "Discard your changes to this import?", keepLabel = "Keep editing" }) => (
  <div
    role="alert"
    className="px-4 py-3 rounded-lg bg-warning-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-base md:text-sm"
  >
    <span className="text-main">{message}</span>
    <div className="flex items-center gap-2 justify-end">
      <button type="button" onClick={onKeep} className={`flex-1 sm:flex-none ${secondaryButton}`}>
        {keepLabel}
      </button>
      <button type="button" onClick={onDiscard} className={`flex-1 sm:flex-none ${primaryButton}`}>
        Discard
      </button>
    </div>
  </div>
);

interface DestinationSelectProps {
  id: string;
  draft: AccountResolutionDraft;
  accounts: Account[];
  onChange: (patch: Partial<AccountResolutionDraft>) => void;
}

/** "Create new account" or one of `accounts`. */
export const DestinationSelect: React.FC<DestinationSelectProps> = ({ id, draft, accounts, onChange }) => (
  <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
    <label htmlFor={id} className={`${labelText} shrink-0`}>
      Destination
    </label>
    <select
      id={id}
      value={
        draft.undecided ? "" : draft.mode === "existing" && draft.existing_account_id ? draft.existing_account_id : "create"
      }
      onChange={(e) => {
        const val = e.target.value;
        onChange(
          val === "create"
            ? { mode: "create", undecided: false, existing_account_id: "", client_account_id: newClientId() }
            : { mode: "existing", undecided: false, existing_account_id: val }
        );
      }}
      className={`min-w-0 max-w-full flex-1 md:flex-none ${compactSelectClass}`}
    >
      {draft.undecided && (
        <option value="" disabled>
          Choose where it goes
        </option>
      )}
      <option value="create">Create new account</option>
      {accounts.map((acc) => (
        <option key={acc.id} value={acc.id}>
          {acc.name}
          {acc.account_number_mask ? ` (${acc.account_number_mask})` : ""}
        </option>
      ))}
    </select>
  </div>
);

/** Offers to reopen the closed account a file looks like, rather than making it twice. */
export const ClosedAccountPrompt: React.FC<{
  accountId: string;
  name: string;
  /** Carries on with the import, the account now open. */
  onReopened: () => void | Promise<void>;
}> = ({ accountId, name, onReopened }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reopen = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.reopenAccount(accountId);
    } catch (err) {
      setError(`Couldn't reopen ${name}. ${errorMessage(err)}`);
      setBusy(false);
      return;
    }
    await onReopened();
    setBusy(false);
  };

  return (
    <div className="px-4 py-3 rounded-lg bg-warning-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-base md:text-sm">
      <div className="min-w-0">
        <p className="text-main break-words">This looks like {name}, which is closed. Reopen it to import.</p>
        {error && (
          <p role="alert" className="mt-1 text-negative break-words">
            {error}
          </p>
        )}
      </div>
      <button
        type="button"
        aria-label={`Reopen ${name}`}
        disabled={busy}
        aria-busy={busy}
        onClick={() => void reopen()}
        className={`${primaryButton} disabled:opacity-50`}
      >
        {busy ? "Reopening…" : "Reopen"}
      </button>
    </div>
  );
};

interface NewAccountFieldsProps {
  draft: AccountResolutionDraft;
  /** Names the account in the fields' accessible labels. */
  label: string;
  onChange: (patch: Partial<AccountResolutionDraft>) => void;
  /** Limit the type list, e.g. to investment and registered accounts. */
  allowedTypes?: (type: AccountType) => boolean;
}

/** Name, type, institution and currency for an account the import will create. */
export const NewAccountFields: React.FC<NewAccountFieldsProps> = ({ draft, label, onChange, allowedTypes }) => {
  const groupedAccountTypes = useMemo(() => {
    const groups: Record<AccountCategoryGroup, { type: AccountType; name: string }[]> = {
      CASH: [],
      REGISTERED: [],
      INVESTMENT: [],
      DEBT: [],
      ASSET: [],
    };
    (Object.values(CANADIAN_ACCOUNT_TYPES) as Array<(typeof CANADIAN_ACCOUNT_TYPES)[AccountType]>).forEach(
      (meta) => {
        if (!allowedTypes || allowedTypes(meta.type)) {
          groups[meta.category].push({ type: meta.type, name: meta.name });
        }
      }
    );
    return groups;
  }, [allowedTypes]);

  const ids = { name: useId(), type: useId(), institution: useId(), currency: useId() };

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-4 gap-y-3 pl-0 sm:pl-6">
      <div>
        <label htmlFor={ids.name} className={`block ${labelText} mb-1`}>Name</label>
        <input
          id={ids.name}
          type="text"
          value={draft.name}
          maxLength={100}
          aria-label={`Account name for ${label}`}
          onChange={(e) => onChange({ name: e.target.value })}
          className={`w-full ${compactInputClass}`}
        />
      </div>

      <div>
        <label htmlFor={ids.type} className={`block ${labelText} mb-1`}>Type</label>
        <select
          id={ids.type}
          value={draft.type}
          aria-label={`Account type for ${label}`}
          onChange={(e) => onChange({ type: e.target.value as AccountType })}
          className={`w-full ${compactSelectClass}`}
        >
          {CATEGORY_ORDER.filter((group) => groupedAccountTypes[group].length > 0).map((group) => (
            <optgroup key={group} label={ACCOUNT_CATEGORY_LABELS[group]}>
              {groupedAccountTypes[group].map((opt) => (
                <option key={opt.type} value={opt.type}>
                  {opt.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </div>

      <div>
        <label htmlFor={ids.institution} className={`block ${labelText} mb-1`}>Institution</label>
        <input
          id={ids.institution}
          type="text"
          value={draft.institution}
          maxLength={100}
          placeholder="Optional (e.g. RBC)"
          aria-label={`Institution for ${label}`}
          onChange={(e) => onChange({ institution: e.target.value })}
          className={`w-full ${compactInputClass}`}
        />
      </div>

      <div>
        <label htmlFor={ids.currency} className={`block ${labelText} mb-1`}>Currency</label>
        <input
          id={ids.currency}
          type="text"
          value={draft.currency}
          maxLength={3}
          aria-label={`Currency for ${label}`}
          onChange={(e) => onChange({ currency: e.target.value.toUpperCase() })}
          className={`w-full uppercase ${compactInputClass}`}
        />
      </div>
    </div>
  );
};
