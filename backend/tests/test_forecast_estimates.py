"""What the cash-flow forecast assumes: pay and spending from complete months, loans counted once."""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from app.core import clock
from app.models.account import Account, AccountType
from app.models.category import Category, CategoryType
from app.models.transaction import Transaction, TransactionSplit

FORECAST = "/api/budgets/forecast/cash-flow"


def _freeze(monkeypatch, when: datetime):
    monkeypatch.setattr(clock, "now_local", lambda: when.replace(tzinfo=ZoneInfo("America/Toronto")))


@pytest.fixture
def mid_june(monkeypatch):
    _freeze(monkeypatch, datetime(2026, 6, 16, 9, 0))


@pytest.fixture
def chequing(db_session):
    account = Account(name="Chequing", type=AccountType.CHECKING, current_balance=5000.0)
    db_session.add(account)
    db_session.commit()
    return account


def _add(db, account, when, amount, slug=None):
    category_id = db.query(Category.id).filter(Category.slug == slug).scalar() if slug else None
    txn = Transaction(account_id=account.id, transaction_date=when, raw_payee="ROW", amount=amount)
    txn.splits.append(TransactionSplit(amount=amount, category_id=category_id))
    db.add(txn)
    db.commit()


def _pay(body):
    return {e["amount"] for e in body["events"] if e["event_type"] == "INCOME"}


def _pay_days(body):
    return [e["date"] for e in body["events"] if e["event_type"] == "INCOME"]


def _spend(body):
    """The everyday spending of a day with nothing else on it."""
    return -next(p["daily_net"] for p in body["points"] if not p["notes"])


def _mortgage(db, **kwargs):
    fields = dict(
        name="Mortgage", type=AccountType.MORTGAGE, current_balance=200_000.0, loan_original_principal=250_000.0,
        interest_rate=5.0, monthly_payment=1500.0, loan_term_months=300,
        loan_origination_date=datetime(2024, 1, 1),
    )
    mortgage = Account(**{**fields, **kwargs})
    db.add(mortgage)
    db.commit()
    return mortgage


def test_estimates_average_the_last_three_complete_months(client, db_session, chequing, mid_june):
    for month, pay, spent in ((2, 90_000, 90_000), (3, 3000, 900), (4, 3300, 1200), (5, 3600, 1500), (6, 50, 30)):
        _add(db_session, chequing, datetime(2026, month, 10), pay, "salary")
        _add(db_session, chequing, datetime(2026, month, 11), -spent, "groceries")
    body = client.get(f"{FORECAST}?days=30&pay_cycle=MONTHLY").json()
    assert body["averaged_months"] == 3
    assert _pay(body) == {3300.0}
    assert _spend(body) == 40.0


def test_a_shorter_history_uses_the_months_there_are(client, db_session, chequing, mid_june):
    _add(db_session, chequing, datetime(2026, 5, 10), 3000, "salary")
    body = client.get(f"{FORECAST}?days=30&pay_cycle=MONTHLY").json()
    assert (body["averaged_months"], _pay(body)) == (1, {3000.0})


def test_with_no_complete_month_nothing_is_estimated(client, db_session, chequing, mid_june):
    _add(db_session, chequing, datetime(2026, 6, 3), 3000, "salary")
    body = client.get(f"{FORECAST}?days=30&pay_cycle=MONTHLY").json()
    assert (body["averaged_months"], _pay(body)) == (0, set())
    assert body["points"][-1]["projected_balance"] == 5000.0


def test_scheduled_loan_payments_are_not_also_everyday_spending(client, db_session, chequing, mid_june):
    from app.models.category import Category, CategoryType

    db_session.add(
        Category(name="Mortgage interest", slug="mortgage-interest", color="indigo", icon="percent", type=CategoryType.EXPENSE)
    )
    db_session.commit()
    for month in (3, 4, 5):
        _add(db_session, chequing, datetime(2026, month, 1), -900, "mortgage-principal")
        _add(db_session, chequing, datetime(2026, month, 1), -600, "mortgage-interest")
        _add(db_session, chequing, datetime(2026, month, 1), -300, "escrow")
        _add(db_session, chequing, datetime(2026, month, 9), -600, "groceries")

    # No loan in Folio: the payments are ordinary spending.
    assert _spend(client.get(f"{FORECAST}?days=30&pay_cycle=NONE").json()) == 80.0
    # Scheduled without property tax: that is still paid separately.
    mortgage = _mortgage(db_session)
    body = client.get(f"{FORECAST}?days=30&pay_cycle=NONE").json()
    assert [e["amount"] for e in body["events"]] == [1500.0]
    assert _spend(body) == 30.0
    # Property tax in the scheduled payment: counted there.
    mortgage.escrow_payment = 300.0
    db_session.commit()
    body = client.get(f"{FORECAST}?days=30&pay_cycle=NONE").json()
    assert [e["amount"] for e in body["events"]] == [1800.0]
    assert _spend(body) == 20.0


def test_payments_on_the_loans_own_ledger_are_not_income(client, db_session, chequing, mid_june):
    mortgage = _mortgage(db_session)
    _add(db_session, mortgage, datetime(2026, 5, 1), 1500)
    _add(db_session, chequing, datetime(2026, 5, 2), 2000, "salary")
    assert _pay(client.get(f"{FORECAST}?days=30&pay_cycle=MONTHLY").json()) == {2000.0}


def test_a_paid_off_loan_is_not_charged(client, db_session, chequing, mid_june):
    _mortgage(db_session, current_balance=0.0)
    assert client.get(f"{FORECAST}?days=60&pay_cycle=NONE").json()["events"] == []


def test_a_loan_that_cannot_be_computed_is_named(client, db_session, chequing, mid_june, monkeypatch, caplog):
    _mortgage(db_session, name="Cottage")

    def broken(_loan):
        raise ValueError("bad terms")

    monkeypatch.setattr("app.services.analytics.forecast_engine.generate_amortization_schedule", broken)
    body = client.get(FORECAST).json()
    assert body["loans_not_included"] == ["Cottage"]
    assert "left out of the cash flow forecast" in caplog.text


def test_monthly_pay_on_the_31st_stays_at_month_end(client, chequing, monkeypatch):
    _freeze(monkeypatch, datetime(2026, 1, 20))
    body = client.get(f"{FORECAST}?days=140&pay_cycle=MONTHLY&pay_amount=1000&next_pay_date=2026-01-31").json()
    assert _pay_days(body) == ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]


@pytest.mark.parametrize(
    ("today", "expected"),
    [
        (date(2026, 6, 2), ["2026-06-15", "2026-06-30", "2026-07-15"]),
        (date(2026, 6, 15), ["2026-06-30", "2026-07-15", "2026-07-31"]),
        (date(2026, 6, 30), ["2026-07-15", "2026-07-31", "2026-08-15"]),
    ],
)
def test_semi_monthly_pay_starts_on_the_next_15th_or_month_end(client, chequing, monkeypatch, today, expected):
    _freeze(monkeypatch, datetime(today.year, today.month, today.day))
    body = client.get(f"{FORECAST}?days=48&pay_cycle=SEMI_MONTHLY&pay_amount=1000").json()
    assert _pay_days(body)[:3] == expected


def test_foreign_loan_payments_are_converted(client, db_session, chequing, mid_june):
    from app.services.fx import record_rate

    _mortgage(db_session, currency="USD")
    body = client.get(f"{FORECAST}?days=30&pay_cycle=NONE").json()
    assert body["events"] == [] and body["unconverted_currencies"] == ["USD"]
    record_rate(db_session, "USD", 1.4)
    db_session.commit()
    body = client.get(f"{FORECAST}?days=30&pay_cycle=NONE").json()
    assert [e["amount"] for e in body["events"]] == [2100.0]


def test_other_spending_is_still_estimated_beside_a_scheduled_loan(client, db_session, chequing, mid_june):
    db_session.add(Category(name="Hobby", slug="hobby-x", type=CategoryType.EXPENSE))
    db_session.commit()
    _mortgage(db_session)
    _add(db_session, chequing, datetime(2026, 5, 4), -300)
    _add(db_session, chequing, datetime(2026, 5, 4), -300, "hobby-x")
    assert _spend(client.get(f"{FORECAST}?days=30&pay_cycle=NONE").json()) == 20.0
