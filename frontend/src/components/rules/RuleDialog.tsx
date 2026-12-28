import React, { useId, useState } from "react";
import type { Account, CategorizationRule, Category, RulePatternType } from "../../types";
import { api, errorMessage } from "../../services/api";
import { accountOptionName, isOpenAccount } from "../../utils/accounts";
import { NumberField } from "../common/NumberField";
import { Picker } from "../common/Picker";
import { Dialog } from "../common/Dialog";
import { fieldLabel, inputClass, primaryButton, secondaryButton } from "../common/ui";
import { PATTERN_TYPE_LABELS } from "./patternTypes";

/** Stands for the limit to an account this person can't see: its id stays out of the form. */
const HIDDEN_ACCOUNT = "hidden";

interface RuleDialogProps {
  /** The rule to edit; omit to create one. */
  rule?: CategorizationRule | null;
  categories: Category[];
  /** The accounts this person sees in detail; closed ones only name an existing limit. */
  accounts: Account[];
  onClose: () => void;
  onSaved: (rule: CategorizationRule) => void;
}

/** Create or edit a categorization rule. Mount it to open it. */
export const RuleDialog: React.FC<RuleDialogProps> = ({ rule, categories, accounts, onClose, onSaved }) => {
  const uid = useId();
  const formId = `${uid}-rule`;
  const limit = rule?.target_account_id ?? "";
  const limitIsHidden = !!limit && !accounts.some((a) => a.id === limit);

  const [pattern, setPattern] = useState(rule?.pattern ?? "");
  const [patternType, setPatternType] = useState<RulePatternType>(rule?.pattern_type ?? "CONTAINS");
  const [priority, setPriority] = useState<number | null>(rule?.priority ?? 10);
  const [categoryId, setCategoryId] = useState(rule?.category_id ?? categories[0]?.id ?? "");
  const [payee, setPayee] = useState(rule?.normalized_payee_override ?? "");
  // null: left as it was, so the server keeps whatever limit the rule has.
  const [accountChoice, setAccountChoice] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    setIsSaving(true);
    setError(null);
    const fields = {
      category_id: categoryId,
      pattern,
      pattern_type: patternType,
      priority: priority ?? 10,
      normalized_payee_override: payee,
      ...(accountChoice !== null && accountChoice !== HIDDEN_ACCOUNT
        ? { target_account_id: accountChoice || null }
        : {}),
    };
    try {
      onSaved(rule ? await api.updateRule(rule.id, fields) : await api.createRule(fields));
    } catch (err) {
      setError(`Couldn't save the rule. ${errorMessage(err)}`);
      setIsSaving(false);
    }
  };

  return (
    <Dialog
      title={rule ? "Edit rule" : "New rule"}
      description={
        rule
          ? "Changes apply to transactions classified from now on; ones already categorized stay as they are."
          : undefined
      }
      size="md"
      onClose={onClose}
      dismissOnBackdrop={false}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Cancel
          </button>
          <button
            type="submit"
            form={formId}
            disabled={isSaving}
            className={`${primaryButton} disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {isSaving ? "Saving…" : rule ? "Save changes" : "Save rule"}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-4 text-base md:text-sm">
          <div>
            <label htmlFor={`${uid}-pattern`} className={fieldLabel}>Pattern (keyword or regex)</label>
            <input
              id={`${uid}-pattern`}
              type="text"
              placeholder="NETFLIX"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              className={`${inputClass} font-mono`}
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor={`${uid}-type`} className={fieldLabel}>Match type</label>
              <select
                id={`${uid}-type`}
                aria-describedby={patternType === "CONTAINS" ? `${uid}-type-hint` : undefined}
                value={patternType}
                onChange={(e) => setPatternType(e.target.value as RulePatternType)}
                className={inputClass}
              >
                {Object.entries(PATTERN_TYPE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
              {patternType === "CONTAINS" && (
                <p id={`${uid}-type-hint`} className="mt-1 text-sm text-sub">
                  Matches from the start of a word: ESSO finds ESSO1234, not ESPRESSO
                </p>
              )}
            </div>

            <div>
              <label htmlFor={`${uid}-priority`} className={fieldLabel}>Priority (1 is highest)</label>
              <NumberField
                id={`${uid}-priority`}
                integer
                min="1"
                placeholder="10"
                value={priority}
                onValueChange={setPriority}
                className={`${inputClass} tabular-nums`}
              />
            </div>
          </div>

          <Picker
            id={`${uid}-category`}
            variant="field"
            label="Category"
            value={categoryId}
            onChange={setCategoryId}
            options={categories.map((c) => ({ value: c.id, category: c }))}
          />

          <div>
            <label htmlFor={`${uid}-payee`} className={fieldLabel}>Payee override (optional)</label>
            <input
              id={`${uid}-payee`}
              type="text"
              placeholder="Netflix"
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor={`${uid}-account`} className={fieldLabel}>Only for one account (optional)</label>
            <select
              id={`${uid}-account`}
              value={accountChoice ?? (limitIsHidden ? HIDDEN_ACCOUNT : limit)}
              onChange={(e) => setAccountChoice(e.target.value)}
              className={inputClass}
            >
              <option value="">Any account</option>
              {limitIsHidden && <option value={HIDDEN_ACCOUNT}>An account you can't see (keep as is)</option>}
              {accounts
                .filter((a) => isOpenAccount(a) || a.id === limit)
                .map((a) => (
                <option key={a.id} value={a.id}>
                  {accountOptionName(a)}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-base text-negative break-words">
            {error}
          </p>
        )}
      </form>
    </Dialog>
  );
};
