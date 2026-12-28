"""Creating, editing, deleting and linking transactions.

Every mutation here ends in exactly one commit. The row, the payee rule it
teaches and the account balances it moves land together or not at all, so
when ``DbRetryMiddleware`` replays a request after a write conflict there is
no half-saved first attempt to duplicate (manual transactions have no import
hash to deduplicate them).

Editing one transaction moves its account's balance by the change in that
transaction's contribution (``apply_balance_deltas``), with an atomic
``UPDATE ... SET current_balance_cents = current_balance_cents + delta``: no
re-sum of the account's history, and two concurrent edits to one account
cannot lose either update. Imports and repairs re-sum with
``recalculate_account_balances``.

Changes go through ORM objects, never bulk ``query().delete()``/``update()``,
so the closed-year lock (``core/period_lock``, a ``before_flush`` listener)
sees every row a request touches.

Invariant kept on every write: a transaction's splits add up to its amount,
to the cent. Dashboards and budgets sum splits; account balances sum
transactions; the two must agree.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from datetime import UTC, date, datetime, time, timedelta

from sqlalchemy import and_, case, delete, func, literal, or_, select, update
from sqlalchemy.orm import Session, selectinload
from sqlalchemy.orm.attributes import set_committed_value

from app.core import clock, receipt_store
from app.core.closed_accounts import AccountClosedError
from app.core.money import from_cents, to_cents
from app.core.period_lock import TransferPartnerClosedError, locked_before, open_period
from app.core.visibility import unrestricted
from app.models.account import INVESTMENT_ACCOUNT_TYPES, Account
from app.models.category import Category
from app.models.household import HouseholdMember
from app.models.receipt import Receipt
from app.models.tag import TransactionTag
from app.models.transaction import Transaction, TransactionSplit, TransactionStatus
from app.schemas.transaction import TransactionCreate, TransactionSplitCreate, TransactionUpdate
from app.services import receipts, tags

NOT_FOUND = 404
BAD_REQUEST = 400
CONFLICT = 409
UNPROCESSABLE = 422

# Columns that cannot be NULL: an explicit ``null`` in an update leaves them as they are.
_REQUIRED_FIELDS = frozenset({"account_id", "transaction_date", "raw_payee", "amount", "currency", "status"})


class LedgerError(Exception):
    """A request the ledger refuses; the router turns it into an HTTP error."""

    def __init__(self, status_code: int, message: str, code: str | None = None):
        self.status_code = status_code
        self.message = message
        self.code = code
        super().__init__(message)


# --------------------------------------------------------------------------- balances


def accounts_valued_from_holdings(db: Session, accounts: Iterable[Account]) -> set[str]:
    """Investment accounts with holdings: their balance is the market value the
    quote revaluation sets (``revalue_accounts``), so transactions never move
    it. An investment account with no holdings is tracked by its transactions
    like any other."""
    from app.models.investment import Holding

    ids = [a.id for a in accounts if a.type in INVESTMENT_ACCOUNT_TYPES]
    if not ids:
        return set()
    return set(db.scalars(select(Holding.account_id).where(Holding.account_id.in_(ids)).distinct()))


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
    from_holdings = accounts_valued_from_holdings(db, accounts)
    for account in accounts:
        # A closed account's balance stays as it was closed: zero.
        if account.id in from_holdings or not account.is_active:
            balances[account.id] = float(from_cents(account.current_balance_cents))
            continue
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


def _counted_from(account: Account) -> datetime | None:
    """The first moment whose transactions move the balance: midnight after
    the anchor day (``None``: every transaction counts)."""
    if account.balance_anchor_date is None:
        return None
    return datetime.combine(account.balance_anchor_date + timedelta(days=1), time.min)


def _as_stored(value: datetime | date) -> datetime:
    """A transaction date as the database holds it: naive UTC wall time (the
    connection's time zone, core/database.py), a bare date at midnight."""
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            value = value.astimezone(UTC).replace(tzinfo=None)
        return value
    return datetime.combine(value, time.min)


def ledger_contribution(account: Account, amount_cents: int, transaction_date: datetime | date) -> int:
    """What one transaction adds to its account's ledger sum: its amount if it
    is dated after the anchor day, else nothing (the anchor already holds it).
    Same rule as ``recalculate_account_balances``."""
    cutoff = _counted_from(account)
    if cutoff is not None and _as_stored(transaction_date) < cutoff:
        return 0
    return amount_cents


def ledger_balance_at(db: Session, account: Account, day: date) -> int:
    """The ledger sum, in cash-flow sign, at the end of ``day``.

    With an anchor on a later day, what came between is taken back off it.
    Agrees with ``recalculate_account_balances``.
    """
    end = datetime.combine(day + timedelta(days=1), time.min)
    when = Transaction.transaction_date
    start = _counted_from(account)
    if start is None:
        counted = case((when < end, Transaction.amount_cents), else_=0)
    else:
        counted = case(
            (and_(when >= start, when < end), Transaction.amount_cents),
            (and_(when >= end, when < start), -Transaction.amount_cents),
            else_=0,
        )
    total = db.scalar(select(func.sum(counted)).where(Transaction.account_id == account.id))
    return (account.balance_anchor_cents or 0) + int(total or 0)


def apply_balance_deltas(db: Session, deltas: Mapping[Account, int]) -> dict[str, float]:
    """Move each account's balance by a change in its ledger sum (cash-flow
    sign) and record today's snapshot. Flush-only: the caller commits.

    The balance is moved in the database, ``current_balance_cents + delta``,
    not read, changed and written back, so a concurrent edit to the same
    account is never lost.

    A delta is only meaningful on a balance already derived from the ledger.
    Every derivation (``recalculate_account_balances``, this function) records
    a snapshot, so an account with none -- new, or whose balance was set
    directly -- is summed once with ``recalculate_account_balances`` instead.
    Returns ``{account_id: balance_dollars}``.
    """
    from app.models.account import balance_from_ledger_cents
    from app.models.snapshot import AccountBalanceSnapshot

    today = clock.today()
    balances: dict[str, float] = {}
    from_holdings = accounts_valued_from_holdings(db, deltas)
    for account, ledger_delta in deltas.items():
        if account.id in from_holdings or not account.is_active:
            balances[account.id] = float(from_cents(account.current_balance_cents))
            continue
        # Today's snapshot if there is one, else any: one indexed lookup.
        snapshot = db.scalars(
            select(AccountBalanceSnapshot)
            .where(AccountBalanceSnapshot.account_id == account.id)
            .order_by((AccountBalanceSnapshot.as_of_date == today).desc())
            .limit(1)
        ).first()
        if snapshot is None:
            balances.update(recalculate_account_balances(db, [account.id], commit=False))
            continue

        balance_delta = balance_from_ledger_cents(account.type, ledger_delta)
        if balance_delta:
            stmt = (
                update(Account)
                .where(Account.id == account.id, Account.is_active.is_(True))
                .values(current_balance_cents=Account.current_balance_cents + balance_delta)
                .returning(Account.current_balance_cents)
                .execution_options(synchronize_session=False)
            )
            balance_cents = db.execute(stmt).scalar_one_or_none()
            if balance_cents is None:  # Closed by someone else a moment ago.
                raise AccountClosedError()
            # Already in the database: keep the ORM from writing it back.
            set_committed_value(account, "current_balance_cents", balance_cents)
        else:
            balance_cents = account.current_balance_cents

        if snapshot.as_of_date == today:
            snapshot.balance_cents = balance_cents
        else:
            db.add(AccountBalanceSnapshot(account_id=account.id, as_of_date=today, balance_cents=balance_cents))
        balances[account.id] = float(from_cents(balance_cents))
    db.flush()
    return balances


def _add_delta(deltas: dict[Account, int], account: Account, cents: int) -> None:
    deltas[account] = deltas.get(account, 0) + cents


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
    from app.services.categorization.rule_learning import auto_learn_rule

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


def _require_visible_account(db: Session, account_id: str) -> Account:
    account = db.query(Account).filter(Account.id == account_id).first()
    if account is None:
        raise LedgerError(NOT_FOUND, "Account not found")
    return account


def _require_member(db: Session, member_id: str | None) -> None:
    if member_id is not None and db.get(HouseholdMember, member_id) is None:
        raise LedgerError(UNPROCESSABLE, "That household member doesn't exist.")


def _account_of(db: Session, txn: Transaction) -> Account:
    # Visible: the transaction was loaded through the visibility filter.
    return db.get(Account, txn.account_id)


# --------------------------------------------------------------------------- mutations


def create_transaction(db: Session, data: TransactionCreate) -> Transaction:
    account = _require_visible_account(db, data.account_id)
    _require_member(db, data.assigned_member_id)

    txn = Transaction(**data.model_dump(exclude={"splits", "tag_ids"}))
    txn.splits = _build_splits(db, data.splits, txn.amount_cents)
    db.add(txn)
    db.flush()  # The closed-year lock runs here.
    if data.tag_ids:
        tags.set_tags(db, txn.id, data.tag_ids)

    _learn_from(db, txn)
    apply_balance_deltas(db, {account: ledger_contribution(account, txn.amount_cents, txn.transaction_date)})
    db.commit()
    db.refresh(txn)
    return txn


def moves_reconciled_money(db: Session, txn: Transaction, changes: Mapping) -> bool:
    """Whether ``changes`` would alter what a statement was agreed on: the
    amount, the day or the account of a reconciled transaction. In a closed
    year the lock refuses the change, so there is nothing to confirm."""
    if txn.status != TransactionStatus.RECONCILED:
        return False
    boundary = locked_before(db)
    if boundary is not None and txn.transaction_date < boundary:
        return False
    amount, when, account_id = (changes.get(k) for k in ("amount", "transaction_date", "account_id"))
    return (
        (amount is not None and to_cents(amount) != txn.amount_cents)
        or (when is not None and _as_stored(when).date() != txn.transaction_date.date())
        or (account_id is not None and account_id != txn.account_id)
    )


def update_transaction(db: Session, transaction_id: str, data: TransactionUpdate) -> Transaction:
    txn = _visible_transaction(db, transaction_id)
    if txn is None:
        raise LedgerError(NOT_FOUND, "Transaction not found")

    changes = {
        field: value
        for field, value in data.model_dump(
            exclude={"splits", "tag_ids", "confirm_reconciled"}, exclude_unset=True
        ).items()
        if value is not None or field not in _REQUIRED_FIELDS
    }
    if moves_reconciled_money(db, txn, changes):
        if not data.confirm_reconciled:
            raise LedgerError(
                CONFLICT,
                "This transaction has been reconciled with a statement. Changing its amount, date or "
                "account means it is no longer reconciled. Confirm to change it anyway.",
                code="reconciled",
            )
        changes["status"] = TransactionStatus.CLEARED
    old_account = _account_of(db, txn)
    old_contribution = ledger_contribution(old_account, txn.amount_cents, txn.transaction_date)
    new_account = old_account
    new_account_id = changes.get("account_id")
    if new_account_id is not None and new_account_id != old_account.id:
        new_account = _require_visible_account(db, new_account_id)

    # An unchanged link is left alone: it may point at someone since removed.
    if changes.get("assigned_member_id") != txn.assigned_member_id:
        _require_member(db, changes.get("assigned_member_id"))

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
    if changes.keys() & {"amount", "account_id"}:
        _unlink_if_not_offsetting(db, txn)
    if data.tag_ids is not None:
        tags.set_tags(db, txn.id, data.tag_ids)
    db.flush()

    # Tagging alone says nothing about the payee's category.
    if data.model_fields_set - {"confirm_reconciled"} != {"tag_ids"}:
        _learn_from(db, txn)
    deltas: dict[Account, int] = {}
    _add_delta(deltas, old_account, -old_contribution)
    _add_delta(deltas, new_account, ledger_contribution(new_account, txn.amount_cents, txn.transaction_date))
    apply_balance_deltas(db, deltas)
    db.commit()
    db.refresh(txn)
    return txn


def delete_transaction(db: Session, transaction_id: str) -> None:
    txn = _visible_transaction(db, transaction_id)
    if txn is None:
        raise LedgerError(NOT_FOUND, "Transaction not found")
    account = _account_of(db, txn)
    contribution = ledger_contribution(account, txn.amount_cents, txn.transaction_date)
    # The serverless database has no ON DELETE SET NULL: clear the partner's
    # pointer here so it stops counting as a transfer.
    _detach_partners(db, [txn])
    # Nor ON DELETE CASCADE.
    files = receipts.storage_keys(db, Receipt.transaction_id == txn.id)
    for model in (TransactionTag, Receipt):
        db.execute(delete(model).where(model.transaction_id == txn.id))
    db.delete(txn)
    db.flush()
    apply_balance_deltas(db, {account: -contribution})
    db.commit()
    receipt_store.discard(files)


def _detach_partners(db: Session, txns: Sequence[Transaction]) -> None:
    """Clear every link pointing at, or held by a partner of, these transactions.

    Partners may sit in accounts the viewer cannot see; the link to them is
    already known to the viewer, and only the pointer back is cleared.
    Refused when a partner is in a closed year: without its link it would
    count as income or spending there.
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
    linked = [other for other in stale if other.transfer_transaction_id in ids]
    boundary = locked_before(db)
    for other in linked:
        if boundary is not None and other.transaction_date < boundary:
            raise TransferPartnerClosedError(other.transaction_date.year)
    for other in linked:
        other.transfer_transaction_id = None


def _offset(one: Transaction, other: Transaction) -> bool:
    """Whether two transactions can be the two sides of one transfer."""
    return (
        one.account_id != other.account_id
        and one.amount_cents != 0
        and one.amount_cents == -other.amount_cents
    )


def _unlink_if_not_offsetting(db: Session, txn: Transaction) -> None:
    """Undo a transfer an edit has broken, so the difference shows up as income
    or spending instead of staying hidden in two linked rows."""
    if txn.transfer_transaction_id is None:
        return
    with unrestricted(), db.no_autoflush:
        partner = db.query(Transaction).filter(Transaction.id == txn.transfer_transaction_id).first()
        if partner is not None and _offset(txn, partner):
            return
        _detach_partners(db, [txn])
    txn.transfer_transaction_id = None


TRANSFER_CANDIDATE_DAYS = 14
TRANSFER_CANDIDATE_LIMIT = 20


def transfer_candidates(db: Session, transaction_id: str) -> list[Transaction]:
    """Unlinked, editable transactions that offset this one (see ``_offset``),
    at most ``TRANSFER_CANDIDATE_DAYS`` days either side, closest date first."""
    source = _visible_transaction(db, transaction_id)
    if source is None:
        raise LedgerError(NOT_FOUND, "Transaction not found")
    boundary = locked_before(db)
    if source.amount_cents == 0 or (boundary is not None and source.transaction_date < boundary):
        return []

    day = source.transaction_date.date()
    reach = timedelta(days=TRANSFER_CANDIDATE_DAYS)
    # Visibility-filtered, so a hidden account's rows never appear.
    found = (
        db.query(Transaction)
        .options(selectinload(Transaction.splits))
        .filter(
            Transaction.account_id != source.account_id,
            # As automatic pairing: the same number in another currency is a coincidence.
            Transaction.currency == source.currency,
            Transaction.amount_cents == -source.amount_cents,
            Transaction.transfer_transaction_id.is_(None),
            Transaction.transaction_date >= datetime.combine(day - reach, time.min),
            Transaction.transaction_date <= datetime.combine(day + reach, time.max),
            open_period(db),
        )
        .all()
    )
    # Few rows share an exact amount within a month, so the order is made here.
    found.sort(key=lambda t: (abs((t.transaction_date.date() - day).days), t.transaction_date, t.id))
    return found[:TRANSFER_CANDIDATE_LIMIT]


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
    if not _offset(source, target):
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
