import React, { useState } from "react";
import { Trash2 } from "lucide-react";
import type { Account } from "../../types";
import { api, errorMessage } from "../../services/api";
import { getAccountTypeMeta } from "../../constants/canadianAccountTypes";
import { formatDate } from "../../utils/format";
import { navigate } from "../../utils/route";
import { Dialog } from "../common/Dialog";
import { secondaryButton, section, sectionHeader, sectionTitle } from "../common/ui";

const deleteButton =
  "h-11 md:h-10 px-3 inline-flex items-center gap-2 rounded-lg text-negative hover:bg-negative-subtle text-base md:text-sm font-semibold transition-colors cursor-pointer";

interface Props {
  accounts: Account[];
  canEdit: boolean;
  /** After a reopen or a delete: the account has left this list. */
  onChanged: () => void;
}

export const ClosedAccounts: React.FC<Props> = ({ accounts, canEdit, onChanged }) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Account | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  if (accounts.length === 0) return null;

  const reopen = async (account: Account) => {
    setBusyId(account.id);
    setError(null);
    try {
      await api.reopenAccount(account.id);
      onChanged();
    } catch (err) {
      setError(`Couldn't reopen ${account.name}. ${errorMessage(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const closeDelete = () => {
    setDeleting(null);
    setDeleteError(null);
  };

  const remove = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.deleteAccount(deleting.id);
      closeDelete();
      onChanged();
    } catch (err) {
      setDeleteError(errorMessage(err, "The account could not be deleted."));
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <section className={section} aria-labelledby="closed-accounts-title">
      <div className={sectionHeader}>
        <h2 id="closed-accounts-title" className={sectionTitle}>
          Closed accounts
        </h2>
      </div>
      {error && (
        <p role="alert" className="mb-3 text-base md:text-sm text-negative break-words">
          {error}
        </p>
      )}
      <ul className="border-y border-subtle divide-y divide-subtle">
        {accounts.map((account) => (
          <li key={account.id} className="py-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-lg font-medium text-main break-words">{account.name}</h3>
              <p className="text-sm text-sub break-words">
                {account.institution || getAccountTypeMeta(account.type).shortName}
                {account.closed_on ? ` · Closed ${formatDate(account.closed_on)}` : " · Closed"}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-label={`View transactions in ${account.name}`}
                onClick={() => navigate("ledger", { account: account.id })}
                className={secondaryButton}
              >
                View transactions
              </button>
              {canEdit && (
                <>
                  <button
                    type="button"
                    aria-label={`Reopen ${account.name}`}
                    disabled={busyId === account.id}
                    aria-busy={busyId === account.id}
                    onClick={() => void reopen(account)}
                    className={`${secondaryButton} disabled:opacity-50`}
                  >
                    Reopen
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete account ${account.name}`}
                    onClick={() => setDeleting(account)}
                    className={deleteButton}
                  >
                    <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                    Delete
                  </button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>

      {deleting && (
        <Dialog
          title={`Delete ${deleting.name}?`}
          description="This removes the account and every transaction in it. It can’t be undone."
          onClose={closeDelete}
          size="sm"
          footer={
            <>
              <button type="button" data-autofocus onClick={closeDelete} className={secondaryButton}>
                Keep account
              </button>
              <button
                type="button"
                onClick={() => void remove()}
                disabled={deleteBusy}
                aria-busy={deleteBusy}
                aria-label={deleteBusy ? undefined : `Delete for good: ${deleting.name}`}
                className="h-11 md:h-10 px-5 inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--fin-negative)] text-white text-base md:text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Trash2 className="w-4 h-4" strokeWidth={1.75} aria-hidden="true" />
                {deleteBusy ? "Deleting…" : "Delete for good"}
              </button>
            </>
          }
        >
          {deleteError && (
            <p role="alert" className="text-base text-negative break-words">
              {deleteError}
            </p>
          )}
        </Dialog>
      )}
    </section>
  );
};
