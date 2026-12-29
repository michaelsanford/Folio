/**
 * The backup .zip, laid out as the command line writes it
 * (backend/app/services/archive/backup_zip.py).
 */
import type { BackupReceipt } from "../types";
import { sha256Hex } from "./sha256";
import { ZIP_LIMITS, ZipTooLargeError, ZipWriter } from "./zip";

export const DATABASE_ENTRY = "folio-backup.db.zst";
const AT_ONCE = 3;

export interface BackupSources {
  database: () => Promise<Blob>;
  receipts: () => Promise<BackupReceipt[]>;
  file: (id: string) => Promise<Blob>;
}

export interface Backup {
  blob: Blob;
  /** Receipts that couldn't be fetched or didn't match their checksum. */
  missing: BackupReceipt[];
}

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const lines = (text: string[]) => new TextEncoder().encode(text.map((line) => `${line}\n`).join(""));

/** Throws if the database or the list can't be had, or `signal` aborts. */
export async function buildBackup(
  sources: BackupSources,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (number: number, of: number) => void } = {},
): Promise<Backup> {
  const zip = new ZipWriter();
  const sums: string[] = [];
  const add = (path: string, bytes: Uint8Array<ArrayBuffer>, digest: string) => {
    zip.add(path, bytes);
    sums.push(`${digest}  ${path}`);
  };

  const database = await bytesOf(await sources.database());
  signal?.throwIfAborted();
  const list = await sources.receipts();
  signal?.throwIfAborted();
  // Said now rather than after fetching gigabytes.
  const size = list.reduce((sum, r) => sum + r.size_bytes, database.length);
  if (size > ZIP_LIMITS.bytes || list.length + 3 > ZIP_LIMITS.entries) {
    throw new ZipTooLargeError("Too large for a .zip file");
  }
  add(DATABASE_ENTRY, database, await sha256Hex(database));

  const missing: BackupReceipt[] = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const receipt = list[next++];
      onProgress?.(next, list.length);
      let bytes: Uint8Array<ArrayBuffer> | null = null;
      try {
        const found = await bytesOf(await sources.file(receipt.id));
        if ((await sha256Hex(found)) === receipt.sha256) bytes = found;
      } catch {
        // Listed as missing; the rest of the backup goes on.
      }
      signal?.throwIfAborted();
      if (bytes) add(receipt.path, bytes, receipt.sha256);
      else missing.push(receipt);
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, worker));

  missing.sort((a, b) => a.path.localeCompare(b.path));
  zip.add("checksums.txt", lines(sums));
  if (missing.length) zip.add("missing.txt", lines(missing.map((r) => r.path)));
  return { blob: zip.finish(), missing };
}
