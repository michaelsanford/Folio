import type { HoldingsCommitResponse, IngestionPreviewResponse } from "../../types";

/** Name order, so files come up the same way whatever order the picker returned them in. */
export const byFilename = (a: IngestionPreviewResponse, b: IngestionPreviewResponse): number =>
  a.filename.localeCompare(b.filename, undefined, { numeric: true });

/**
 * The queue after a file was imported. Another file for the account this one
 * created now goes into it, and every file going into the account just changed
 * is lined up again: it was read before the account held these positions.
 */
export function withImportedAccount(
  queue: IngestionPreviewResponse[],
  sourceAccountKey: string,
  result: Pick<HoldingsCommitResponse, "account_id" | "account_name" | "created">
): IngestionPreviewResponse[] {
  return queue.map((preview) => {
    const account = preview.holdings?.account;
    if (!preview.holdings || !account) return preview;
    const sameSource = result.created && account.source_account_key === sourceAccountKey && !account.matched_account_id;
    if (!sameSource && account.matched_account_id !== result.account_id) return preview;
    return {
      ...preview,
      needs_compare: true,
      holdings: {
        ...preview.holdings,
        account: { ...account, matched_account_id: result.account_id, matched_account_name: result.account_name },
      },
    };
  });
}
