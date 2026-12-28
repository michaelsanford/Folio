"""Closed years cannot change.

Closing year Y (``period_closures``) locks every transaction dated before
Jan 1 of Y+1: the books are closed *through* Dec 31 of the latest open
closure. A ``before_flush`` listener refuses any new, changed or deleted
transaction (or split, tag or receipt of one) on a locked date, wherever it comes from, with
``PeriodClosedError`` (409 ``period_closed``).

Bulk paths (applying rules, auto-classification, transfer matching, imports)
filter locked rows out first with ``locked_before`` / ``open_period``, so one
old row never fails a whole batch.

A write can be in flight while a year is being closed: its snapshot says the
year is open, and nothing makes the two transactions conflict (sharing a row
would make every ordinary write contend on it). So just before committing
changes to transactions, the closures are read again on a second connection,
and the commit is refused if a year has been closed meanwhile. The one gap left
is a closure that lands between that read and the commit; closing a year waits
``SETTLE_SECONDS`` after locking before it reads anything for the archive.
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import event, func, inspect, select, true
from sqlalchemy.orm import ORMExecuteState, Session

from app.core.clock import household_zone
from app.core.visibility import unrestricted
from app.models.period_closure import PeriodClosure
from app.models.receipt import Receipt
from app.models.tag import TransactionTag
from app.models.transaction import Transaction, TransactionSplit


class PeriodClosedError(Exception):
    """A change touched a transaction in a closed year."""

    def __init__(self, year: int, message: str | None = None):
        self.year = year
        super().__init__(message or f"{year} is closed. An owner can reopen it.")


class TransferPartnerClosedError(PeriodClosedError):
    """The change would undo a transfer whose other side is in a closed year."""

    def __init__(self, year: int):
        super().__init__(
            year,
            f"The other side of this transfer is in {year}, which is closed. An owner can reopen it.",
        )


_CLOSED_THROUGH = select(func.max(PeriodClosure.year)).where(PeriodClosure.reopened_at.is_(None))

# A transaction, and what is locked along with it.
_PARTS = (TransactionSplit, TransactionTag, Receipt)
_LOCKED = (Transaction, *_PARTS)

# How long a commit that passed its last check is given to land.
SETTLE_SECONDS = 2.0


class YearClosedMeanwhileError(PeriodClosedError):
    """A year was closed while a change to transactions was being saved."""

    def __init__(self, year: int):
        super().__init__(year, f"{year} was closed while this was being saved, so it wasn't. Please try again.")


def closed_through_year(db: Session) -> int | None:
    """Latest year whose books are closed (and not reopened), if any."""
    return db.scalar(_CLOSED_THROUGH)


# What this session first saw closed, and whether it has changed transactions.
_SEEN_KEY = "folio_closed_first_seen"
_WROTE_KEY = "folio_wrote_transactions"
_CACHE_KEY = "folio_locked_before"
_UNSET = object()


def locked_before(db: Session) -> datetime | None:
    """Transactions dated before this instant are locked; None when nothing is.

    Looked up once per session transaction (the flush check and a bulk path's
    filter share it); a commit or rollback forgets it.
    """
    cached = db.info.get(_CACHE_KEY, _UNSET)
    if cached is not _UNSET:
        return cached
    year = closed_through_year(db)
    db.info.setdefault(_SEEN_KEY, year)
    boundary = datetime(year + 1, 1, 1) if year is not None else None
    db.info[_CACHE_KEY] = boundary
    return boundary


@event.listens_for(Session, "after_commit")
@event.listens_for(Session, "after_rollback")
def _forget_boundary(session: Session) -> None:
    session.info.pop(_CACHE_KEY, None)


@event.listens_for(Session, "do_orm_execute")
def _note_bulk_writes(state: ORMExecuteState) -> None:
    mapper = state.bind_mapper
    if (state.is_update or state.is_delete) and mapper is not None and mapper.class_ in _LOCKED:
        locked_before(state.session)
        state.session.info[_WROTE_KEY] = True


@event.listens_for(Session, "before_commit")
def _refuse_if_a_year_closed_meanwhile(session: Session) -> None:
    session.flush()
    if not session.info.get(_WROTE_KEY):
        return
    # This transaction's own snapshot can't show a closure committed after it began.
    bind = session.get_bind()
    with bind.engine.connect() as connection:
        closed = connection.scalar(_CLOSED_THROUGH)
    seen = session.info.get(_SEEN_KEY)
    if closed is not None and (seen is None or closed > seen):
        raise YearClosedMeanwhileError(closed)


@event.listens_for(Session, "after_commit")
def _forget_writes(session: Session) -> None:
    session.info.pop(_WROTE_KEY, None)


@event.listens_for(Session, "after_rollback")
def _forget_writes_and_closures(session: Session) -> None:
    session.info.pop(_WROTE_KEY, None)
    session.info.pop(_SEEN_KEY, None)


def open_period(db: Session, column=Transaction.transaction_date):
    """SQL condition keeping rows that are still editable (always true when none are locked)."""
    boundary = locked_before(db)
    return column >= boundary if boundary is not None else true()


def _naive(value) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        # Stored transaction datetimes are naive household-local time, so an
        # aware instant is converted to that zone before tzinfo is dropped.
        if value.tzinfo is not None:
            value = value.astimezone(household_zone())
        return value.replace(tzinfo=None)
    return datetime(value.year, value.month, value.day)


def _parent(session: Session, part) -> Transaction | None:
    """The transaction a split, tag link or receipt belongs to."""
    parent = part.__dict__.get("transaction")
    if parent is None and part.transaction_id:
        # The lock holds whoever is signed in.
        with session.no_autoflush, unrestricted():
            parent = session.get(Transaction, part.transaction_id)
    return parent


@event.listens_for(Session, "before_flush")
def _refuse_changes_in_closed_years(session: Session, flush_context, instances) -> None:
    touched = [
        obj
        for obj in (*session.new, *session.dirty, *session.deleted)
        if isinstance(obj, _LOCKED)
    ]
    if not touched:
        return
    session.info[_WROTE_KEY] = True
    with session.no_autoflush:
        boundary = locked_before(session)
    if boundary is None:
        return

    def check(when) -> None:
        when = _naive(when)
        if when is not None and when < boundary:
            raise PeriodClosedError(boundary.year - 1)

    for obj in touched:
        if obj in session.dirty and not session.is_modified(obj, include_collections=False):
            continue
        if isinstance(obj, Transaction):
            check(obj.transaction_date)
            if obj in session.dirty:
                # Moving a transaction out of (or into) a closed year is a change to it too.
                for old in inspect(obj).attrs.transaction_date.history.deleted:
                    check(old)
        else:
            parent = _parent(session, obj)
            if parent is not None:
                check(parent.transaction_date)
