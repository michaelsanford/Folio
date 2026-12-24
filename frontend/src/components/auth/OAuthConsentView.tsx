import React, { useEffect, useId, useState } from "react";
import { Lock, AlertTriangle } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import type { OAuthAuthorizeContext } from "../../types";
import { FolioMark } from "../common/FolioMark";
import {
  checkboxClass,
  infoChip,
  loneText,
  primaryButton,
  secondaryButton,
  sectionSub,
  sectionTitle,
} from "../common/ui";

interface OAuthConsentViewProps {
  search: string;
  onCancelToApp: () => void;
}

const ROLE_LABELS: Record<string, string> = {
  OWNER: "Owner",
  MEMBER: "Can edit",
  VIEWER: "View only",
};

/** OAuth 2.1 consent screen shown when ChatGPT, Claude, or Antigravity connects to Folio. */
export const OAuthConsentView: React.FC<OAuthConsentViewProps> = ({ search, onCancelToApp }) => {
  const baseId = useId();
  const [context, setContext] = useState<OAuthAuthorizeContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [allowWrite, setAllowWrite] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api.oauth
      .getAuthorizeContext(search)
      .then((ctx) => {
        if (cancelled) return;
        setContext(ctx);
        setAllowWrite(false); // Changing data is always the person's own choice.
      })
      .catch((err) => {
        if (cancelled) return;
        setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [search]);

  const handleDecision = async (approved: boolean) => {
    if (!context || submitting) return;
    setSubmitting(true);
    setError(null);
    const params = new URLSearchParams(search);
    const grantedScopes = ["mcp:read"];
    if (allowWrite && context.can_grant_write) {
      grantedScopes.push("mcp:write");
    }
    try {
      const res = await api.oauth.submitDecision({
        approved,
        response_type: params.get("response_type") || "code",
        client_id: context.client_id,
        redirect_uri: context.redirect_uri,
        code_challenge: params.get("code_challenge") || "",
        code_challenge_method: params.get("code_challenge_method") || "S256",
        granted_scopes: grantedScopes,
        resource: params.get("resource") || undefined,
        state: context.state || undefined,
      });
      window.location.assign(res.redirect_to);
    } catch (err) {
      setError(errorMessage(err));
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-canvas flex items-center justify-center p-4 md:p-8">
      <div className="w-full max-w-lg rounded-2xl bg-surface elevation-3 p-6 md:p-8 space-y-6">
        <div className="flex items-center gap-3">
          <FolioMark className="size-9 shrink-0" />
          <div className="min-w-0">
            <h1 className={sectionTitle}>Connect AI assistant to Folio</h1>
            <p className={sectionSub}>Review the permissions this app is requesting.</p>
          </div>
        </div>

        {loading && (
          <div role="status" className={`py-8 text-center ${loneText}`}>
            Checking authorization request…
          </div>
        )}

        {!loading && error && (
          <div role="alert" className="space-y-4">
            <div className="rounded-lg bg-warning-subtle p-4 flex items-start gap-3 text-main text-sm">
              <AlertTriangle className="size-5 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0 break-words">{error}</div>
            </div>
            <div className="flex justify-end">
              <button type="button" onClick={onCancelToApp} className={secondaryButton}>
                Return to Folio
              </button>
            </div>
          </div>
        )}

        {!loading && context && !error && (
          <>
            <div className="rounded-xl bg-surface-subtle p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 text-base font-semibold text-main break-words">
                  {context.client_name}
                </div>
                <span className={`${infoChip} bg-surface`}>Unverified name</span>
              </div>
              <p className="text-sm text-sub break-words">
                The app chose this name itself, and Folio can&rsquo;t confirm who is behind it. Approve
                only if you just started connecting it and recognize the address below.
              </p>
              <p className="text-sm text-sub break-words">
                Access goes to <strong className="text-main break-all">{context.redirect_host}</strong>
              </p>
              <p className="text-sm text-sub break-words">
                Signed in as <strong className="text-main">{context.user_label}</strong> (
                {ROLE_LABELS[context.user_role] || context.user_role})
              </p>
            </div>

            <fieldset className="space-y-3">
              <legend className="text-sm font-semibold text-main mb-2">Permissions</legend>
              <div className="flex items-start gap-3 p-3 rounded-lg bg-surface-subtle">
                <input
                  id={`${baseId}-read`}
                  type="checkbox"
                  checked
                  disabled
                  readOnly
                  className={`${checkboxClass} mt-0.5`}
                />
                <label htmlFor={`${baseId}-read`} className="min-w-0">
                  <span className="block text-sm font-semibold text-main">
                    Read financial data (mcp:read)
                  </span>
                  <span className="block text-sm text-sub">
                    Accounts, transactions, budgets, loans, goals, CRA limits, and investments.
                  </span>
                </label>
              </div>

              <div
                className={`flex items-start gap-3 p-3 rounded-lg bg-surface-subtle ${
                  context.can_grant_write ? "" : "opacity-60"
                }`}
              >
                <input
                  id={`${baseId}-write`}
                  type="checkbox"
                  checked={allowWrite && context.can_grant_write}
                  disabled={!context.can_grant_write}
                  onChange={(e) => setAllowWrite(e.target.checked)}
                  className={`${checkboxClass} mt-0.5`}
                />
                <label
                  htmlFor={`${baseId}-write`}
                  className={`min-w-0 ${context.can_grant_write ? "cursor-pointer" : ""}`}
                >
                  <span className="block text-sm font-semibold text-main">
                    Create, edit and delete data (mcp:write)
                  </span>
                  <span className="block text-sm text-sub">
                    {context.can_grant_write
                      ? "Add, edit or delete transactions, categories, rules, budgets, goals, loan terms, and holdings, and add or edit accounts. Closed years and people management stay locked."
                      : "Unavailable because your account is View only."}
                  </span>
                </label>
              </div>
            </fieldset>

            <div className="flex items-start gap-2.5 text-sm text-sub">
              <Lock className="size-4 shrink-0 mt-0.5" aria-hidden="true" />
              <p className="break-words">
                Your household privacy settings (Private and Totals only accounts) apply to every
                request. You can revoke access anytime under Your profile &rarr; AI &amp; MCP.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleDecision(false)}
                className={secondaryButton}
              >
                Deny
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleDecision(true)}
                className={primaryButton}
              >
                {submitting ? "Connecting…" : "Approve"}
              </button>
            </div>
          </>
        )}
      </div>
    </main>
  );
};
