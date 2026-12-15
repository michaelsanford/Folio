import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Download, Lock, LockOpen } from 'lucide-react'
import type { PeriodsResponse, YearClosure } from '../../types'
import { api, ApiError, errorMessage } from '../../services/api'
import { useSession } from '../../hooks/useSession'
import { formatDate } from '../../utils/format'
import { Dialog } from '../common/Dialog'
import { loneText, primaryButton, secondaryButton } from '../common/ui'

interface ClosedYearsModalProps {
  onClose: () => void
  /** Reload the app's data after the lock moved. */
  onChanged: () => void
}

const button = `${secondaryButton} disabled:cursor-default`

const formatBytes = (n?: number | null) =>
  n == null
    ? ''
    : n < 1024 * 1024
      ? `${Math.max(1, Math.round(n / 1024))} KB`
      : `${(n / 1024 / 1024).toFixed(1)} MB`

/** "Couldn't close 2025." and, when there is one, the server's sentence. */
const failureText = (lead: string, err: unknown): string =>
  err instanceof ApiError && err.reported ? lead : `${lead} ${errorMessage(err)}`.trim()

/**
 * Close a finished year: its transactions are locked and a read-only archive
 * is kept in long-term storage. Owners close and reopen; everyone can see
 * which years are closed and download an archive.
 */
export const ClosedYearsModal: React.FC<ClosedYearsModalProps> = ({ onClose, onChanged }) => {
  const { me } = useSession()
  const isOwner = me?.is_owner ?? true
  const [data, setData] = useState<PeriodsResponse | null>(null)
  const [busy, setBusy] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // The year whose Close button has turned into "Close 2025? ..." with Confirm/Cancel.
  const [confirmYear, setConfirmYear] = useState<number | null>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const closableHeading = useId()
  const closedHeading = useId()

  const load = useCallback(async () => {
    try {
      setData(await api.periods.list())
    } catch (err) {
      setError(failureText("Couldn't load the closed years.", err))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (confirmYear !== null) confirmRef.current?.focus()
  }, [confirmYear])

  const act = async (
    year: number,
    action: () => Promise<unknown>,
    done: string,
    failed: string,
  ) => {
    setBusy(year)
    setError(null)
    setNotice(null)
    try {
      await action()
      setNotice(done)
      await load()
      onChanged()
    } catch (err) {
      setError(failureText(failed, err))
    } finally {
      setBusy(null)
    }
  }

  const close = (year: number) => {
    setConfirmYear(null)
    void act(
      year,
      () => api.periods.close(year),
      `${year} is closed and archived.`,
      `Couldn't close ${year}.`,
    )
  }

  const download = async (c: YearClosure) => {
    setBusy(c.year)
    setError(null)
    try {
      const blob = await api.periods.downloadArchive(c.year)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `folio-${c.year}.db.zst`
      a.click()
      URL.revokeObjectURL(url)
    } catch (err) {
      setError(failureText(`Couldn't download the ${c.year} archive.`, err))
    } finally {
      setBusy(null)
    }
  }

  const active = data?.closures.filter((c) => c.is_active) ?? []
  const reopened = data?.closures.filter((c) => !c.is_active) ?? []

  return (
    <Dialog
      title="Closed years"
      description={
        data?.closed_through_year != null
          ? `Transactions up to ${formatDate(`${data.closed_through_year}-12-31`)} are locked.`
          : 'Close a finished year to lock its transactions and keep an archived copy.'
      }
      onClose={onClose}
    >
      <div className="space-y-8">
        {error && (
          <div
            role="alert"
            className="p-3 rounded-lg bg-negative-subtle text-sm text-negative break-words"
          >
            {error}
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="p-3 rounded-lg bg-surface-subtle text-sm text-sub break-words"
          >
            {notice}
          </div>
        )}

        {isOwner && data && data.closable_years.length > 0 && (
          <section aria-labelledby={closableHeading} className="space-y-3">
            <h3 id={closableHeading} className="text-base font-semibold text-main">
              Ready to close
            </h3>
            <ul className="border-y border-subtle divide-y divide-subtle">
              {data.closable_years.map((year) =>
                confirmYear === year ? (
                  <li key={year} className="py-3 space-y-2">
                    <p className="text-base text-main break-words">
                      Close {year}? This locks its transactions.
                    </p>
                    <p className="text-sm text-sub break-words">
                      They can no longer be added, changed or deleted, and a read-only copy is
                      archived. An owner can reopen it later.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        ref={confirmRef}
                        type="button"
                        className={primaryButton}
                        disabled={busy !== null}
                        onClick={() => close(year)}
                      >
                        <Lock className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                        Confirm, close {year}
                      </button>
                      <button type="button" className={button} onClick={() => setConfirmYear(null)}>
                        Cancel
                      </button>
                    </div>
                  </li>
                ) : (
                  <li key={year} className="flex flex-wrap items-center justify-between gap-3 py-2">
                    <span className="text-base text-main tabular-nums">{year}</span>
                    <button
                      type="button"
                      className={button}
                      disabled={busy !== null}
                      onClick={() => setConfirmYear(year)}
                    >
                      <Lock className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                      {busy === year ? 'Closing…' : `Close ${year}`}
                    </button>
                  </li>
                ),
              )}
            </ul>
            <p className="text-sm text-sub">Closing a year also locks every year before it.</p>
          </section>
        )}

        <section aria-labelledby={closedHeading} className="space-y-3">
          <h3 id={closedHeading} className="text-base font-semibold text-main">
            Closed
          </h3>
          {data && active.length === 0 && (
            <p className={`py-4 ${loneText}`}>No years are closed.</p>
          )}
          <ul
            className={
              [...active, ...reopened].length > 0
                ? 'border-y border-subtle divide-y divide-subtle'
                : undefined
            }
          >
            {[...active, ...reopened].map((c) => (
              <li
                key={c.year}
                className="py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-base text-main">
                    {c.is_active ? (
                      <Lock className="w-4 h-4 text-sub" strokeWidth={1.5} aria-hidden="true" />
                    ) : (
                      <LockOpen className="w-4 h-4 text-sub" strokeWidth={1.5} aria-hidden="true" />
                    )}
                    <span className="tabular-nums">{c.year}</span>
                    {!c.is_active && <span className="text-sm text-sub">reopened</span>}
                  </div>
                  <div className="text-sm text-sub break-words">
                    Closed {formatDate(c.closed_at)}
                    {c.closed_by_name ? ` by ${c.closed_by_name}` : ''}
                    {c.row_counts?.transactions != null
                      ? ` · ${c.row_counts.transactions} transactions`
                      : ''}
                    {c.archive_bytes ? ` · ${formatBytes(c.archive_bytes)}` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 -ml-4 sm:ml-0">
                  {c.archive_available && (
                    <button
                      className={button}
                      disabled={busy !== null}
                      onClick={() => void download(c)}
                      aria-label={`Download the ${c.year} archive`}
                    >
                      <Download className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                      Archive
                    </button>
                  )}
                  {/* Only the latest closed year can reopen: earlier ones stay locked behind it. */}
                  {isOwner && c.is_active && c.year === data?.closed_through_year && (
                    <button
                      className={button}
                      disabled={busy !== null}
                      onClick={() =>
                        void act(
                          c.year,
                          () => api.periods.reopen(c.year),
                          `${c.year} is open for changes again.`,
                          `Couldn't reopen ${c.year}.`,
                        )
                      }
                    >
                      <LockOpen className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                      Reopen
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>

        <p className="text-sm text-sub">
          Archives are compressed SQLite files (.db.zst) kept in long-term storage. Imports skip
          rows dated in a closed year.
        </p>
      </div>
    </Dialog>
  )
}
