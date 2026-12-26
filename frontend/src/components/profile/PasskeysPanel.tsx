import React, { useCallback, useEffect, useState } from "react";
import { Fingerprint, KeyRound, Laptop, Smartphone, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import { formatDate } from "../../utils/format";
import { rememberPasskey } from "../../utils/lastSignIn";
import type { PasskeyInfo } from "../../types";
import {
  createPasskeyCredential,
  isPasskeyCancelledError,
  isPasskeySupported,
} from "../../utils/webauthn";
import { dangerIconButton, hairline, primaryButton, secondaryButton } from "../common/ui";

function passkeySubtitle(item: PasskeyInfo): string {
  const parts: string[] = [];
  const added = formatDate(item.created_at);
  if (added) parts.push(`Added ${added}`);
  if (item.authenticator_attachment === "platform") parts.push("This device or synced");
  else if (item.authenticator_attachment === "cross-platform") parts.push("Security key or phone");
  return parts.join(" · ") || "Passkey";
}

const PasskeyIcon: React.FC<{ item: PasskeyInfo }> = ({ item }) => {
  if (item.authenticator_attachment === "cross-platform") {
    return <KeyRound className="w-5 h-5 text-sub shrink-0" strokeWidth={1.75} aria-hidden="true" />;
  }
  if (item.transports.includes("hybrid")) {
    return <Smartphone className="w-5 h-5 text-sub shrink-0" strokeWidth={1.75} aria-hidden="true" />;
  }
  return <Laptop className="w-5 h-5 text-sub shrink-0" strokeWidth={1.75} aria-hidden="true" />;
};

/** Manage WebAuthn passkeys for the signed-in Cognito account. */
export const PasskeysPanel: React.FC = () => {
  const [passkeys, setPasskeys] = useState<PasskeyInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const supported = isPasskeySupported();

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.passkeys.list();
      setPasskeys(res.passkeys);
    } catch (err: any) {
      setError(`Couldn’t load your passkeys. ${errorMessage(err)}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleAdd = async () => {
    if (!supported || adding) return;
    setAdding(true);
    setError(null);
    setNotice(null);
    setConfirmRemoveId(null);
    try {
      const { options } = await api.passkeys.beginRegistration();
      const credential = await createPasskeyCredential(options);
      await api.passkeys.completeRegistration(credential);
      rememberPasskey(true);
      setNotice("Passkey added. You can use it next time you sign in.");
      await load();
    } catch (err: any) {
      if (isPasskeyCancelledError(err)) return;
      setError(`Couldn’t add that passkey. ${errorMessage(err)}`);
    } finally {
      setAdding(false);
    }
  };

  const handleRemove = async (credentialId: string, name: string) => {
    if (deletingId) return;
    setDeletingId(credentialId);
    setError(null);
    setNotice(null);
    try {
      await api.passkeys.remove(credentialId);
      setConfirmRemoveId(null);
      if (!passkeys.some((p) => p.credential_id !== credentialId)) rememberPasskey(false);
      setNotice("Passkey removed.");
      await load();
    } catch (err: any) {
      setError(`Couldn’t remove ${name}. ${errorMessage(err)}`);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-5 pt-2">
      <p className="text-sm text-sub leading-relaxed">
        Sign in with Face ID, Touch ID, Windows Hello, or a security key in one step—no
        passphrase or 6-digit code needed. Your passphrase and authenticator app stay active as a
        backup.
      </p>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-negative-subtle text-sm text-negative break-words">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="p-3 rounded-lg bg-surface-subtle text-sm text-main break-words">
          {notice}
        </div>
      )}

      {!supported ? (
        <div className="p-3 rounded-lg bg-surface-subtle text-sm text-sub">
          Passkeys aren&apos;t supported in this browser or context. Open Folio over HTTPS in a
          modern browser to add one.
        </div>
      ) : (
        <div>
          <button
            type="button"
            onClick={handleAdd}
            disabled={adding || deletingId !== null}
            className={primaryButton}
          >
            {adding ? (
              <div className="w-4 h-4 border-2 border-current/30 border-t-current rounded-full animate-spin" />
            ) : (
              <Fingerprint className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
            )}
            <span>{adding ? "Waiting for passkey…" : "Add a passkey"}</span>
          </button>
        </div>
      )}

      <div className={hairline}>
        {loading ? (
          <p className="py-5 text-sm text-sub">Loading passkeys…</p>
        ) : passkeys.length === 0 ? (
          <p className="py-5 text-sm text-sub">No passkeys added yet.</p>
        ) : (
          <ul className="divide-y divide-[var(--border-subtle)]" aria-label="Registered passkeys">
            {passkeys.map((item) => {
              const confirming = confirmRemoveId === item.credential_id;
              const busy = deletingId === item.credential_id;
              return (
                <li
                  key={item.credential_id}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <PasskeyIcon item={item} />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-main break-words">
                        {item.friendly_name}
                      </p>
                      <p className="text-sm text-sub break-words">{passkeySubtitle(item)}</p>
                    </div>
                  </div>
                  {confirming ? (
                    <div role="group" aria-label={`Remove ${item.friendly_name}?`} className="flex flex-wrap items-center gap-2">
                      <span className="text-sm text-main break-words">Remove {item.friendly_name}?</span>
                      <button
                        type="button"
                        onClick={() => handleRemove(item.credential_id, item.friendly_name)}
                        disabled={busy}
                        className="h-11 md:h-9 px-3 rounded-lg bg-negative-subtle text-negative text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                      >
                        {busy ? "Removing…" : "Yes, remove"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveId(null)}
                        disabled={busy}
                        className={secondaryButton}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveId(item.credential_id)}
                      disabled={adding || deletingId !== null}
                      className={dangerIconButton}
                      title={`Remove ${item.friendly_name}`}
                      aria-label={`Remove ${item.friendly_name}`}
                    >
                      <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
};
