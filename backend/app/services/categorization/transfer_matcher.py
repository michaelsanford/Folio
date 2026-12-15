from bisect import bisect_left, bisect_right
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any
from sqlalchemy import and_, func
from sqlalchemy.orm import Session, aliased

from app.core.batching import batched_commits
from app.core.period_lock import locked_before
from app.models.transaction import Transaction
from app.models.account import Account
from app.core.money import to_cents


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
    match = (
        db.query(Transaction)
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
        .first()
    )

    if match:
        return TransferMatch(
            account_id=match.account_id,
            account_name=match.account.name if match.account else "Unknown Account",
            transaction_id=match.id,
        )

    # If no exact transaction found, check if there is an active account that could be a target
    # e.g., if checking account payment says "AUTOPAY CHASE CREDIT CARD", detect Chase account
    return None


_ID_CHUNK = 500


def find_potential_transfers_bulk(
    db: Session,
    rows: Sequence[tuple[str, datetime, float]],
    window_days: int = 3,
) -> list[TransferMatch | None]:
    """``find_potential_transfers`` for a whole statement in one query.

    ``rows`` are ``(current_account_id, transaction_date, amount)``; the result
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

    buckets: dict[int, list[tuple[datetime, str, str, str]]] = {}
    open_dates = _open_dates(db, Transaction)
    for i in range(0, len(wanted), _ID_CHUNK):
        found = (
            db.query(
                Transaction.transaction_date,
                Transaction.id,
                Transaction.account_id,
                Transaction.amount_cents,
                Account.name,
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
        for txn_date, txn_id, account_id, cents, account_name in found:
            buckets.setdefault(cents, []).append((txn_date, txn_id, account_id, account_name))

    dates_by_cents: dict[int, list[datetime]] = {}
    for cents, bucket in buckets.items():
        bucket.sort(key=lambda c: (c[0], c[1]))
        dates_by_cents[cents] = [c[0] for c in bucket]

    results: list[TransferMatch | None] = []
    for current_account_id, dt, amount in rows:
        cents = -to_cents(amount)
        bucket = buckets.get(cents)
        match: TransferMatch | None = None
        if bucket:
            dates = dates_by_cents[cents]
            lo = bisect_left(dates, dt - window)
            hi = bisect_right(dates, dt + window)
            for _, txn_id, account_id, account_name in bucket[lo:hi]:
                if account_id != current_account_id:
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
    window_days: int = 3,
) -> None:
    """Fill each preview item's potential transfer from the matching ``rows`` entry."""
    for item, match in zip(items, find_potential_transfers_bulk(db, rows, window_days), strict=True):
        item.potential_transfer_account_id = match.account_id if match else None
        item.potential_transfer_account_name = match.account_name if match else None


def _open_dates(db: Session, *tables) -> list:
    """Conditions keeping closed years out: their transactions cannot be paired."""
    boundary = locked_before(db)
    return [t.transaction_date >= boundary for t in tables] if boundary is not None else []


def _candidate_pairs(db: Session, window_days: int, anchor_ids: list[str] | None) -> list[tuple]:
    """Offsetting (outflow, inflow) candidates from one self-join per id chunk.

    Matches opposite ``amount_cents`` in a *different* account where both sides
    are still unpaired. The join uses a window one day wider than requested
    (cheap, index-friendly) and the exact +/- ``window_days`` check is applied
    in Python on real datetimes.
    """
    a = aliased(Transaction)
    b = aliased(Transaction)
    slack = window_days + 1
    base = (
        db.query(
            a.id, a.amount_cents, a.transaction_date,
            b.id, b.transaction_date,
        )
        .join(
            b,
            and_(
                b.amount_cents == -a.amount_cents,
                b.account_id != a.account_id,
                b.transfer_transaction_id.is_(None),
                b.transaction_date >= a.transaction_date - timedelta(days=slack),
                b.transaction_date <= a.transaction_date + timedelta(days=slack),
            ),
        )
        .filter(a.transfer_transaction_id.is_(None), a.amount_cents != 0, *_open_dates(db, a, b))
    )

    window = timedelta(days=window_days)
    pairs: list[tuple] = []

    def _collect(rows) -> None:
        for a_id, a_cents, a_date, b_id, b_date in rows:
            if abs(b_date - a_date) > window:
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
) -> None:
    """Highlight offsetting transfers across different accounts inside a multi-account preview."""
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
            if abs((dt_a - dt_b).days) <= window_days:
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
