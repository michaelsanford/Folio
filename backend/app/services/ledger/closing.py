"""Closing and reopening accounts: the one place ``is_active`` changes.

A closed account leaves lists and today's totals but keeps its history, so net
worth counts it in the months before ``closed_on``. Both functions flush only
(the caller commits) and do nothing when the account is already that way.
Callers load the account through the visibility filter, as for any edit.
"""
from datetime import date

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from app.core import clock
from app.core.money import from_cents
from app.core.visibility import unrestricted
from app.models.account import LIABILITY_TYPES, Account
from app.models.investment import Holding
from app.models.transaction import Transaction
from app.services.investments.performance import open_quantity


def _refuse_unless_empty(db: Session, account: Account, balance_cents: int) -> None:
    holdings = (
        db.query(Holding).options(selectinload(Holding.lots)).filter(Holding.account_id == account.id).all()
    )
    held = sum(1 for h in holdings if open_quantity(h) > 0)
    if not balance_cents and not held:
        return
    left = []
    if balance_cents:
        amount = f"{from_cents(abs(balance_cents)):,.2f} {account.currency}"
        if account.type in LIABILITY_TYPES:
            left.append(f"{amount} is still owed on it" if balance_cents > 0 else f"it is {amount} in credit")
        else:
            left.append(f"its balance is still {'-' if balance_cents < 0 else ''}{amount}")
    if held:
        left.append(f"{held} holding{'s are' if held > 1 else ' is'} still in it")
    sentence = " and ".join(left)
    raise HTTPException(
        status_code=409,
        detail={
            "code": "account_not_empty",
            "message": f"This account can’t be closed yet: {sentence}.",
            "balance": float(from_cents(balance_cents)),
            "currency": account.currency,
            "holdings": held,
        },
    )


def _bad_date(message: str) -> HTTPException:
    return HTTPException(status_code=422, detail={"code": "close_date_invalid", "message": message})


def close_account(db: Session, account: Account, closed_on: date | None = None) -> None:
    if not account.is_active:
        return
    db.flush()
    with unrestricted():
        # Locked, so a transaction saved at the same moment waits and is then refused.
        balance_cents = db.scalar(
            select(Account.current_balance_cents).where(Account.id == account.id).with_for_update()
        )
        _refuse_unless_empty(db, account, balance_cents or 0)
        latest = db.scalar(select(func.max(Transaction.transaction_date)).where(Transaction.account_id == account.id))

    today = clock.today()
    day = closed_on or today
    if day > today:
        raise _bad_date("Choose today or an earlier date.")
    if latest is not None and day < latest.date():
        raise _bad_date(f"Its latest transaction is dated {latest.date().isoformat()}. Close it on that day or later.")
    account.is_active = False
    account.closed_on = day
    db.flush()


def reopen_account(db: Session, account: Account) -> None:
    if account.is_active:
        return
    account.is_active = True
    account.closed_on = None
    db.flush()
