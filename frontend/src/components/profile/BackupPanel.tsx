import React, { useState } from "react";
import { Download } from "lucide-react";
import { api, ApiError, errorMessage } from "../../services/api";
import { saveBlob } from "../../utils/download";
import { todayIsoDate } from "../../utils/format";
import { primaryButton } from "../common/ui";

/** An owner's copy of the whole household. */
export const BackupPanel: React.FC = () => {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    if (busy) return;
    setBusy(true);
    setSaved(null);
    setError(null);
    try {
      const blob = await api.downloadBackup();
      const name = `folio-backup-${todayIsoDate()}.db.zst`;
      saveBlob(blob, name);
      setSaved(`Saved ${name}`);
    } catch (err) {
      // Not allowed, or too large: the server's sentence says it all.
      const explained = err instanceof ApiError && (err.status === 403 || err.status === 413);
      setError(explained ? errorMessage(err) : `Couldn't download the backup. ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-base text-main break-words">
        Everything in this household in one file, for safekeeping or moving to another copy of Folio. Receipt files
        aren't included, and neither is what others keep private, such as their contribution room. Anyone who has the
        file can read it, so keep it somewhere safe.
      </p>
      <button
        type="button"
        onClick={() => void download()}
        aria-disabled={busy}
        className={`${primaryButton} aria-disabled:opacity-50 aria-disabled:cursor-default`}
      >
        <Download className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
        <span>{busy ? "Preparing…" : "Download backup"}</span>
      </button>
      <p role="status" className="text-sm text-sub break-words">
        {saved}
      </p>
      {error && (
        <p role="alert" className="p-3 rounded-lg bg-surface-subtle text-sm text-main break-words">
          {error}
        </p>
      )}
    </div>
  );
};
