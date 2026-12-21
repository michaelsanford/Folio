import React, { useCallback, useEffect, useId, useState } from "react";
import { Check, Copy, KeyRound, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { useCanEdit } from "../../hooks/useSession";
import type { McpAccessResponse } from "../../types";
import {
  checkboxClass,
  dangerIconButton,
  fieldLabel,
  hairline,
  infoChip,
  inputClass,
  primaryButton,
  secondaryButton,
  sectionSub,
  selectClass,
} from "../common/ui";

const EXPIRY_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ["30", "30 days"],
  ["90", "90 days"],
  ["365", "1 year"],
  ["never", "No expiration"],
];

function formatDate(iso?: string | null): string {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleDateString();
  } catch {
    return iso;
  }
}

/** Manage OAuth 2.1 app grants, Personal Access Tokens, and client setup snippets. */
export const McpAccessPanel: React.FC = () => {
  const canEdit = useCanEdit();
  const baseId = useId();
  const endpointUrl =
    typeof window !== "undefined" ? `${window.location.origin}/mcp` : "https://your-folio-host/mcp";

  const [access, setAccess] = useState<McpAccessResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [label, setLabel] = useState("");
  const [allowWrite, setAllowWrite] = useState(false);
  const [expiry, setExpiry] = useState("90");
  const [creating, setCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAccess = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setAccess(await api.mcp.getAccess());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccess();
  }, [loadAccess]);

  const copyText = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Clipboard may be blocked in non-HTTPS contexts; text remains selectable.
    }
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = label.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setError(null);
    setCreatedToken(null);
    const scopes = allowWrite && canEdit ? ["mcp:read", "mcp:write"] : ["mcp:read"];
    const expires_in_days = expiry === "never" ? null : Number(expiry);
    try {
      const created = await api.mcp.createToken({
        label: trimmed,
        scopes,
        expires_in_days,
      });
      setCreatedToken(created.token);
      setLabel("");
      setAllowWrite(false);
      await loadAccess();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeToken = async (tokenId: string) => {
    setBusyId(tokenId);
    setError(null);
    try {
      await api.mcp.revokeToken(tokenId);
      await loadAccess();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeGrant = async (familyId: string) => {
    setBusyId(familyId);
    setError(null);
    try {
      await api.mcp.revokeGrant(familyId);
      await loadAccess();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const agySnippet = JSON.stringify(
    {
      mcpServers: {
        folio: {
          url: endpointUrl,
          headers: { Authorization: "Bearer folio_pat_YOUR_TOKEN" },
        },
      },
    },
    null,
    2
  );

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="rounded-lg bg-warning-subtle p-3 text-sm text-main break-words">
          {error}
        </div>
      )}

      {/* Remote Endpoint & Setup */}
      <section className="space-y-3">
        <div>
          <h3 className="text-base font-semibold text-main">Remote MCP endpoint</h3>
          <p className={sectionSub}>
            Connect ChatGPT, Claude, or Antigravity using Streamable HTTP.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-subtle p-3">
          <code className="flex-1 min-w-0 text-sm text-main break-all">{endpointUrl}</code>
          <button
            type="button"
            onClick={() => void copyText("endpoint", endpointUrl)}
            className={secondaryButton}
          >
            {copiedId === "endpoint" ? (
              <>
                <Check className="size-4" aria-hidden="true" />
                Copied
              </>
            ) : (
              <>
                <Copy className="size-4" aria-hidden="true" />
                Copy URL
              </>
            )}
          </button>
        </div>

        <details className="rounded-lg bg-surface-subtle p-3">
          <summary className="text-sm font-semibold text-main cursor-pointer">
            Client setup examples (ChatGPT, Claude, Antigravity)
          </summary>
          <div className="mt-3 space-y-3 text-sm text-sub break-words">
            <p>
              <strong className="text-main">ChatGPT &amp; Claude (web / Desktop):</strong> Add a
              custom remote MCP connector with the URL above and complete the Folio sign-in and
              consent prompt (OAuth 2.1).
            </p>
            <div>
              <p className="mb-1.5">
                <strong className="text-main">Antigravity (mcp_config.json):</strong> Create a
                Personal Access Token below and add:
              </p>
              <pre className="p-3 rounded-lg bg-surface text-xs text-main whitespace-pre-wrap break-all">
                {agySnippet}
              </pre>
            </div>
          </div>
        </details>
      </section>

      {/* Connected OAuth Apps */}
      <section className={`pt-5 ${hairline} space-y-3`}>
        <h3 className="text-base font-semibold text-main">Connected apps (OAuth)</h3>
        {loading && <p className="text-sm text-sub">Loading connections…</p>}
        {!loading && (!access || access.grants.length === 0) && (
          <p className="text-sm text-sub">No connected OAuth apps yet.</p>
        )}
        {!loading && access && access.grants.length > 0 && (
          <ul className="divide-y divide-[var(--border-subtle)]">
            {access.grants.map((grant) => (
              <li
                key={grant.family_id}
                className="py-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-main break-words">
                      {grant.client_name}
                    </span>
                    <span className={`${infoChip} bg-surface-subtle`}>
                      {grant.scopes.includes("mcp:write") ? "Read & write" : "Read only"}
                    </span>
                  </div>
                  <p className="text-xs text-sub">
                    Connected {formatDate(grant.created_at)} &middot; Last used{" "}
                    {formatDate(grant.last_used_at)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyId === grant.family_id}
                  onClick={() => void handleRevokeGrant(grant.family_id)}
                  className={dangerIconButton}
                  aria-label={`Revoke ${grant.client_name}`}
                  title={`Revoke ${grant.client_name}`}
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Personal Access Tokens */}
      <section className={`pt-5 ${hairline} space-y-4`}>
        <div>
          <h3 className="text-base font-semibold text-main">Personal Access Tokens</h3>
          <p className={sectionSub}>
            For Antigravity, Claude Code, or scripts that send an Authorization Bearer header.
          </p>
        </div>

        {createdToken && (
          <div role="status" className="rounded-lg bg-warning-subtle p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-main">
              <KeyRound className="size-4 shrink-0" aria-hidden="true" />
              <span>Copy your new token now — it will not be shown again.</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <code className="flex-1 min-w-0 text-sm text-main break-all">{createdToken}</code>
              <button
                type="button"
                onClick={() => void copyText("new-token", createdToken)}
                className={secondaryButton}
              >
                {copiedId === "new-token" ? (
                  <>
                    <Check className="size-4" aria-hidden="true" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="size-4" aria-hidden="true" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleCreateToken(e)} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${baseId}-label`} className={fieldLabel}>
                Token label
              </label>
              <input
                id={`${baseId}-label`}
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Antigravity laptop"
                maxLength={120}
                required
                className={inputClass}
              />
            </div>
            <div>
              <label htmlFor={`${baseId}-expiry`} className={fieldLabel}>
                Expiration
              </label>
              <select
                id={`${baseId}-expiry`}
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
                className={selectClass}
              >
                {EXPIRY_OPTIONS.map(([val, text]) => (
                  <option key={val} value={val}>
                    {text}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label
            className={`inline-flex items-center gap-2.5 text-sm text-main ${
              canEdit ? "cursor-pointer" : "opacity-60"
            }`}
          >
            <input
              type="checkbox"
              checked={allowWrite && canEdit}
              disabled={!canEdit}
              onChange={(e) => setAllowWrite(e.target.checked)}
              className={checkboxClass}
            />
            <span>Allow creating and editing data (mcp:write)</span>
          </label>

          <div>
            <button type="submit" disabled={creating || !label.trim()} className={primaryButton}>
              {creating ? "Creating…" : "Create token"}
            </button>
          </div>
        </form>

        {!loading && access && access.tokens.length > 0 && (
          <ul className={`pt-2 ${hairline} divide-y divide-[var(--border-subtle)]`}>
            {access.tokens.map((tok) => (
              <li key={tok.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-main break-words">{tok.label}</span>
                    <span className={`${infoChip} bg-surface-subtle`}>
                      {tok.scopes.includes("mcp:write") ? "Read & write" : "Read only"}
                    </span>
                  </div>
                  <p className="text-xs text-sub break-all">
                    <code>{tok.token_prefix}…</code> &middot; Expires {formatDate(tok.expires_at)}{" "}
                    &middot; Last used {formatDate(tok.last_used_at)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busyId === tok.id}
                  onClick={() => void handleRevokeToken(tok.id)}
                  className={dangerIconButton}
                  aria-label={`Revoke token ${tok.label}`}
                  title={`Revoke token ${tok.label}`}
                >
                  <Trash2 className="size-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
