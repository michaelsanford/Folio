import React, { useId, useState } from "react";
import { Download, ListChecks } from "lucide-react";
import { useIsPhone } from "../../hooks/useMediaQuery";
import { api, ApiError } from "../../services/api";
import { saveBlob } from "../../utils/download";
import { formatNumber, todayIsoDate } from "../../utils/format";
import { RouteLink } from "../common/RouteLink";
import { secondaryButton } from "../common/ui";
import { failureText } from "./failureText";
import { readFilters, readSort, toQuery } from "./ledgerFilters";
import type { useLedgerRoute } from "./useLedgerRoute";

interface Props {
  route: ReturnType<typeof useLedgerRoute>;
  /** How many transactions the filters on screen match. */
  total: number;
  isLoading: boolean;
  canReconcile: boolean;
  /** The open account the list is filtered to, if any. */
  accountId?: string;
}

const exportButton = `${secondaryButton} aria-disabled:opacity-50 aria-disabled:cursor-default`;

/** Export what the filters match, and (for editors) check an account against its statement. */
export const LedgerTools: React.FC<Props> = ({ route, total, isLoading, canReconcile, accountId }) => {
  const reasonId = useId();
  const [busy, setBusy] = useState(false);
  // Tied to the filters it came from, so changing them clears it.
  const [outcome, setOutcome] = useState<{ key: string; saved?: string; error?: string } | null>(null);

  // Typed text reaches the address after a pause, so read the fields themselves.
  const params = { ...route.params, ...route.typed };
  const query = toQuery(readFilters(params), readSort(params));
  const key = JSON.stringify(query);
  const nothing = !isLoading && total === 0;
  const shown = outcome?.key === key ? outcome : null;

  const exportCsv = async () => {
    if (busy || nothing) return;
    route.commit({});
    setBusy(true);
    setOutcome(null);
    try {
      const blob = await api.exportTransactions({ ...query, signal: undefined });
      const name = `folio-transactions-${todayIsoDate()}.csv`;
      saveBlob(blob, name);
      setOutcome({ key, saved: `Saved ${name}` });
    } catch (err) {
      // A sentence with a code says what to do by itself.
      const error =
        err instanceof ApiError && err.code && !err.reported
          ? err.message
          : failureText("Couldn't export the transactions.", err);
      setOutcome({ key, error });
    } finally {
      setBusy(false);
    }
  };

  // Phones show "Export 78", which keeps both buttons on one line; the name is always whole.
  const isPhone = useIsPhone();
  const label = busy
    ? "Exporting…"
    : isLoading || nothing
      ? "Export CSV"
      : `Export ${formatNumber(total)} ${total === 1 ? "transaction" : "transactions"}`;

  const visibleLabel = isPhone ? label.replace(/ transactions?$/, "") : label;

  return (
    <div className="flex flex-col items-end gap-1 min-w-0">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => void exportCsv()}
          aria-label={label}
          aria-disabled={busy || nothing}
          aria-describedby={nothing ? reasonId : undefined}
          className={exportButton}
        >
          <Download className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span>{visibleLabel}</span>
        </button>
        {canReconcile && (
          <RouteLink
            view="ledger"
            params={{ section: "reconcile", ...(accountId ? { account: accountId } : {}) }}
            className={secondaryButton}
          >
            <ListChecks className="w-4 h-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            <span>Reconcile</span>
          </RouteLink>
        )}
      </div>
      {nothing && (
        <p id={reasonId} className="text-sm text-sub text-right break-words">
          Nothing to export: no transactions match.
        </p>
      )}
      <p aria-live="polite" className="text-sm text-sub text-right break-words">
        {shown?.saved}
      </p>
      {shown?.error && (
        <p role="alert" className="text-sm text-negative text-right break-words">
          {shown.error}
        </p>
      )}
    </div>
  );
};
