"""Checking the ledger against a statement.

The difference is the statement's balance less what the ledger says once the
rows left unticked are taken out. Only a difference of zero is recorded.
Reconciling marks transactions; it never moves a balance.
"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core import clock
from app.core.household import current_household_id
from app.core.money import from_cents, to_cents
from app.core.period_lock import locked_before
from app.models.account import Account, AccountType, balance_from_ledger_cents
from app.models.reconciliation import Reconciliation
from app.models.transaction import Transaction, TransactionStatus
from app.schemas.reconciliation import ReconcileInput, ReconcileRow, ReconcileSheet, ReconcileSummary
from app.services.ledger.transactions import ledger_balance_at

# Accounts whose balance comes from their transactions.
RECONCILABLE_TYPES = frozenset({
    AccountType.CHECKING,
    AccountType.SAVINGS,
    AccountType.HISA,
    AccountType.CASH,
    AccountType.CREDIT_CARD,
    AccountType.LINE_OF_CREDIT,
})
# Rows on one sheet: marking them stays under the database's 3,000 rows a commit.
MAX_ROWS = 1000
LOOK_BACK = timedelta(days=62)
FIRST_DATE = date(1900, 1, 1)


def _refused(status_code: int, code: str, message: str, **extra) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message, **extra})


def _account(db: Session, account_id: str) -> Account:
    account = db.query(Account).filter(Account.id == account_id).first()
    if account is None:
        raise HTTPException(status_code=404, detail="Account not found")
    if account.type not in RECONCILABLE_TYPES:
        raise _refused(
            422,
            "cannot_reconcile",
            "Only chequing, savings, cash, credit card and line of credit accounts can be reconciled.",
        )
    if not account.is_active:
        raise _refused(422, "cannot_reconcile", "This account is closed. Reopen it first.")
    return account


def _check_dates(statement_date: date, since: date | None) -> None:
    if statement_date > clock.today():
        raise _refused(422, "bad_date", "The statement date can’t be in the future.")
    if statement_date < FIRST_DATE:
        raise _refused(422, "bad_date", "The statement date must be 1900 or later.")
    if since is not None and since > statement_date:
        raise _refused(422, "bad_date", "Start on or before the statement date.")


def _latest(db: Session, account_id: str) -> Reconciliation | None:
    return (
        db.query(Reconciliation)
        .filter(Reconciliation.account_id == account_id)
        .order_by(Reconciliation.statement_date.desc(), Reconciliation.created_at.desc(), Reconciliation.id.desc())
        .first()
    )


def _summary(row: Reconciliation) -> ReconcileSummary:
    return ReconcileSummary(
        id=row.id,
        statement_date=row.statement_date,
        statement_balance=float(from_cents(row.statement_balance_cents)),
        transaction_count=row.transaction_count,
    )


def _default_since(statement_date: date, last: Reconciliation | None) -> date:
    base = last.statement_date if last is not None else statement_date
    return max(FIRST_DATE, min(base - LOOK_BACK, statement_date.replace(day=1)))


def _unreconciled(db: Session, account_id: str):
    return db.query(Transaction).filter(
        Transaction.account_id == account_id, Transaction.status != TransactionStatus.RECONCILED
    )


def _between(since: date, statement_date: date) -> tuple:
    return (
        Transaction.transaction_date >= datetime.combine(since, time.min),
        Transaction.transaction_date <= datetime.combine(statement_date, time.max),
    )


def _listed(db: Session, account_id: str, since: date, statement_date: date) -> list[Transaction]:
    found = (
        _unreconciled(db, account_id)
        .filter(*_between(since, statement_date))
        .order_by(Transaction.transaction_date, Transaction.created_at, Transaction.id)
        .limit(MAX_ROWS + 1)
        .all()
    )
    if len(found) > MAX_ROWS:
        raise _refused(
            422,
            "too_many_rows",
            f"There are more than {MAX_ROWS:,} transactions to check. Choose a later starting date.",
        )
    return found


def sheet(db: Session, account_id: str, statement_date: date, since: date | None) -> ReconcileSheet:
    account = _account(db, account_id)
    _check_dates(statement_date, since)
    last = _latest(db, account.id)
    since = since or _default_since(statement_date, last)
    rows = _listed(db, account.id, since, statement_date)
    boundary = locked_before(db)
    earlier = _unreconciled(db, account.id).filter(Transaction.transaction_date < datetime.combine(since, time.min))
    shown = balance_from_ledger_cents(account.type, ledger_balance_at(db, account, statement_date))
    return ReconcileSheet(
        account_id=account.id,
        statement_date=statement_date,
        since=since,
        has_earlier=earlier.with_entities(Transaction.id).first() is not None,
        ledger_balance=float(from_cents(shown)),
        direction=balance_from_ledger_cents(account.type, 1),
        currency=account.currency,
        rows=[
            ReconcileRow(
                id=t.id,
                date=t.transaction_date.date(),
                payee=t.normalized_payee or t.raw_payee,
                raw_payee=t.raw_payee,
                amount=float(t.amount),
                locked=boundary is not None and t.transaction_date < boundary,
            )
            for t in rows
        ],
        last=_summary(last) if last else None,
    )


def _all_reconciled(db: Session, account_id: str, ids: set[str], since: date, statement_date: date) -> bool:
    found = db.scalars(
        select(Transaction.id).where(
            Transaction.id.in_(ids),
            Transaction.account_id == account_id,
            Transaction.status == TransactionStatus.RECONCILED,
            *_between(since, statement_date),
        )
    ).all()
    return len(found) == len(ids)


def _changed() -> HTTPException:
    return _refused(409, "changed", "The transactions have changed since this list was loaded. Check it again.")


def _hold(db: Session, account_id: str) -> None:
    """Write the account's row, unchanged, so that anything saved to the
    account at the same moment conflicts with this and one of the two is run
    again on what the other left."""
    db.execute(
        update(Account)
        .where(Account.id == account_id)
        .values(updated_at=Account.updated_at)
        .execution_options(synchronize_session=False)
    )


def finish(db: Session, account_id: str, data: ReconcileInput) -> ReconcileSummary:
    """Record an agreed statement and mark its transactions, in one commit.

    Sending the same statement again returns the one already recorded.
    """
    account = _account(db, account_id)
    _check_dates(data.statement_date, data.since)
    _hold(db, account.id)
    balance = to_cents(data.statement_balance)
    last = _latest(db, account.id)
    if last is not None and data.statement_date < last.statement_date:
        raise _refused(
            422,
            "earlier_statement",
            f"A later statement, dated {last.statement_date.isoformat()}, has already been reconciled.",
        )
    repeat = (
        last is not None
        and last.statement_date == data.statement_date
        and last.statement_balance_cents == balance
    )

    rows = _listed(db, account.id, data.since, data.statement_date)
    wanted = set(data.transaction_ids)
    ticked = [t for t in rows if t.id in wanted]
    boundary = locked_before(db)
    to_mark = [t for t in ticked if boundary is None or t.transaction_date >= boundary]
    missing = wanted - {t.id for t in ticked}
    # A repeated request finds its rows already marked; anything else is out of date.
    if missing and (
        not repeat or to_mark or not _all_reconciled(db, account.id, missing, data.since, data.statement_date)
    ):
        raise _changed()

    direction = balance_from_ledger_cents(account.type, 1)
    shown = balance_from_ledger_cents(account.type, ledger_balance_at(db, account, data.statement_date))
    unticked = sum(t.amount_cents for t in rows if t.id not in wanted)
    difference = balance - (shown - direction * unticked)
    if difference:
        raise _refused(
            409,
            "not_balanced",
            "The ticked transactions don’t add up to the statement balance yet.",
            difference=float(from_cents(difference)),
        )
    if repeat and not to_mark:
        return _summary(last)

    for txn in to_mark:
        txn.status = TransactionStatus.RECONCILED
    record = Reconciliation(
        account_id=account.id,
        household_id=current_household_id(db),
        statement_date=data.statement_date,
        statement_balance_cents=balance,
        transaction_count=len(ticked),
    )
    db.add(record)
    db.commit()
    return _summary(record)
