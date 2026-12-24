"""Account balance history.

The dashboard used to build its "6-month net worth progression" by appending the
*current* net worth six times, producing a flat line presented as a trend. These
helpers record and reconstruct genuine daily balances instead.
"""
from bisect import bisect_right
from datetime import date, datetime, timedelta

from dateutil.relativedelta import relativedelta
from sqlalchemy import and_, func
from sqlalchemy.orm import Session

from app.core import clock
from app.core.money import from_cents
from app.services.fx import household_amount_cents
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


def net_worth_series(
    db: Session,
    asset_types: set,
    liability_types: set,
    months: int = 12,
    exclude_account_ids=(),
    rates=None,
) -> list[tuple[str, float, float, float]]:
    """Build (label, assets, liabilities, net_worth) points from recorded snapshots.

    For each month the most recent snapshot at or before month end is used, so a
    month with no activity carries the last known balance forward rather than
    dropping to zero. Other-currency accounts are converted with ``rates``
    (the stored rates); an account whose currency has none is left out.
    """
    excluded = set(exclude_account_ids)
    accounts = [
        a for a in db.query(Account).filter(Account.is_active.is_(True)).all() if a.id not in excluded
    ]
    if not accounts:
        return []

    now = clock.now_local()
    month_ends: list[tuple[str, date]] = []
    for i in range(months - 1, -1, -1):
        month_ref = now - relativedelta(months=i)
        # Last day of that month.
        first_of_next = (datetime(month_ref.year, month_ref.month, 1) + relativedelta(months=1)).date()
        month_ends.append((month_ref.strftime("%b %Y"), first_of_next - timedelta(days=1)))
    last_end = month_ends[-1][1]

    # Only snapshots that can matter are read: the last one of every (account,
    # calendar month) inside the window, plus each account's last snapshot
    # before the window (the balance carried into its first months). Older
    # history is never loaded, so the dashboard does not slow as years pile up.
    first_end = month_ends[0][1]
    window_start = date(first_end.year, first_end.month, 1)
    account_ids = [a.id for a in accounts]
    snap = AccountBalanceSnapshot

    month_key = func.to_char(snap.as_of_date, "YYYY-MM")
    latest_per_month = (
        db.query(snap.account_id.label("account_id"), func.max(snap.as_of_date).label("as_of_date"))
        .filter(snap.account_id.in_(account_ids), snap.as_of_date >= window_start, snap.as_of_date <= last_end)
        .group_by(snap.account_id, month_key)
        .subquery()
    )
    latest_before = (
        db.query(snap.account_id.label("account_id"), func.max(snap.as_of_date).label("as_of_date"))
        .filter(snap.account_id.in_(account_ids), snap.as_of_date < window_start)
        .group_by(snap.account_id)
        .subquery()
    )
    rows = []
    for latest in (latest_before, latest_per_month):
        rows += (
            db.query(snap.account_id, snap.as_of_date, snap.balance_cents)
            .join(
                latest,
                and_(snap.account_id == latest.c.account_id, snap.as_of_date == latest.c.as_of_date),
            )
            .all()
        )
    rows.sort(key=lambda r: (r[0], r[1]))

    history: dict[str, tuple[list[date], list[int]]] = {}
    for account_id, as_of, balance_cents in rows:
        dates, balances = history.setdefault(account_id, ([], []))
        dates.append(as_of)
        balances.append(balance_cents)

    points: list[tuple[str, float, float, float]] = []
    for label, month_end in month_ends:
        assets_cents = 0
        liabilities_cents = 0
        for account in accounts:
            series = history.get(account.id)
            if not series:
                continue
            # Most recent snapshot at or before month end (carried forward).
            pos = bisect_right(series[0], month_end)
            if pos == 0:
                continue
            balance = household_amount_cents(series[1][pos - 1], account.currency, rates or {})
            if account.type in asset_types:
                assets_cents += balance
            elif account.type in liability_types:
                liabilities_cents += balance  # owed is positive; a card in credit is negative

        points.append((
            label,
            float(from_cents(assets_cents)),
            float(from_cents(liabilities_cents)),
            float(from_cents(assets_cents - liabilities_cents)),
        ))

    return points
