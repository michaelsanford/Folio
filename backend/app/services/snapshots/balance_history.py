"""Recorded account balances: one per account and day it was computed.

Net worth history (``net_worth``) falls back on them where no transaction,
payment schedule or entered value says what a balance was.
"""
from datetime import date, datetime

from dateutil.relativedelta import relativedelta
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core import clock
from app.models.account import LIABILITY_TYPES, Account
from app.models.snapshot import AccountBalanceSnapshot
from app.models.transaction import Transaction


def record_snapshot(db: Session, account_id: str, balance_cents: int, as_of: date | None = None) -> None:
    """Upsert today's balance (in exact cents) for an account. Caller owns the commit."""
    as_of = as_of or clock.today()
    existing = (
        db.query(AccountBalanceSnapshot)
        .filter(
            AccountBalanceSnapshot.account_id == account_id,
            AccountBalanceSnapshot.as_of_date == as_of,
        )
        .first()
    )
    if existing:
        existing.balance_cents = balance_cents
    else:
        db.add(AccountBalanceSnapshot(account_id=account_id, as_of_date=as_of, balance_cents=balance_cents))


def backfill_account_history(db: Session, account: Account, months: int = 24) -> int:
    """Reconstruct month-end balances by replaying transactions backwards.

    Starting from the account's current balance, subtract each month's net
    activity to recover what the balance was at the end of the preceding month.
    Returns the number of snapshots written.
    """
    today = clock.today()
    balance_cents = account.current_balance_cents or 0
    # A liability's balance is the ledger sum negated (see balance_from_ledger_cents),
    # so undoing a month's activity moves it the other way.
    direction = -1 if account.type in LIABILITY_TYPES else 1
    written = 0

    # Month-end boundaries, most recent first.
    cursor = today
    for _ in range(months):
        record_snapshot(db, account.id, balance_cents, cursor)
        written += 1

        period_start = (datetime.combine(cursor, datetime.min.time()) - relativedelta(months=1)).date()
        # Both snapshots sit at end-of-day, so the window must be half-open on the
        # same instant -- otherwise a transaction dated on a boundary is counted in
        # two consecutive periods and the reconstructed history runs away negative.
        net_cents = (
            db.query(func.sum(Transaction.amount_cents))
            .filter(
                Transaction.account_id == account.id,
                Transaction.transaction_date > datetime.combine(period_start, datetime.max.time()),
                Transaction.transaction_date <= datetime.combine(cursor, datetime.max.time()),
            )
            .scalar()
        ) or 0

        balance_cents -= direction * net_cents
        cursor = period_start

    return written


def backfill_all(db: Session, months: int = 24) -> int:
    total = 0
    for account in db.query(Account).all():
        total += backfill_account_history(db, account, months)
        db.commit()  # one account per transaction keeps each well under the row limit
    return total
