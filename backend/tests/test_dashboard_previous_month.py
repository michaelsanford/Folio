"""The dashboard's month before: the same days of it while this month is running."""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from app.core import clock
from app.models.account import Account, AccountType
from app.models.category import Category, CategoryType
from app.models.transaction import Transaction, TransactionSplit
from app.services.fx import record_rate


@pytest.fixture
def on(monkeypatch):
    """Set the household's today."""

    def freeze(year, month, day):
        frozen = datetime(year, month, day, 12, tzinfo=ZoneInfo("America/Toronto"))
        monkeypatch.setattr(clock, "now_local", lambda: frozen)

    return freeze


def _account(db, name="Chequing", currency="CAD"):
    account = Account(name=name, type=AccountType.CHECKING, currency=currency, current_balance=0.0)
    db.add(account)
    db.commit()
    return account


def _txn(db, account, day, amount, category=None, hour=12):
    txn = Transaction(
        account_id=account.id,
        transaction_date=datetime(day.year, day.month, day.day, hour),
        raw_payee="Payee",
        amount=amount,
    )
    txn.splits.append(TransactionSplit(amount=amount, category_id=category and category.id))
    db.add(txn)
    db.commit()
    return txn


def _previous(client, query=""):
    return client.get(f"/api/analytics/dashboard{query}").json()["monthly_cash_flow"]["previous"]


def test_current_month_compares_with_the_same_days(client, db_session, on):
    on(2026, 11, 10)
    account = _account(db_session)
    _txn(db_session, account, date(2026, 10, 1), 1000.0, hour=0)
    _txn(db_session, account, date(2026, 10, 10), -200.0, hour=23)
    _txn(db_session, account, date(2026, 10, 11), -500.0, hour=0)
    _txn(db_session, account, date(2026, 9, 30), -900.0)

    assert _previous(client) == {
        "start": "2026-10-01",
        "end": "2026-10-10",
        "has_records": True,
        "total_income": 1000.0,
        "total_expenses": 200.0,
        "net_savings": 800.0,
    }


@pytest.mark.parametrize(
    "today, query, start, end",
    [
        # A shorter month before is clamped to its length.
        ((2026, 3, 30), "", "2026-02-01", "2026-02-28"),
        # On the last day, all of the month before, even a longer one.
        ((2026, 4, 30), "", "2026-03-01", "2026-03-31"),
        ((2026, 2, 28), "", "2026-01-01", "2026-01-31"),
        # A month already over.
        ((2026, 11, 10), "?year=2026&month=5", "2026-04-01", "2026-04-30"),
        ((2026, 11, 10), "?year=2026&month=1", "2025-12-01", "2025-12-31"),
        # The same month number a year ago is over too.
        ((2026, 11, 10), "?year=2025&month=11", "2025-10-01", "2025-10-31"),
        ((2027, 1, 5), "", "2026-12-01", "2026-12-05"),
    ],
)
def test_the_period_compared_with(client, on, today, query, start, end):
    on(*today)
    previous = _previous(client, query)
    assert (previous["start"], previous["end"]) == (start, end)
    assert previous["has_records"] is False


def test_it_follows_the_current_figures_rules(client, db_session, on):
    on(2026, 11, 10)
    record_rate(db_session, "USD", 1.5)
    chequing, usd, hidden = _account(db_session), _account(db_session, "US", "USD"), _account(db_session, "Other")
    transfer = Category(name="Moving", slug="moving-test", type=CategoryType.TRANSFER)
    spending = Category(name="Stuff", slug="stuff-test", type=CategoryType.EXPENSE)
    db_session.add_all([transfer, spending])
    db_session.commit()
    day = date(2026, 10, 5)
    _txn(db_session, chequing, day, -5000.0, transfer)
    _txn(db_session, usd, day, -100.0)
    _txn(db_session, chequing, day, 25.0, spending)  # a refund
    _txn(db_session, hidden, day, -999.0)

    previous = _previous(client, f"?exclude_account_id={hidden.id}")
    assert (previous["total_income"], previous["total_expenses"]) == (0.0, 125.0)
    assert previous["net_savings"] == -125.0


def test_a_period_of_transfers_only_has_no_records(client, db_session, on):
    on(2026, 11, 10)
    transfer = Category(name="Moving", slug="moving-test", type=CategoryType.TRANSFER)
    db_session.add(transfer)
    db_session.commit()
    _txn(db_session, _account(db_session), date(2026, 10, 5), -500.0, transfer)
    assert _previous(client)["has_records"] is False


def test_entries_dated_ahead_widen_the_period_to_match(client, db_session, on):
    on(2026, 11, 10)
    account = _account(db_session)
    _txn(db_session, account, date(2026, 11, 20), -50.0)
    _txn(db_session, account, date(2026, 10, 15), -200.0)
    _txn(db_session, account, date(2026, 10, 25), -300.0)

    body = client.get("/api/analytics/dashboard").json()["monthly_cash_flow"]
    assert body["total_expenses"] == 50.0  # the month's total is what it was
    assert (body["previous"]["end"], body["previous"]["total_expenses"]) == ("2026-10-20", 200.0)

    _txn(db_session, account, date(2026, 11, 30), -10.0)
    assert _previous(client)["end"] == "2026-10-31"


def test_a_transfer_dated_ahead_does_not_widen_it(client, db_session, on):
    on(2026, 11, 10)
    transfer = Category(name="Moving", slug="moving-test", type=CategoryType.TRANSFER)
    db_session.add(transfer)
    db_session.commit()
    _txn(db_session, _account(db_session), date(2026, 11, 28), -500.0, transfer)
    assert _previous(client)["end"] == "2026-10-10"
