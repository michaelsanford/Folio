import re
from bisect import bisect_left, bisect_right
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session, aliased

from app.core.batching import batched_commits
from app.core.period_lock import locked_before
from app.models.transaction import Transaction, TransactionSplit
from app.models.account import LIABILITY_TYPES, Account, AccountType
from app.models.category import Category, CategoryType
from app.core.money import to_cents


# Money arriving in one of these can only be a payment from another account.
LOAN_TYPES = LIABILITY_TYPES - {AccountType.CREDIT_CARD, AccountType.LINE_OF_CREDIT}

TRANSFER_WORDS_RE = re.compile(
    r"(?<![^\W\d_])(?:E-?TRANSFERS?|TRANSFERT?S?|VIREMENTS?|VIR|TRFS?|TFRS?|XFER|BR TO BR)(?![^\W\d_])",
    re.IGNORECASE,
)
PAYMENT_WORDS_RE = re.compile(
    r"(?<![^\W\d_])(?:PAYMENTS?|PAIEMENTS?|PYMT|PMT|AUTOPAY|THANK YOU|MERCI|CREDIT CARD|CARTE DE CR[EÉ]DIT)(?![^\W\d_])",
    re.IGNORECASE,
)

# What a row may be paired with (``transfer_pairing`` on preview items):
PAIR_ANY = "ANY"  # nothing says it is income or spending, or it reads as a transfer
PAIR_PAYMENT = "PAYMENT"  # categorized, but worded as a payment: only money landing on a debt
PAIR_LOAN = "LOAN"  # categorized as income or spending: only money landing on a loan


def transfer_pairing(category_types: Collection[CategoryType], *texts: str | None) -> str:
    """How freely a row may be paired, from its categories and its wording.

    Equal and opposite amounts a few days apart are often a coincidence: a $50
    grocery bill and a $50 refund on the card. A row with an income or expense
    category therefore needs a sign that it is a transfer. Loan payments are
    the exception, being commonly categorized as principal and interest.
    """
    if CategoryType.TRANSFER in category_types or not category_types:
        return PAIR_ANY
    text = " ".join(t for t in texts if t)
    if TRANSFER_WORDS_RE.search(text):
        return PAIR_ANY
    return PAIR_PAYMENT if PAYMENT_WORDS_RE.search(text) else PAIR_LOAN


@dataclass(frozen=True)
class TransferSide:
    """One half of a possible transfer: its account's type, currency and pairing."""

    account_type: AccountType | None = None
    currency: str | None = None  # None: unknown, matches any
    pairing: str = PAIR_ANY


def may_pair(outflow: TransferSide, inflow: TransferSide) -> bool:
    """Whether two offsetting rows can be the halves of one transfer.

    Used by the preview and by the linking after an import, so a pair shown
    before the import is a pair afterwards.
    """
    if outflow.currency and inflow.currency and outflow.currency.upper() != inflow.currency.upper():
        return False
    allowed = {PAIR_ANY}
    if inflow.account_type in LIABILITY_TYPES:
        allowed.add(PAIR_PAYMENT)
    if inflow.account_type in LOAN_TYPES:
        allowed.add(PAIR_LOAN)
    return outflow.pairing in allowed and inflow.pairing in allowed


def _may_pair_signed(cents: int, side: TransferSide, other: TransferSide) -> bool:
    return may_pair(side, other) if cents < 0 else may_pair(other, side)


def _side_columns(txn, account) -> tuple:
    """Columns describing ``txn`` as a transfer side; read back with ``_side_from``."""
    def has_category(*types: CategoryType):
        return (
            select(TransactionSplit.id)
            .join(Category, Category.id == TransactionSplit.category_id)
            .where(TransactionSplit.transaction_id == txn.id, Category.type.in_(types))
            .correlate(txn)
            .exists()
        )

    return (
        account.type,
        txn.currency,
        txn.raw_payee,
        txn.notes,
        has_category(CategoryType.TRANSFER),
        has_category(CategoryType.INCOME, CategoryType.EXPENSE),
    )


def _side_from(values: Sequence) -> TransferSide:
    account_type, currency, raw_payee, notes, is_transfer, is_cash_flow = values
    types = [CategoryType.TRANSFER] if is_transfer else [CategoryType.EXPENSE] if is_cash_flow else []
    return TransferSide(account_type, currency, transfer_pairing(types, raw_payee, notes))


class TransferMatch:
    def __init__(self, account_id: str, account_name: str, transaction_id: str | None = None):
        self.account_id = account_id
        self.account_name = account_name
        self.transaction_id = transaction_id


def find_potential_transfers(
    db: Session,
    current_account_id: str,
    transaction_date: datetime,
    amount: float,
    window_days: int = 3,
    side: TransferSide = TransferSide(),
) -> TransferMatch | None:
    """
    Searches for an opposing transaction in other accounts within ±window_days.
    e.g. If current transaction is -$500, looks for an existing +$500 transaction in another account.
    """
    # Exact integer comparison: with cents storage the old +/-0.01 float
    # tolerance is unnecessary and could match a genuinely different amount.
    opposing_cents = -to_cents(amount)
    start_date = transaction_date - timedelta(days=window_days)
    end_date = transaction_date + timedelta(days=window_days)

    # Search existing transactions in other accounts
    candidates = (
        db.query(Transaction, *_side_columns(Transaction, Account))
        .join(Account, Transaction.account_id == Account.id)
        .filter(
            Transaction.account_id != current_account_id,
            Transaction.transaction_date >= start_date,
            Transaction.transaction_date <= end_date,
            Transaction.amount_cents == opposing_cents,
            Transaction.transfer_transaction_id.is_(None),  # Not already paired
            *_open_dates(db, Transaction),
        )
        # Deterministic: the earliest candidate (then lowest id) wins, which is
        # also what ``find_potential_transfers_bulk`` picks.
        .order_by(Transaction.transaction_date.asc(), Transaction.id.asc())
        .all()
    )

    for match, *other in candidates:
        if _may_pair_signed(-opposing_cents, side, _side_from(other)):
            return TransferMatch(
                account_id=match.account_id,
                account_name=match.account.name if match.account else "Unknown Account",
                transaction_id=match.id,
            )
    return None


_ID_CHUNK = 500


def find_potential_transfers_bulk(
    db: Session,
    rows: Sequence[tuple[str, datetime, float]],
    window_days: int = 3,
    sides: Sequence[TransferSide] | None = None,
) -> list[TransferMatch | None]:
    """``find_potential_transfers`` for a whole statement in one query.

    ``rows`` are ``(current_account_id, transaction_date, amount)`` and
    ``sides`` what is known about each (see ``may_pair``); the result
    has one entry per row, identical to calling the per-row function for each.
    The per-row version ran a query per statement line (1,000+ round trips for
    a large file). Here one query (per 500 distinct amounts) fetches every
    unpaired transaction with an opposing amount inside the batch's overall
    date range, and each row is matched in Python against a per-amount bucket
    sorted the same way the per-row query orders its candidates.
    """
    if not rows:
        return []

    window = timedelta(days=window_days)
    wanted = sorted({-to_cents(amount) for _, _, amount in rows})
    start = min(dt for _, dt, _ in rows) - window
    end = max(dt for _, dt, _ in rows) + window

    buckets: dict[int, list[tuple[datetime, str, str, str, TransferSide]]] = {}
    open_dates = _open_dates(db, Transaction)
    for i in range(0, len(wanted), _ID_CHUNK):
        found = (
            db.query(
                Transaction.transaction_date,
                Transaction.id,
                Transaction.account_id,
                Transaction.amount_cents,
                Account.name,
                *_side_columns(Transaction, Account),
            )
            .join(Account, Transaction.account_id == Account.id)
            .filter(
                Transaction.transaction_date >= start,
                Transaction.transaction_date <= end,
                Transaction.amount_cents.in_(wanted[i : i + _ID_CHUNK]),
                Transaction.transfer_transaction_id.is_(None),
                *open_dates,
            )
            .all()
        )
        for txn_date, txn_id, account_id, cents, account_name, *other in found:
            buckets.setdefault(cents, []).append((txn_date, txn_id, account_id, account_name, _side_from(other)))

    dates_by_cents: dict[int, list[datetime]] = {}
    for cents, bucket in buckets.items():
        bucket.sort(key=lambda c: (c[0], c[1]))
        dates_by_cents[cents] = [c[0] for c in bucket]

    results: list[TransferMatch | None] = []
    for (current_account_id, dt, amount), side in zip(rows, sides or [TransferSide()] * len(rows), strict=True):
        cents = -to_cents(amount)
        bucket = buckets.get(cents)
        match: TransferMatch | None = None
        if bucket:
            dates = dates_by_cents[cents]
            lo = bisect_left(dates, dt - window)
            hi = bisect_right(dates, dt + window)
            for _, txn_id, account_id, account_name, other in bucket[lo:hi]:
                if account_id != current_account_id and _may_pair_signed(-cents, side, other):
                    match = TransferMatch(
                        account_id=account_id,
                        account_name=account_name,
                        transaction_id=txn_id,
                    )
                    break
        results.append(match)
    return results


def apply_potential_transfers(
    db: Session,
    items: Sequence[Any],
    rows: Sequence[tuple[str, datetime, float]],
    account_types: Sequence[str | None],
    window_days: int = 3,
) -> None:
    """Fill each preview item's potential transfer from the matching ``rows`` entry.

    Runs after classification: the suggested category decides how freely a row
    pairs, exactly as the saved category does when transfers are linked.
    """
    category_types = dict(db.query(Category.id, Category.type).all())
    sides = []
    for item, account_type in zip(items, account_types, strict=True):
        category_type = category_types.get(item.suggested_category_id)
        item.transfer_pairing = transfer_pairing([category_type] if category_type else [], item.raw_payee, item.notes)
        sides.append(
            TransferSide(AccountType(account_type) if account_type else None, item.currency, item.transfer_pairing)
        )
    for item, match in zip(items, find_potential_transfers_bulk(db, rows, window_days, sides), strict=True):
        item.potential_transfer_account_id = match.account_id if match else None
        item.potential_transfer_account_name = match.account_name if match else None


def _open_dates(db: Session, *tables) -> list:
    """Conditions keeping closed years out: their transactions cannot be paired."""
    boundary = locked_before(db)
    return [t.transaction_date >= boundary for t in tables] if boundary is not None else []


def _candidate_pairs(db: Session, window_days: int, anchor_ids: list[str] | None) -> list[tuple]:
    """Offsetting (outflow, inflow) candidates from one self-join per id chunk.

    Matches opposite ``amount_cents`` in the same currency and a *different*
    account where both sides are still unpaired and ``may_pair`` allows it. The
    join uses a window one day wider than requested (cheap, index-friendly) and
    the exact +/- ``window_days`` check is applied in Python on real datetimes.
    """
    a = aliased(Transaction)
    b = aliased(Transaction)
    a_account = aliased(Account)
    b_account = aliased(Account)
    slack = window_days + 1
    base = (
        db.query(
            a.id, a.amount_cents, a.transaction_date,
            b.id, b.transaction_date,
            *_side_columns(a, a_account),
            *_side_columns(b, b_account),
        )
        .join(
            b,
            and_(
                b.amount_cents == -a.amount_cents,
                b.account_id != a.account_id,
                b.currency == a.currency,
                b.transfer_transaction_id.is_(None),
                b.transaction_date >= a.transaction_date - timedelta(days=slack),
                b.transaction_date <= a.transaction_date + timedelta(days=slack),
            ),
        )
        .join(a_account, a_account.id == a.account_id)
        .join(b_account, b_account.id == b.account_id)
        .filter(a.transfer_transaction_id.is_(None), a.amount_cents != 0, *_open_dates(db, a, b))
    )

    window = timedelta(days=window_days)
    pairs: list[tuple] = []

    def _collect(rows) -> None:
        for a_id, a_cents, a_date, b_id, b_date, *sides in rows:
            if abs(b_date - a_date) > window:
                continue
            half = len(sides) // 2
            if not _may_pair_signed(a_cents, _side_from(sides[:half]), _side_from(sides[half:])):
                continue
            # Normalise to (outflow, inflow) so each pair is seen once from one side.
            if a_cents < 0:
                pairs.append((a_date, abs(b_date - a_date), a_id, b_id))
            else:
                pairs.append((b_date, abs(b_date - a_date), b_id, a_id))

    if anchor_ids is None:
        _collect(base.filter(a.amount_cents < 0).all())
    else:
        for i in range(0, len(anchor_ids), _ID_CHUNK):
            _collect(base.filter(a.id.in_(anchor_ids[i : i + _ID_CHUNK])).all())
    return pairs


def link_offsetting_transfers(
    db: Session,
    window_days: int = 3,
    transaction_ids: list[str] | None = None,
) -> tuple[int, int]:
    """Link offsetting transactions across accounts so they stop reading as cash flow.

    With ``transaction_ids`` (the import path) only pairs involving those rows
    are considered -- the previous implementation walked every unpaired
    transaction in the vault with several queries each (~90k statements and
    30+ s at 50k rows) after every import. Without it, every unpaired outflow
    is considered (the maintenance ``detect-transfers`` repair).

    Pairing is greedy: outflows in date order, each taking the closest
    unpaired counterpart. Returns ``(pairs_linked, transactions_scanned)``.
    """
    if transaction_ids is not None:
        anchor_ids = list(dict.fromkeys(i for i in transaction_ids if i))
        if not anchor_ids:
            return 0, 0
        scanned = len(anchor_ids)
    else:
        anchor_ids = None
        scanned = (
            db.query(func.count(Transaction.id))
            .filter(Transaction.transfer_transaction_id.is_(None))
            .scalar()
        ) or 0

    pairs = _candidate_pairs(db, window_days, anchor_ids)
    if not pairs:
        return 0, scanned

    pairs.sort(key=lambda p: (p[0], p[1], p[2], p[3]))
    used: set[str] = set()
    chosen: list[tuple[str, str]] = []
    for _, _, out_id, in_id in pairs:
        if out_id in used or in_id in used:
            continue
        used.add(out_id)
        used.add(in_id)
        chosen.append((out_id, in_id))

    ids = list(used)
    by_id: dict[str, Transaction] = {}
    for i in range(0, len(ids), _ID_CHUNK):
        for txn in db.query(Transaction).filter(Transaction.id.in_(ids[i : i + _ID_CHUNK])).all():
            by_id[txn.id] = txn

    linked = 0
    with batched_commits(db) as batch:
        for out_id, in_id in chosen:
            out_txn, in_txn = by_id.get(out_id), by_id.get(in_id)
            if out_txn is None or in_txn is None:
                continue
            if out_txn.transfer_transaction_id or in_txn.transfer_transaction_id:
                continue
            out_txn.transfer_transaction_id = in_txn.id
            in_txn.transfer_transaction_id = out_txn.id
            linked += 1
            batch.changed(2)

    return linked, scanned


def annotate_in_batch_transfers(
    items: list[Any],
    account_labels: dict[str, str],
    window_days: int = 3,
    account_types: dict[str, AccountType] | None = None,
) -> None:
    """Highlight offsetting transfers across different accounts inside a multi-account preview.

    The frontend does the same across files (mergePreviews.ts); keep them alike.
    """

    def _side(item: Any) -> TransferSide:
        return TransferSide(
            (account_types or {}).get(item.source_account_key),
            getattr(item, "currency", None),
            getattr(item, "transfer_pairing", PAIR_ANY),
        )

    parsed_meta: list[tuple[int, str, datetime, int]] = []
    for idx, item in enumerate(items):
        key = getattr(item, "source_account_key", None)
        cents = to_cents(getattr(item, "amount", 0.0))
        if not key or cents == 0:
            continue
        try:
            dt = datetime.strptime(str(item.transaction_date)[:10], "%Y-%m-%d")
        except ValueError:
            continue
        parsed_meta.append((idx, key, dt, cents))

    # Inflow positions bucketed by cents: each outflow scans only the later
    # rows with the exact opposing amount, in the same order the former nested
    # loop over every row visited them.
    inflows_by_cents: dict[int, list[int]] = {}
    for pos, (_, _, _, cents) in enumerate(parsed_meta):
        if cents > 0:
            inflows_by_cents.setdefault(cents, []).append(pos)

    paired_indices: set[int] = set()
    for pos, (idx_a, key_a, dt_a, cents_a) in enumerate(parsed_meta):
        if idx_a in paired_indices or cents_a >= 0:
            continue
        positions = inflows_by_cents.get(-cents_a)
        if not positions:
            continue
        for pos_b in positions[bisect_right(positions, pos) :]:
            idx_b, key_b, dt_b, _ = parsed_meta[pos_b]
            if idx_b in paired_indices or key_a == key_b:
                continue
            if abs((dt_a - dt_b).days) <= window_days and may_pair(_side(items[idx_a]), _side(items[idx_b])):
                item_a = items[idx_a]
                item_b = items[idx_b]
                if not item_a.potential_transfer_account_name:
                    item_a.potential_transfer_account_name = account_labels.get(key_b)
                    if not item_a.potential_transfer_account_id and item_b.account_id:
                        item_a.potential_transfer_account_id = item_b.account_id
                if not item_b.potential_transfer_account_name:
                    item_b.potential_transfer_account_name = account_labels.get(key_a)
                    if not item_b.potential_transfer_account_id and item_a.account_id:
                        item_b.potential_transfer_account_id = item_a.account_id
                paired_indices.add(idx_a)
                paired_indices.add(idx_b)
                break
