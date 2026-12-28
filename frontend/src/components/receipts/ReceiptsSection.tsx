import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { Eye, Paperclip, Trash2 } from "lucide-react";
import { api, errorMessage } from "../../services/api";
import type { Receipt } from "../../types";
import { Dialog } from "../common/Dialog";
import { dangerIconButton, iconButton, primaryButton, secondaryButton } from "../common/ui";
import { prepareReceipt, sizeText } from "./prepareReceipt";

export const MAX_RECEIPTS = 10;
const ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";

/** Uploading changes `receipt_count` on the row behind: the owner keeps it current. */
export type CountChange = (transactionId: string, count: number) => void;

interface Props {
  transactionId: string;
  maxUploadMb: number;
  /** A viewer, or a closed year: look only. */
  readOnly?: boolean;
  onCountChange?: CountChange;
}

const DeleteReceiptDialog: React.FC<{ receipt: Receipt; onClose: () => void; onDone: () => void }> = ({
  receipt,
  onClose,
  onDone,
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteReceipt(receipt.id);
      onDone();
    } catch (err) {
      setError(`Couldn't delete the receipt. ${errorMessage(err)}`);
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={`Delete ${receipt.filename}?`}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryButton}>
            Keep it
          </button>
          <button type="button" onClick={confirm} disabled={busy} className={primaryButton}>
            {busy ? "Deleting…" : "Delete receipt"}
          </button>
        </>
      }
    >
      <p className="text-base text-sub break-words">The file is removed straight away. This can't be undone.</p>
      {error && (
        <p role="alert" className="mt-3 text-base text-negative break-words">
          {error}
        </p>
      )}
    </Dialog>
  );
};

/** A transaction's receipts. Adding and deleting save at once, apart from the form around it. */
export const ReceiptsSection: React.FC<Props> = ({ transactionId, maxUploadMb, readOnly, onCountChange }) => {
  const headingId = useId();
  const [items, setItems] = useState<Receipt[] | null>(null);
  // The truth for counting, still right if the dialog closes during an upload.
  const itemsRef = useRef<Receipt[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ name: string; at: number; of: number } | null>(null);
  const [failures, setFailures] = useState<Array<{ name: string; message: string }>>([]);
  const [deleting, setDeleting] = useState<Receipt | null>(null);
  const [image, setImage] = useState<{ url: string; name: string } | null>(null);
  const [refocus, setRefocus] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const show = useCallback((next: Receipt[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);
  const changed = (next: Receipt[]) => {
    show(next);
    onCountChange?.(transactionId, next.length);
  };

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const loaded = await api.getReceipts(transactionId);
      if (alive.current) show(loaded);
    } catch (err) {
      if (alive.current) setLoadError(`Couldn't load the receipts. ${errorMessage(err)}`);
    }
  }, [transactionId, show]);
  useEffect(() => {
    void load();
  }, [load]);

  // The object URL lives as long as the picture is on screen.
  useEffect(() => {
    const url = image?.url;
    return url ? () => URL.revokeObjectURL(url) : undefined;
  }, [image]);

  // The deleted row took focus with it.
  useEffect(() => {
    if (!refocus) return;
    const add = addRef.current;
    (add && !add.disabled ? add : headingRef.current)?.focus();
    setRefocus(false);
  }, [refocus]);

  const upload = async (files: File[]) => {
    setFailures([]);
    for (const [index, file] of files.entries()) {
      setProgress({ name: file.name, at: index + 1, of: files.length });
      try {
        const saved = await api.uploadReceipt(transactionId, await prepareReceipt(file, maxUploadMb));
        // A duplicate comes back as the receipt already listed.
        changed([...itemsRef.current.filter((r) => r.id !== saved.id), saved]);
      } catch (err) {
        const message = err instanceof Error && err.name === "Error" ? err.message : errorMessage(err);
        setFailures((all) => [...all, { name: file.name, message }]);
      }
    }
    setProgress(null);
  };

  const view = async (receipt: Receipt) => {
    setFailures([]);
    try {
      const blob = await api.getReceiptFile(receipt.id);
      if (!alive.current) return;
      const url = URL.createObjectURL(blob);
      if (receipt.content_type.startsWith("image/")) {
        setImage({ url, name: receipt.filename });
        return;
      }
      const a = document.createElement("a");
      a.href = url;
      a.download = receipt.filename;
      a.click();
      // Some browsers read the URL after the click returns.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setFailures([{ name: receipt.filename, message: errorMessage(err) }]);
    }
  };

  const full = (items?.length ?? 0) >= MAX_RECEIPTS;

  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h3 ref={headingRef} id={headingId} tabIndex={-1} className="text-base font-semibold text-main">
        Receipts
      </h3>
      {!readOnly && <p className="text-sm text-sub">Adding or deleting a receipt saves straight away.</p>}

      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm text-negative">
          <span className="min-w-0 break-words">{loadError}</span>
          <button type="button" onClick={() => void load()} className={secondaryButton}>
            Retry
          </button>
        </div>
      ) : items === null ? (
        <p role="status" className="text-sm text-sub">
          Loading receipts…
        </p>
      ) : items.length === 0 ? (
        <p className="text-sm text-sub">No receipts</p>
      ) : (
        <ul aria-label="Receipts" className="border-y border-subtle divide-y divide-[var(--border-subtle)]">
          {items.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 py-1">
              <span className="min-w-0 flex-1 basis-32">
                <span className="block text-base md:text-sm text-main break-all">{r.filename}</span>
                <span className="block text-sm text-sub tabular-nums">{sizeText(r.size_bytes)}</span>
              </span>
              <span className="ml-auto flex gap-1">
                <button type="button" onClick={() => void view(r)} aria-label={`View ${r.filename}`} title="View" className={iconButton}>
                  <Eye className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => setDeleting(r)}
                    aria-label={`Delete receipt ${r.filename}`}
                    title="Delete receipt"
                    className={dangerIconButton}
                  >
                    <Trash2 className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {!readOnly && items !== null && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept={ACCEPT}
            multiple
            tabIndex={-1}
            aria-label="Receipt files"
            className="sr-only"
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              // So the same file can be chosen again after a failure.
              e.target.value = "";
              if (files.length) void upload(files);
            }}
          />
          <button
            ref={addRef}
            type="button"
            onClick={() => fileRef.current?.click()}
            disabled={full || progress !== null}
            className={`${secondaryButton} -ml-4`}
          >
            <Paperclip className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add receipt
          </button>
          {full && <p className="text-sm text-sub">{MAX_RECEIPTS} receipts is the most.</p>}
        </>
      )}

      {progress && (
        <div role="status" className="text-sm text-sub break-all">
          Uploading {progress.at} of {progress.of}: {progress.name}
          <progress className="block w-full" max={progress.of} value={progress.at - 1} aria-label="Upload progress" />
        </div>
      )}
      {failures.map((f, i) => (
        <p key={i} role="alert" className="text-sm text-negative break-all">
          {f.name}: {f.message}
        </p>
      ))}

      {deleting && (
        <DeleteReceiptDialog
          receipt={deleting}
          onClose={() => setDeleting(null)}
          onDone={() => {
            changed(itemsRef.current.filter((r) => r.id !== deleting.id));
            setDeleting(null);
            setRefocus(true);
          }}
        />
      )}
      {image && (
        <Dialog title={image.name} size="lg" onClose={() => setImage(null)}>
          <img src={image.url} alt={`Receipt ${image.name}`} className="mx-auto max-w-full h-auto" />
        </Dialog>
      )}
    </section>
  );
};
