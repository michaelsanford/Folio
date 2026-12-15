"""Creating, editing, deleting and linking transactions.

Every mutation here ends in exactly one commit. The row, the payee rule it
teaches and the recomputed account balances land together or not at all, so
when ``DbRetryMiddleware`` replays a request after a write conflict there is
no half-saved first attempt to duplicate (manual transactions have no import
hash to deduplicate them).

Changes go through ORM objects, never bulk ``query().delete()``/``update()``,
so the closed-year lock (``core/period_lock``, a ``before_flush`` listener)
sees every row a request touches.

Invariant kept on every write: a transaction's splits add up to its amount,
to the cent. Dashboards and budgets sum splits; account balances sum
transactions; the two must agree.
"""
from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import date, datetime, time, timedelta

from sqlalchemy import case, func, literal, or_, select
from sqlalchemy.orm import Session, selectinload

from app.core import clock
from app.core.money import from_cents, to_cents
from app.core.visibility import unrestricted
from app.models.account import Account
from app.models.category import Category
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.transaction import TransactionCreate, TransactionSplitCreate, TransactionUpdate

NOT_FOUND = 404
BAD_REQUEST = 400
UNPROCESSABLE = 422

# Columns that cannot be NULL: an explicit ``null`` in an update leaves them as they are.
_REQUIRED_FIELDS = frozenset({"account_id", "transaction_date", "raw_payee", "amount", "currency", "status"})


class LedgerError(Exception):
    """A request the ledger refuses; the router turns it into an HTTP error."""

    def __init__(self, status_code: int, message: str):
        self.status_code = status_code
        self.message = message
        super().__init__(message)


# --------------------------------------------------------------------------- balances


def recalculate_account_balances(db: Session, account_ids: Iterable[str], *, commit: bool = True) -> dict[str, float]:
    """Recalculate several accounts' balances with one grouped SUM.

    An account's balance is its anchor (the balance entered for the end of
    ``balance_anchor_date``) plus every transaction dated after that day; with
    no anchor it is the sum of all its transactions. Records today's snapshot
    for each. Commits unless ``commit=False``, which leaves the caller to
    commit together with the change that moved the balance. Returns
    ``{account_id: balance_dollars}``.
    """
    from app.models.account import balance_from_ledger_cents
    from app.services.snapshots.balance_history import record_snapshot

    ids = list(dict.fromkeys(a for a in account_ids if a))
    if not ids:
        return {}

    accounts = db.query(Account).filter(Account.id.in_(ids)).all()
    if not accounts:
        return {}

    # Per account, the first moment that counts: midnight after its anchor day.
    cutoffs = {
        a.id: datetime.combine(a.balance_anchor_date + timedelta(days=1), time.min)
        for a in accounts
        if a.balance_anchor_date is not None
    }
    amount = Transaction.amount_cents
    if cutoffs:
        cutoff = case(cutoffs, value=Transaction.account_id, else_=literal(datetime.min))
        counted = func.sum(case((Transaction.transaction_date >= cutoff, amount), else_=0))
    else:
        counted = func.sum(amount)
    sums = dict(
        db.query(Transaction.account_id, counted)
        .filter(Transaction.account_id.in_(ids))
        .group_by(Transaction.account_id)
        .all()
    )

    balances: dict[str, float] = {}
    for account in accounts:
        ledger_cents = (account.balance_anchor_cents or 0) + int(sums.get(account.id) or 0)
        # Liabilities are stored as the positive amount owed.
        balance_cents = balance_from_ledger_cents(account.type, ledger_cents)
        account.current_balance_cents = balance_cents
        record_snapshot(db, account.id, balance_cents)
        balances[account.id] = float(from_cents(balance_cents))
    if commit:
        db.commit()
    else:
        db.flush()
    return balances


def anchor_account_balance(account: Account, balance_cents: int, as_of: date | None = None) -> None:
    """Pin an account's balance: ``balance_cents`` (positive owed on a
    liability) at the end of ``as_of`` (default today).

    Transactions dated after that day then move it; earlier ones, imported
    before or after, are taken as already in it. Recalculate the account
    afterwards to apply it.
    """
    from app.models.account import ledger_from_balance_cents

    account.balance_anchor_cents = ledger_from_balance_cents(account.type, balance_cents)
    account.balance_anchor_date = as_of or clock.today()


def recalculate_account_balance(db: Session, account_id: str, *, commit: bool = True) -> None:
    """Recalculate one account's balance and record today's snapshot."""
    recalculate_account_balances(db, [account_id], commit=commit)


# --------------------------------------------------------------------------- splits


def _split_rows(db: Session, splits_in: Sequence[TransactionSplitCreate]) -> list[TransactionSplit]:
    for split in splits_in:
        if split.category_id is not None and not split.category_id.strip():
            raise LedgerError(
                UNPROCESSABLE, "Each split needs a category, or none at all to leave it uncategorized."
            )
    wanted = {s.category_id for s in splits_in if s.category_id is not None}
    if wanted:
        found = set(db.scalars(select(Category.id).where(Category.id.in_(wanted))))
        if wanted - found:
            raise LedgerError(UNPROCESSABLE, "A split's category doesn't exist. Choose another category.")
    return [TransactionSplit(category_id=s.category_id, amount=s.amount, memo=s.memo) for s in splits_in]


def _build_splits(
    db: Session, splits_in: Sequence[TransactionSplitCreate] | None, amount_cents: int
) -> list[TransactionSplit]:
    """Splits for a transaction of ``amount_cents``.

    None or an empty list means one uncategorized split of the whole amount.
    Otherwise the splits must add up to the amount exactly.
    """
    if not splits_in:
        return [TransactionSplit(amount_cents=amount_cents)]
    rows = _split_rows(db, splits_in)
    total = sum(row.amount_cents for row in rows)
    if total != amount_cents:
        raise LedgerError(
            UNPROCESSABLE,
            f"The splits add up to {from_cents(total)} but the transaction is {from_cents(amount_cents)}. "
            "They must match.",
        )
    return rows


def _learn_from(db: Session, txn: Transaction) -> None:
    """Remember the category given to this payee (flush-only)."""
    from app.api.rules import auto_learn_rule

    first = txn.splits[0] if txn.splits else None
    if first is not None and first.category_id:
        auto_learn_rule(
            db,
            raw_payee=txn.raw_payee,
            category_id=first.category_id,
            normalized_payee=txn.normalized_payee,
            notes=txn.notes,
            account_id=txn.account_id,
        )


def _visible_transaction(db: Session, transaction_id: str) -> Transaction | None:
    # The query is visibility-filtered (core/visibility): hidden rows are absent.
    return (
        db.query(Transaction)
        .options(selectinload(Transaction.splits))
        .filter(Transaction.id == transaction_id)
        .first()
    )


def _require_visible_account(db: Session, account_id: str) -> None:
    if not db.query(Account.id).filter(Account.id == account_id).first():
        raise LedgerError(NOT_FOUND, "Account not found")


# --------------------------------------------------------------------------- mutations


def create_transaction(db: Session, data: TransactionCreate) -> Transaction:
    _require_visible_account(db, data.account_id)

    txn = Transaction(**data.model_dump(exclude={"splits"}))
    txn.splits = _build_splits(db, data.splits, txn.amount_cents)
    db.add(txn)
    db.flush()  # The closed-year lock runs here.

    _learn_from(db, txn)
    recalculate_account_balances(db, [txn.account_id], commit=False)
    db.commit()
    db.refresh(txn)
    return txn


def update_transaction(db: Session, transaction_id: str, data: TransactionUpdate) -> Transaction:
    txn = _visible_transaction(db, transaction_id)
    if txn is None:
        raise LedgerError(NOT_FOUND, "Transaction not found")

    changes = {
        field: value
        for field, value in data.model_dump(exclude={"splits"}, exclude_unset=True).items()
        if value is not None or field not in _REQUIRED_FIELDS
    }
    old_account_id = txn.account_id
    new_account_id = changes.get("account_id")
    if new_account_id is not None and new_account_id != old_account_id:
        _require_visible_account(db, new_account_id)

    amount_cents = to_cents(changes["amount"]) if "amount" in changes else txn.amount_cents

    new_splits: list[TransactionSplit] | None = None
    if data.splits is not None:
        new_splits = _build_splits(db, data.splits, amount_cents)
    elif amount_cents != txn.amount_cents:
        # The amount moved without new splits: carry a single split along.
        if len(txn.splits) > 1:
            raise LedgerError(
                UNPROCESSABLE,
                "This transaction is split across several categories. "
                "Send its splits too, adding up to the new amount.",
            )
        if txn.splits:
            txn.splits[0].amount_cents = amount_cents
        else:
            new_splits = [TransactionSplit(amount_cents=amount_cents)]

    for field, value in changes.items():
        setattr(txn, field, value)
    if new_splits is not None:
        # Collection assignment, not a bulk DELETE: the replaced splits are
        # removed through the ORM, so the closed-year lock sees the change.
        txn.splits = new_splits
    db.flush()

    _learn_from(db, txn)
    recalculate_account_balances(db, [old_account_id, txn.account_id], commit=False)
    db.commit()
    db.refresh(txn)
    return txn


def delete_transaction(db: Session, transaction_id: str) -> None:
    txn = _visible_transaction(db, transaction_id)
    if txn is None:
        raise LedgerError(NOT_FOUND, "Transaction not found")
    account_id = txn.account_id
    # The serverless database has no ON DELETE SET NULL: clear the partner's
    # pointer here so it stops counting as a transfer.
    _detach_partners(db, [txn])
    db.delete(txn)
    db.flush()
    recalculate_account_balances(db, [account_id], commit=False)
    db.commit()


def _detach_partners(db: Session, txns: Sequence[Transaction]) -> None:
    """Clear every link pointing at, or held by a partner of, these transactions.

    Partners may sit in accounts the viewer cannot see; the link to them is
    already known to the viewer, and only the pointer back is cleared.
    """
    ids = {t.id for t in txns}
    partner_ids = {t.transfer_transaction_id for t in txns if t.transfer_transaction_id} - ids
    with unrestricted():
        stale = (
            db.query(Transaction)
            .filter(
                or_(Transaction.id.in_(partner_ids), Transaction.transfer_transaction_id.in_(ids)),
                Transaction.id.notin_(ids),
            )
            .all()
        )
    for other in stale:
        if other.transfer_transaction_id in ids:
            other.transfer_transaction_id = None


def link_transfer(db: Session, source_id: str, target_id: str) -> Transaction:
    """Pair two offsetting transactions in different accounts as one transfer."""
    source = _visible_transaction(db, source_id)
    target = _visible_transaction(db, target_id)
    if source is None or target is None:
        raise LedgerError(NOT_FOUND, "One or both transactions not found")
    if source.id == target.id:
        raise LedgerError(BAD_REQUEST, "Cannot link a transaction to itself")
    if source.account_id == target.account_id:
        raise LedgerError(UNPROCESSABLE, "A transfer moves money between two different accounts.")
    if source.amount_cents == 0 or source.amount_cents != -target.amount_cents:
        raise LedgerError(
            UNPROCESSABLE, "The two sides of a transfer must be the same amount, one out and one in."
        )

    _detach_partners(db, [source, target])
    source.transfer_transaction_id = target.id
    target.transfer_transaction_id = source.id
    db.flush()  # The closed-year lock covers both sides and any detached partner.
    db.commit()
    db.refresh(source)
    return source


def unlink_transfer(db: Session, transaction_id: str) -> Transaction:
    """Undo a transfer pairing, on both sides."""
    txn = _visible_transaction(db, transaction_id)
    if txn is None:
        raise LedgerError(NOT_FOUND, "Transaction not found")
    _detach_partners(db, [txn])
    txn.transfer_transaction_id = None
    db.flush()
    db.commit()
    db.refresh(txn)
    return txn
