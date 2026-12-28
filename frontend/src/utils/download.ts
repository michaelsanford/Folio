/** How long the browser gets to read a file before its address is dropped. */
export const REVOKE_AFTER_MS = 60_000;

/**
 * Save a file the app fetched itself (the request needs the sign-in header, so
 * a plain link won't do). The address is dropped a little later: an installed
 * app may still be reading it after the click returns.
 */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
}
