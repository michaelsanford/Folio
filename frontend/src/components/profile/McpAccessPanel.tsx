import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, Copy, Eye, KeyRound, Pencil, Plug, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { useCanEdit } from "../../hooks/useSession";
import { formatDate, localIsoDate } from "../../utils/format";
import {
  CODEX_TOKEN_ENV_VAR,
  buildAgyTokenCommand,
  buildClaudeOAuthCommand,
  buildClaudeTokenCommand,
  buildCodexOAuthAddCommand,
  buildCodexOAuthLoginCommand,
  buildCodexTokenCommand,
  buildCodexTomlSnippet,
  buildDesktopJsonSnippet,
} from "../../utils/mcpInstallCommands";
import type { McpAccessResponse } from "../../types";
import {
  checkboxClass,
  chipTab,
  fieldLabel,
  hairline,
  inputClass,
  primaryButton,
  secondaryButton,
  sectionSub,
  segmentTrack,
} from "../common/ui";

type SetupClientTab = "claude" | "codex" | "agy" | "desktop";

const SETUP_CLIENT_TABS: ReadonlyArray<readonly [SetupClientTab, string]> = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["agy", "Antigravity (Agy)"],
  ["desktop", "Desktop apps"],
];

interface CommandCopyBoxProps {
  id: string;
  value: string;
  copiedId: string | null;
  onCopy: (id: string, value: string) => Promise<void>;
  copyLabel: string;
  multiline?: boolean;
}

const CommandCopyBox: React.FC<CommandCopyBoxProps> = ({
  id,
  value,
  copiedId,
  onCopy,
  copyLabel,
  multiline = false,
}) => (
  <div
    className={`rounded-lg border border-subtle bg-surface p-2.5 flex flex-wrap justify-between gap-2 ${
      multiline ? "items-start" : "items-center"
    }`}
  >
    {multiline ? (
      <pre className="flex-1 min-w-0 font-mono text-xs sm:text-sm text-main whitespace-pre-wrap break-all m-0">
        {value}
      </pre>
    ) : (
      <code className="flex-1 min-w-0 font-mono text-xs sm:text-sm text-main whitespace-pre-wrap break-all">
        {value}
      </code>
    )}
    <button
      type="button"
      onClick={() => void onCopy(id, value)}
      className={secondaryButton}
      aria-label={copyLabel}
    >
      {copiedId === id ? (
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
);

const EXPIRY_PRESETS: ReadonlyArray<{ label: string; days: number | null }> = [
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "1 year", days: 365 },
  { label: "No expiration", days: null },
];

function addDaysIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return localIsoDate(d);
}

const revokeButtonClass =
  "inline-flex items-center gap-1.5 h-9 px-3 rounded-lg text-sm font-medium text-negative hover:bg-negative-subtle transition-colors cursor-pointer disabled:opacity-50";

const ScopeBadge: React.FC<{ hasWrite: boolean }> = ({ hasWrite }) =>
  hasWrite ? (
    <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold bg-warning-subtle text-warning">
      <Pencil className="size-3 shrink-0" aria-hidden="true" />
      Read &amp; write
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold bg-accent-subtle text-accent-subtle">
      <Eye className="size-3 shrink-0" aria-hidden="true" />
      Read only
    </span>
  );

/** Manage OAuth 2.1 app grants, Personal Access Tokens, and client setup snippets. */
export const McpAccessPanel: React.FC = () => {
  const canEdit = useCanEdit();
  const baseId = useId();
  const endpointUrl =
    typeof window !== "undefined" ? `${window.location.origin}/mcp` : "https://your-folio-host/mcp";

  const tomorrowIso = useMemo(() => addDaysIso(1), []);
  const maxExpiryIso = useMemo(() => addDaysIso(3650), []);

  const [access, setAccess] = useState<McpAccessResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [setupTab, setSetupTab] = useState<SetupClientTab>("claude");
  const setupTabRefs = useRef<Record<SetupClientTab, HTMLButtonElement | null>>({
    claude: null,
    codex: null,
    agy: null,
    desktop: null,
  });

  const [label, setLabel] = useState("");
  const [allowWrite, setAllowWrite] = useState(false);
  const [expiryDate, setExpiryDate] = useState(() => addDaysIso(90));
  const [noExpiry, setNoExpiry] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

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
      await navigator.clipboard?.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // Clipboard may be blocked in non-HTTPS contexts; text remains selectable.
    }
  };

  const onSetupTabKey = (e: React.KeyboardEvent) => {
    const order = SETUP_CLIENT_TABS.map(([t]) => t);
    const i = order.indexOf(setupTab);
    let next: SetupClientTab | null = null;
    if (e.key === "ArrowRight") next = order[(i + 1) % order.length];
    else if (e.key === "ArrowLeft") next = order[(i - 1 + order.length) % order.length];
    else if (e.key === "Home") next = order[0];
    else if (e.key === "End") next = order[order.length - 1];
    if (!next) return;
    e.preventDefault();
    setSetupTab(next);
    setupTabRefs.current[next]?.focus();
  };

  const handleCreateToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = label.trim();
    if (!trimmed || creating || (!noExpiry && !expiryDate)) return;
    setCreating(true);
    setError(null);
    setCreatedToken(null);
    const scopes = allowWrite && canEdit ? ["mcp:read", "mcp:write"] : ["mcp:read"];
    try {
      const created = await api.mcp.createToken({
        label: trimmed,
        scopes,
        expires_in_days: null,
        expires_at: noExpiry ? null : expiryDate,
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
      setConfirmRevokeId(null);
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
      setConfirmRevokeId(null);
      await loadAccess();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const setupTabId = (t: SetupClientTab) => `${baseId}-setup-tab-${t}`;
  const setupPanelId = (t: SetupClientTab) => `${baseId}-setup-panel-${t}`;

  const tokens = access?.tokens ?? [];
  const grants = access?.grants ?? [];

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
            Connect Claude, Codex, Antigravity, ChatGPT, or other MCP clients using Streamable HTTP.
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

        <div className="space-y-3 pt-1">
          <div role="tablist" aria-label="MCP client setup" className={segmentTrack}>
            {SETUP_CLIENT_TABS.map(([t, tabLabel]) => (
              <button
                key={t}
                ref={(el) => {
                  setupTabRefs.current[t] = el;
                }}
                type="button"
                role="tab"
                id={setupTabId(t)}
                aria-selected={setupTab === t}
                aria-controls={setupPanelId(t)}
                tabIndex={setupTab === t ? 0 : -1}
                onClick={() => setSetupTab(t)}
                onKeyDown={onSetupTabKey}
                className={`-mb-px ${chipTab(setupTab === t)}`}
              >
                {tabLabel}
              </button>
            ))}
          </div>

          <div
            role="tabpanel"
            id={setupPanelId(setupTab)}
            aria-labelledby={setupTabId(setupTab)}
            className="rounded-xl bg-surface-subtle p-3.5 sm:p-4 space-y-3 text-sm text-sub break-words"
          >
            {setupTab === "claude" && (
              <>
                <p className="text-main">Add Folio via OAuth 2.1 (recommended):</p>
                <CommandCopyBox
                  id="setup-claude"
                  value={buildClaudeOAuthCommand(endpointUrl)}
                  copiedId={copiedId}
                  onCopy={copyText}
                  copyLabel="Copy Claude Code install command"
                />
                <p>
                  Then run <code className="font-mono text-main">/mcp</code> inside Claude Code to
                  sign in with Folio. Prefer a static token? Create a Personal Access Token below.
                </p>
              </>
            )}

            {setupTab === "codex" && (
              <>
                <p className="text-main">Add Folio and sign in via OAuth 2.1:</p>
                <CommandCopyBox
                  id="setup-codex-add"
                  value={buildCodexOAuthAddCommand(endpointUrl)}
                  copiedId={copiedId}
                  onCopy={copyText}
                  copyLabel="Copy Codex add command"
                />
                <CommandCopyBox
                  id="setup-codex-login"
                  value={buildCodexOAuthLoginCommand()}
                  copiedId={copiedId}
                  onCopy={copyText}
                  copyLabel="Copy Codex login command"
                />
                <p>
                  Configures both Codex CLI and the Codex desktop app (
                  <code className="font-mono text-main">~/.codex/config.toml</code>). Prefer a
                  static token? Create a Personal Access Token below.
                </p>
              </>
            )}

            {setupTab === "agy" && (
              <>
                <p className="text-main">Install with a Personal Access Token:</p>
                <CommandCopyBox
                  id="setup-agy"
                  value={buildAgyTokenCommand(endpointUrl)}
                  copiedId={copiedId}
                  onCopy={copyText}
                  copyLabel="Copy Antigravity install command"
                />
                <p>
                  Create a Personal Access Token below for a ready-to-run command with your token
                  filled in. Writes{" "}
                  <code className="font-mono text-main">~/.gemini/config/mcp_config.json</code> for
                  both the <code className="font-mono text-main">agy</code> CLI and the Antigravity
                  app.
                </p>
              </>
            )}

            {setupTab === "desktop" && (
              <>
                <p>
                  <strong className="text-main">Claude (Desktop &amp; web) &amp; ChatGPT:</strong>{" "}
                  Add a custom remote MCP connector in Settings &rarr; Connectors with the endpoint
                  URL above, then sign in and approve access on Folio&apos;s consent screen (OAuth
                  2.1).
                </p>
                <p>
                  <strong className="text-main">Codex &amp; Antigravity desktop apps:</strong>{" "}
                  Share config with their CLIs &mdash; use the Codex or Antigravity (Agy) tab above
                  (or the commands shown after creating a token below).
                </p>
                <div className="space-y-1.5">
                  <p className="text-main font-semibold">
                    Cursor &amp; other JSON clients (Personal Access Token):
                  </p>
                  <CommandCopyBox
                    id="setup-desktop-json"
                    value={buildDesktopJsonSnippet(endpointUrl)}
                    copiedId={copiedId}
                    onCopy={copyText}
                    copyLabel="Copy desktop JSON configuration"
                    multiline
                  />
                  <p className="text-xs text-sub">
                    For VS Code (<code className="font-mono text-main">.vscode/mcp.json</code>),
                    use a top-level <code className="font-mono text-main">&quot;servers&quot;</code>{" "}
                    object and add{" "}
                    <code className="font-mono text-main">&quot;type&quot;: &quot;http&quot;</code>.
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      {/* Connected OAuth Apps */}
      <section className={`pt-5 ${hairline} space-y-3`}>
        <h3 className="text-base font-semibold text-main">Connected apps (OAuth)</h3>
        {loading && <p className="text-sm text-sub">Loading connections…</p>}
        {!loading && grants.length === 0 && (
          <p className="text-sm text-sub">No connected OAuth apps yet.</p>
        )}
        {!loading && grants.length > 0 && (
          <ul className="space-y-2.5" aria-label="Connected OAuth apps">
            {grants.map((grant) => {
              const confirmKey = `grant:${grant.family_id}`;
              const confirming = confirmRevokeId === confirmKey;
              const busy = busyId === grant.family_id;
              return (
                <li
                  key={grant.family_id}
                  className="rounded-xl border border-subtle bg-surface-subtle p-3.5 sm:p-4 flex flex-wrap items-start justify-between gap-3"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="size-9 rounded-lg bg-surface border border-subtle flex items-center justify-center shrink-0 text-sub">
                      <Plug className="size-4" strokeWidth={1.75} aria-hidden="true" />
                    </div>
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-main break-words">
                          {grant.client_name}
                        </span>
                        <ScopeBadge hasWrite={grant.scopes.includes("mcp:write")} />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-sub">
                        <span>Connected {formatDate(grant.created_at) || "—"}</span>
                        <span>Last used {formatDate(grant.last_used_at) || "Never"}</span>
                      </div>
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center">
                    {confirming ? (
                      <div
                        role="group"
                        aria-label={`Revoke ${grant.client_name}?`}
                        className="flex flex-wrap items-center gap-2"
                      >
                        <span className="text-sm text-main">Revoke?</span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRevokeGrant(grant.family_id)}
                          className="h-9 px-3 rounded-lg bg-negative-subtle text-negative text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          {busy ? "Revoking…" : "Yes, revoke"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmRevokeId(null)}
                          className={secondaryButton}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={() => setConfirmRevokeId(confirmKey)}
                        className={revokeButtonClass}
                        aria-label={`Revoke ${grant.client_name}`}
                        title={`Revoke ${grant.client_name}`}
                      >
                        <Trash2 className="size-4 shrink-0" aria-hidden="true" />
                        <span>Revoke</span>
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Personal Access Tokens */}
      <section className={`pt-5 ${hairline} space-y-4`}>
        <div>
          <h3 className="text-base font-semibold text-main">Personal Access Tokens</h3>
          <p className={sectionSub}>
            For Antigravity, Claude Code, Codex, or scripts that send an Authorization Bearer
            header.
          </p>
        </div>

        {createdToken && (
          <div role="status" className="rounded-lg bg-warning-subtle p-4 space-y-4">
            <div className="space-y-2">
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

            <div className="pt-3 border-t border-subtle space-y-3">
              <div className="space-y-1.5">
                <h4 className="text-sm font-semibold text-main">Install for Claude</h4>
                <CommandCopyBox
                  id="token-install-claude"
                  value={buildClaudeTokenCommand(endpointUrl, createdToken)}
                  copiedId={copiedId}
                  onCopy={copyText}
                  copyLabel="Copy Install for Claude command"
                />
              </div>

              <div className="space-y-1.5">
                <h4 className="text-sm font-semibold text-main">Install for Antigravity (Agy)</h4>
                <CommandCopyBox
                  id="token-install-agy"
                  value={buildAgyTokenCommand(endpointUrl, createdToken)}
                  copiedId={copiedId}
                  onCopy={copyText}
                  copyLabel="Copy Install for Antigravity command"
                />
              </div>

              <div className="space-y-1.5">
                <h4 className="text-sm font-semibold text-main">Install for Codex</h4>
                <CommandCopyBox
                  id="token-install-codex"
                  value={buildCodexTokenCommand(endpointUrl)}
                  copiedId={copiedId}
                  onCopy={copyText}
                  copyLabel="Copy Install for Codex command"
                />
                <p className="text-xs text-main">
                  Set <code className="font-mono">{CODEX_TOKEN_ENV_VAR}</code> to the token above in
                  your shell environment, or paste the config below into{" "}
                  <code className="font-mono">~/.codex/config.toml</code>.
                </p>
                <details className="pt-1 space-y-2">
                  <summary className="text-xs font-semibold text-main cursor-pointer">
                    Or paste into ~/.codex/config.toml
                  </summary>
                  <div className="pt-1.5">
                    <CommandCopyBox
                      id="token-install-codex-toml"
                      value={buildCodexTomlSnippet(endpointUrl, createdToken)}
                      copiedId={copiedId}
                      onCopy={copyText}
                      copyLabel="Copy Codex config.toml snippet"
                      multiline
                    />
                  </div>
                </details>
              </div>
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleCreateToken(e)} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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
            <div className="space-y-2">
              <div>
                <label htmlFor={`${baseId}-expiry-date`} className={fieldLabel}>
                  Expiration date
                </label>
                <input
                  id={`${baseId}-expiry-date`}
                  type="date"
                  min={tomorrowIso}
                  max={maxExpiryIso}
                  value={noExpiry ? "" : expiryDate}
                  disabled={noExpiry}
                  onChange={(e) => {
                    setNoExpiry(false);
                    setExpiryDate(e.target.value);
                  }}
                  className={`${inputClass} disabled:opacity-50`}
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Expiration presets">
                {EXPIRY_PRESETS.map((preset) => {
                  const active =
                    preset.days === null
                      ? noExpiry
                      : !noExpiry && expiryDate === addDaysIso(preset.days);
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        if (preset.days === null) {
                          setNoExpiry(true);
                        } else {
                          setNoExpiry(false);
                          setExpiryDate(addDaysIso(preset.days));
                        }
                      }}
                      className={`px-2.5 py-1 rounded-full text-xs transition-colors cursor-pointer ${
                        active
                          ? "bg-accent-subtle text-accent-subtle font-semibold"
                          : "bg-surface-subtle text-sub hover:text-main"
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <p className="text-xs text-sub">
                {noExpiry
                  ? "Never expires — revoke manually anytime"
                  : expiryDate
                    ? `Expires ${formatDate(expiryDate)}`
                    : "Choose a future expiration date"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <input
              id={`${baseId}-write`}
              type="checkbox"
              checked={allowWrite && canEdit}
              disabled={!canEdit}
              onChange={(e) => setAllowWrite(e.target.checked)}
              className={checkboxClass}
            />
            <label
              htmlFor={`${baseId}-write`}
              className={`text-sm text-main ${canEdit ? "cursor-pointer" : "opacity-60"}`}
            >
              Allow creating and editing data (mcp:write)
            </label>
          </div>

          <div>
            <button
              type="submit"
              disabled={creating || !label.trim() || (!noExpiry && !expiryDate)}
              className={primaryButton}
            >
              {creating ? "Creating…" : "Create token"}
            </button>
          </div>
        </form>

        <div className={`pt-4 ${hairline} space-y-3`}>
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-semibold text-main">Active tokens</h4>
            <span className="inline-flex items-center rounded-full bg-surface-subtle px-2 py-0.5 text-xs font-medium text-sub">
              {tokens.length}
            </span>
          </div>

          {!loading && tokens.length === 0 && (
            <p className="text-sm text-sub">No personal access tokens yet.</p>
          )}

          {!loading && tokens.length > 0 && (
            <ul className="space-y-2.5" aria-label="Active personal access tokens">
              {tokens.map((tok) => {
                const confirmKey = `tok:${tok.id}`;
                const confirming = confirmRevokeId === confirmKey;
                const busy = busyId === tok.id;
                return (
                  <li
                    key={tok.id}
                    className="rounded-xl border border-subtle bg-surface-subtle p-3.5 sm:p-4 flex flex-wrap items-start justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="size-9 rounded-lg bg-surface border border-subtle flex items-center justify-center shrink-0 text-sub">
                        <KeyRound className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      </div>
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-main break-words">
                            {tok.label}
                          </span>
                          <ScopeBadge hasWrite={tok.scopes.includes("mcp:write")} />
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-sub">
                          <code className="font-mono text-xs px-2 py-0.5 rounded-md bg-surface text-main border border-subtle">
                            {tok.token_prefix}…
                          </code>
                          <span>
                            Expires {tok.expires_at ? formatDate(tok.expires_at) : "Never"}
                          </span>
                          <span>
                            Last used {tok.last_used_at ? formatDate(tok.last_used_at) : "Never"}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 flex items-center">
                      {confirming ? (
                        <div
                          role="group"
                          aria-label={`Revoke token ${tok.label}?`}
                          className="flex flex-wrap items-center gap-2"
                        >
                          <span className="text-sm text-main">Revoke?</span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRevokeToken(tok.id)}
                            className="h-9 px-3 rounded-lg bg-negative-subtle text-negative text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {busy ? "Revoking…" : "Yes, revoke"}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmRevokeId(null)}
                            className={secondaryButton}
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busyId !== null}
                          onClick={() => setConfirmRevokeId(confirmKey)}
                          className={revokeButtonClass}
                          aria-label={`Revoke token ${tok.label}`}
                          title={`Revoke token ${tok.label}`}
                        >
                          <Trash2 className="size-4 shrink-0" aria-hidden="true" />
                          <span>Revoke</span>
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
};
