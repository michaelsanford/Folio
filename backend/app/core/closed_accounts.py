"""A closed account stays at zero.

Closing (``services/ledger/closing``) needs a zero balance and nothing held, and
net worth then counts the account as zero from that day. A ``before_flush``
listener, like the closed-year lock (``core/period_lock``), refuses whatever
would move money in or out of one, wherever it comes from, with
``AccountClosedError`` (409 ``account_closed``). Categories, payees, notes,
people, status, tags, transfer links and the account's name can still change.

Balances of closed accounts are never re-derived (``services/ledger``). Bulk
statements bypass the listener: none of them moves money, except deleting an
account or resetting demo data, which remove it altogether.
"""
from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime

from sqlalchemy import event, inspect, select
from sqlalchemy.orm import Session

from app.core.visibility import unrestricted
from app.models.account import Account
from app.models.account_valuation import AccountValuation
from app.models.investment import Holding, InvestmentActivity, Lot
from app.models.loan_term import LoanPrepayment, LoanTerm
from app.models.transaction import Transaction

CLOSED_CODE = "account_closed"
CLOSED_MESSAGE = "This account is closed. Reopen it first."

# Rows that say what an account held or owed: none may be added, changed or removed.
_RECORDS = (Holding, Lot, InvestmentActivity, AccountValuation, LoanTerm, LoanPrepayment)
# On the account itself: its balance, and what gives that balance its meaning.
_ACCOUNT_MONEY = ("current_balance_cents", "balance_anchor_cents", "balance_anchor_date", "type", "currency")
_ALLOW_KEY = "folio_closed_writes_allowed"


class AccountClosedError(Exception):
    """A change would have moved money in a closed account."""

    def __init__(self) -> None:
        # Names nothing: the account may be one the person can't see.
        super().__init__(CLOSED_MESSAGE)


@contextmanager
def closed_writes_allowed(db: Session) -> Iterator[None]:
    """For rebuilding data wholesale (demo seeding), not for anyone's edits."""
    before = db.info.get(_ALLOW_KEY, False)
    db.info[_ALLOW_KEY] = True
    try:
        yield
        db.flush()
    finally:
        db.info[_ALLOW_KEY] = before


def _changed(obj, *names: str) -> bool:
    state = inspect(obj)
    return any(state.attrs[name].history.has_changes() for name in names)


def _moves_money(txn: Transaction) -> bool:
    if _changed(txn, "amount_cents", "account_id", "currency"):
        return True
    history = inspect(txn).attrs.transaction_date.history
    if not history.has_changes():
        return False
    # The same day sent back without its time of day is not a new date.
    days = {value.date() if isinstance(value, datetime) else value for value in (*history.added, *history.deleted)}
    return len(days) > 1 or not history.deleted


def _account_ids(session: Session, obj) -> set[str]:
    """The account(s) a pending change to ``obj`` moves money in, if it does."""
    dirty = obj in session.dirty
    if dirty and not session.is_modified(obj, include_collections=False):
        return set()
    if isinstance(obj, Transaction):
        if dirty and not _moves_money(obj):
            return set()
        ids = {obj.account_id, *(inspect(obj).attrs.account_id.history.deleted or ())}
    elif isinstance(obj, Lot):
        holding = obj.__dict__.get("holding") or (obj.holding_id and session.get(Holding, obj.holding_id))
        ids = {holding.account_id or getattr(holding.__dict__.get("account"), "id", None)} if holding else set()
    else:
        ids = {obj.account_id or getattr(obj.__dict__.get("account"), "id", None)}
    return {i for i in ids if i}


@event.listens_for(Session, "before_flush")
def _refuse_money_changes_on_closed_accounts(session: Session, flush_context, instances) -> None:
    if session.info.get(_ALLOW_KEY):
        return
    # Deleting an account takes its records with it.
    going = {obj.id for obj in session.deleted if isinstance(obj, Account)}
    touched: set[str] = set()
    with session.no_autoflush:
        for obj in (*session.new, *session.dirty, *session.deleted):
            if isinstance(obj, (Transaction, *_RECORDS)):
                touched |= _account_ids(session, obj)
            elif isinstance(obj, Account) and obj in session.dirty:
                # Closing and reopening change is_active; anything else on a closed account may not move money.
                if not _changed(obj, "is_active") and not obj.is_active and _changed(obj, *_ACCOUNT_MONEY):
                    raise AccountClosedError()
        touched -= going
        if not touched:
            return
        # The rule holds whoever is signed in; callers have already refused accounts they can't see.
        with unrestricted():
            closed = session.scalar(
                select(Account.id).where(Account.id.in_(touched), Account.is_active.is_(False)).limit(1)
            )
    if closed is not None:
        raise AccountClosedError()
