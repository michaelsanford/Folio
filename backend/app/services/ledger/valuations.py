"""Entered values of homes, vehicles and other assets, past and current.

The current value is the account's balance anchor; earlier ones are
``AccountValuation`` rows. Entering a newer value keeps the one it replaces.
Everything here is flush-only: the caller commits.
"""
from datetime import date

from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.core import clock
from app.core.money import from_cents
from app.models.account import VALUED_BY_HAND_TYPES, Account
from app.models.account_valuation import AccountValuation
from app.schemas.valuation import AccountValuationResponse
from app.services.ledger.transactions import anchor_account_balance, recalculate_account_balances

UNIQUE_VIOLATION = "23505"


class NewerValueError(ValueError):
    """The current value can't move to before another entered value."""


class _LostValueRace(Exception):
    """Another session added a value for the same day after this one's snapshot.
    Marked as a write conflict, so the request is replayed and updates it."""

    sqlstate = "40001"


def _rows(db: Session, account: Account) -> list[AccountValuation]:
    return (
        db.query(AccountValuation)
        .filter(AccountValuation.account_id == account.id)
        .order_by(AccountValuation.as_of_date.asc())
        .all()
    )


def _put(db: Session, account: Account, as_of: date, value_cents: int) -> AccountValuation:
    row = (
        db.query(AccountValuation)
        .filter(AccountValuation.account_id == account.id, AccountValuation.as_of_date == as_of)
        .first()
    )
    if row is None:
        row = AccountValuation(account_id=account.id, as_of_date=as_of)
        db.add(row)
    row.value_cents = value_cents
    try:
        db.flush()
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) != UNIQUE_VIOLATION:
            raise
        raise OperationalError("save asset value", None, _LostValueRace(str(as_of))) from exc
    return row


def prepare_new_value(db: Session, account: Account, as_of: date) -> None:
    """Before an asset's current value is replaced by one for ``as_of``.

    A newer one leaves the old in the history. An older one means the old was
    entered for the wrong day, so it goes; but not past another entered value,
    which would then be newer than the current one.
    """
    entered = account.balance_anchor_date
    if account.type not in VALUED_BY_HAND_TYPES or entered is None:
        return
    if as_of >= entered:
        _put(db, account, entered, account.balance_anchor_cents or 0)
        return
    for row in _rows(db, account):
        if row.as_of_date == entered:
            db.delete(row)
        elif row.as_of_date > as_of:
            raise NewerValueError(
                f"There is a newer value, for {row.as_of_date.isoformat()}. Add this one under Past values instead."
            )


def list_valuations(db: Session, account: Account) -> list[AccountValuationResponse]:
    """Every entered value, oldest first, the current one included."""
    current = account.balance_anchor_date
    entries = {
        row.as_of_date: AccountValuationResponse(
            id=row.id,
            as_of_date=row.as_of_date,
            value=float(row.value),
            note=row.note,
            is_current=row.as_of_date == current,
        )
        for row in _rows(db, account)
    }
    if current is not None:
        # The account itself says what the current value is.
        value = float(from_cents(account.balance_anchor_cents or 0))
        if current in entries:
            entries[current].value = value
        else:
            entries[current] = AccountValuationResponse(id=None, as_of_date=current, value=value, is_current=True)
    return [entries[day] for day in sorted(entries)]


def set_valuation(db: Session, account: Account, as_of: date, value_cents: int, note: str | None) -> None:
    """Record a value for a day, replacing that day's. From the current value's
    day on, it becomes the current value."""
    if account.balance_anchor_date is None and account.current_balance_cents:
        # A value entered before anchors existed is today's.
        anchor_account_balance(account, account.current_balance_cents, clock.today())
    if account.balance_anchor_date is None or as_of >= account.balance_anchor_date:
        prepare_new_value(db, account, as_of)
        anchor_account_balance(account, value_cents, as_of)
        db.flush()
        recalculate_account_balances(db, [account.id], commit=False)
    _put(db, account, as_of, value_cents).note = note
    db.flush()
