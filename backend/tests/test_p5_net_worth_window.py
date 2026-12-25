"""net_worth_series reads only the window plus the balance carried into it."""
from bisect import bisect_right
from datetime import date, timedelta

from dateutil.relativedelta import relativedelta

from app.core import clock
from app.core.money import from_cents
from app.models.account import Account, AccountType
from app.models.snapshot import AccountBalanceSnapshot
from app.services.analytics.engine import ASSET_TYPES, LIABILITY_TYPES
from app.services.snapshots.net_worth import net_worth_series
from tests.b_query_counter import count_queries


def _account(db, name, acc_type):
    acc = Account(name=name, type=acc_type)
    db.add(acc)
    db.flush()
    return acc


def _reference(db, accounts, months):
    """The unbounded definition: latest snapshot at or before each month end."""
    now = clock.now_local()
    out = []
    for i in range(months - 1, -1, -1):
        ref = now - relativedelta(months=i)
        end = date(ref.year, ref.month, 1) + relativedelta(months=1) - timedelta(days=1)
        assets = liabilities = 0
        known = i == 0
        for acc in accounts:
            if i == 0:  # this month is today's balance
                bal = acc.current_balance_cents
                assets, liabilities = (
                    (assets + bal, liabilities) if acc.type in ASSET_TYPES else (assets, liabilities + bal)
                )
                continue
            snaps = sorted(
                (s.as_of_date, s.balance_cents)
                for s in db.query(AccountBalanceSnapshot).filter_by(account_id=acc.id)
            )
            pos = bisect_right([d for d, _ in snaps], end)
            if not pos:
                continue
            known = True
            bal = snaps[pos - 1][1]
            if acc.type in ASSET_TYPES:
                assets += bal
            elif acc.type in LIABILITY_TYPES:
                liabilities += bal
        if not known:
            out.append((ref.strftime("%b %Y"), None, None, None))
            continue
        out.append((ref.strftime("%b %Y"), float(from_cents(assets)), float(from_cents(liabilities)),
                    float(from_cents(assets - liabilities))))
    return out


def test_windowed_series_matches_the_unbounded_one(db_session):
    today = clock.today()
    savings = _account(db_session, "Savings", AccountType.SAVINGS)
    card = _account(db_session, "Card", AccountType.CREDIT_CARD)
    gappy = _account(db_session, "Gappy", AccountType.CHECKING)
    only_old = _account(db_session, "Old", AccountType.CHECKING)
    late = _account(db_session, "Late", AccountType.CHECKING)

    # Savings: years of history, before and inside the 6-month window.
    for m in range(0, 40):
        db_session.add(AccountBalanceSnapshot(
            account_id=savings.id, as_of_date=today - timedelta(days=17 * m), balance_cents=100_00 * (m + 1)))
    # Card: one snapshot long before the window only (carried across it).
    db_session.add(AccountBalanceSnapshot(account_id=card.id, as_of_date=today - timedelta(days=900), balance_cents=55_00))
    # Gappy: one old snapshot and one recent, nothing between.
    db_session.add(AccountBalanceSnapshot(account_id=gappy.id, as_of_date=today - timedelta(days=500), balance_cents=7_00))
    db_session.add(AccountBalanceSnapshot(account_id=gappy.id, as_of_date=today - timedelta(days=10), balance_cents=9_00))
    db_session.add(AccountBalanceSnapshot(account_id=only_old.id, as_of_date=today - timedelta(days=700), balance_cents=3_00))
    # Late: first snapshot inside the window (earlier months must stay empty).
    db_session.add(AccountBalanceSnapshot(account_id=late.id, as_of_date=today - timedelta(days=40), balance_cents=11_00))
    for acc, cents in ((savings, 100_00), (card, 55_00), (gappy, 9_00), (only_old, 3_00), (late, 11_00)):
        acc.current_balance_cents = cents
    db_session.commit()
    accounts = [savings, card, gappy, only_old, late]

    for months in (3, 6, 12):
        got = net_worth_series(db_session, ASSET_TYPES, LIABILITY_TYPES, months=months).points
        assert [(p.label, p.assets, p.liabilities, p.net_worth) for p in got] == _reference(db_session, accounts, months)


def test_old_snapshots_are_not_loaded(db_session):
    acc = _account(db_session, "Savings", AccountType.SAVINGS)
    today = clock.today()
    for m in range(0, 200):
        db_session.add(AccountBalanceSnapshot(
            account_id=acc.id, as_of_date=today - timedelta(days=30 * m), balance_cents=100))
    db_session.commit()
    with count_queries(db_session) as statements:
        net_worth_series(db_session, ASSET_TYPES, LIABILITY_TYPES, months=6)
    snapshot_selects = [s for s in statements if "account_balance_snapshots" in s]
    assert snapshot_selects and all("as_of_date >=" in s or "as_of_date <" in s for s in snapshot_selects)
