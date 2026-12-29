import React, { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { api, ApiError, errorMessage } from "../../services/api";
import type { BackupReceipt } from "../../types";
import { buildBackup } from "../../utils/backupArchive";
import { saveBlob } from "../../utils/download";
import { todayIsoDate } from "../../utils/format";
import { ZipTooLargeError } from "../../utils/zip";
import { primaryButton } from "../common/ui";

/** As many missing receipts as are named here; missing.txt has them all. */
const SHOWN = 10;

/** An owner's copy of the whole household. */
export const BackupPanel: React.FC = () => {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [missing, setMissing] = useState<BackupReceipt[]>([]);
  const [error, setError] = useState<string | null>(null);
  const running = useRef<AbortController | null>(null);

  useEffect(() => () => running.current?.abort(), []);

  const download = async () => {
    if (busy) return;
    const { signal } = (running.current = new AbortController());
    setBusy(true);
    setStatus(null);
    setMissing([]);
    setError(null);
    try {
      const backup = await buildBackup(
        { database: api.downloadBackup, receipts: api.getBackupReceipts, file: api.getReceiptFile },
        { signal, onProgress: (number, of) => setStatus(`Adding receipt ${number} of ${of}`) },
      );
      const name = `folio-backup-${todayIsoDate()}.zip`;
      saveBlob(backup.blob, name);
      setStatus(`Saved ${name}`);
      setMissing(backup.missing);
    } catch (err) {
      if (signal.aborted) return;
      setStatus(null);
      if (err instanceof ZipTooLargeError) {
        setError(
          "This backup is too big for one file. Use the command-line export described in the README. Nothing was saved.",
        );
        return;
      }
      // Not allowed, or too large: the server's sentence says it all.
      const explained = err instanceof ApiError && (err.status === 403 || err.status === 413);
      const reason = explained ? errorMessage(err) : `Couldn't download the backup. ${errorMessage(err)}`;
      setError(`${reason} Nothing was saved.`);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-base text-main break-words">
        Everything in this household in one .zip file, receipt files included, for safekeeping or moving to another copy
        of Folio. What others keep private, such as their contribution room, is left out. Anyone who has the file can
        read it, so keep it somewhere safe.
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
        {status}
      </p>
      {missing.length > 0 && (
        <div role="alert" className="p-3 rounded-lg bg-surface-subtle text-sm text-main break-words space-y-2">
          <p>
            {missing.length === 1 ? "1 receipt file couldn't" : `${missing.length} receipt files couldn't`} be included.
            Everything else was saved, and missing.txt in the .zip lists what was left out.
          </p>
          <ul className="space-y-1">
            {missing.slice(0, SHOWN).map((r) => (
              <li key={r.id} className="break-all">
                {r.filename}
              </li>
            ))}
          </ul>
          {missing.length > SHOWN && <p>And {missing.length - SHOWN} more.</p>}
        </div>
      )}
      {error && (
        <p role="alert" className="p-3 rounded-lg bg-surface-subtle text-sm text-main break-words">
          {error}
        </p>
      )}
    </div>
  );
};
