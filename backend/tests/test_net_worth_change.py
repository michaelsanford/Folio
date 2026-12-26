"""The dashboard's "vs last month" compares the same accounts at both ends."""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from app.core import clock
from app.models.account import Account, AccountType
from app.models.app_user import AppUser
from app.models.household import HouseholdMember
from app.models.transaction import Transaction, TransactionSplit
from app.services.fx import record_rate
from app.services.ledger.transactions import anchor_account_balance, recalculate_account_balance
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

TODAY = date(2026, 12, 20)


@pytest.fixture(autouse=True)
def _today(monkeypatch):
    now = datetime(2026, 12, 20, 12, tzinfo=ZoneInfo("America/Toronto"))
    monkeypatch.setattr(clock, "now_local", lambda: now)
    monkeypatch.setattr(clock, "today", lambda: TODAY)


def _account(db, name, kind=AccountType.CHECKING, balance_cents=0, **extra):
    """With a balance, one entered today: nothing is known of it before."""
    account = Account(name=name, type=kind, **{"currency": "CAD", **extra})
    db.add(account)
    db.flush()
    if balance_cents:
        anchor_account_balance(account, balance_cents, TODAY)
        recalculate_account_balance(db, account.id)
    db.commit()
    return account


def _txn(db, account, day, cents):
    txn = Transaction(
        account_id=account.id, transaction_date=datetime(day.year, day.month, day.day),
        raw_payee="X", normalized_payee="X", amount_cents=cents,
    )
    txn.splits.append(TransactionSplit(amount_cents=cents))
    db.add(txn)
    db.flush()
    recalculate_account_balance(db, account.id)
    db.commit()


def _chequing(db):
    """$1,000 at the end of November, $900 now."""
    chequing = _account(db, "Chequing")
    _txn(db, chequing, date(2026, 11, 5), 100_000)
    _txn(db, chequing, date(2026, 12, 5), -10_000)
    return chequing


def _change(client, query=""):
    return client.get(f"/api/analytics/dashboard{query}").json()["net_worth_change"]


def test_an_account_unknown_last_month_is_not_a_gain(client, db_session):
    _chequing(db_session)
    fund = _account(db_session, "Fund", AccountType.INVESTMENT, 5_000_000)
    body = client.get("/api/analytics/dashboard").json()
    assert body["net_worth_change"] == {"amount": -100.0, "left_out_account_ids": [fund.id]}
    assert body["current_net_worth"] == 50_900.0


def test_a_debt_unknown_last_month_is_not_a_loss(client, db_session):
    _chequing(db_session)
    loan = _account(db_session, "Loan", AccountType.PERSONAL_LOAN, 700_000)
    assert _change(client) == {"amount": -100.0, "left_out_account_ids": [loan.id]}


def test_an_account_started_from_zero_since_counts(client, db_session):
    _chequing(db_session)
    savings = _account(db_session, "Savings", AccountType.SAVINGS)
    _txn(db_session, savings, date(2026, 12, 10), 30_000)
    assert _change(client) == {"amount": 200.0, "left_out_account_ids": []}


def test_a_card_payment_and_foreign_money_are_counted(client, db_session):
    record_rate(db_session, "USD", 1.5)
    dollars = _account(db_session, "Dollars", currency="USD")
    _txn(db_session, dollars, date(2026, 11, 5), 10_000)
    _txn(db_session, dollars, date(2026, 12, 5), 2_000)
    card = _account(db_session, "Card", AccountType.CREDIT_CARD)
    _txn(db_session, card, date(2026, 11, 5), -5_000)
    _txn(db_session, card, date(2026, 12, 5), -1_000)
    assert _change(client) == {"amount": 30.0 - 10.0, "left_out_account_ids": []}


def test_the_account_filter_applies(client, db_session):
    chequing = _chequing(db_session)
    savings = _account(db_session, "Savings", AccountType.SAVINGS)
    _txn(db_session, savings, date(2026, 11, 1), 1_000)
    fund = _account(db_session, "Fund", AccountType.INVESTMENT, 5_000_000)
    query = f"?exclude_account_id={fund.id}&exclude_account_id={chequing.id}"
    assert _change(client, query) == {"amount": 0.0, "left_out_account_ids": []}


def test_nothing_known_last_month_gives_no_change(client, db_session):
    assert _change(client) is None
    _account(db_session, "Fund", AccountType.INVESTMENT, 5_000_000)
    assert _change(client) is None


def test_no_change_when_it_would_reveal_an_account_shared_as_a_total(as_person, db_session):
    as_person("alex-sub", "alex@example.com").get("/api/people/me")
    invited(db_session, "blair-sub", "blair@example.com")
    alex, blair = HouseholdMember(name="Alex"), HouseholdMember(name="Blair")
    db_session.add_all([alex, blair])
    db_session.flush()
    db_session.get(AppUser, "cognito:alex-sub").member_id = alex.id
    db_session.get(AppUser, "cognito:blair-sub").member_id = blair.id
    _chequing(db_session)
    fund = _account(db_session, "Fund", AccountType.INVESTMENT, 5_000_000, visibility="TOTALS")
    fund.owners = [alex]
    db_session.commit()

    assert _change(as_person("alex-sub", "alex@example.com")) == {"amount": -100.0, "left_out_account_ids": [fund.id]}
    assert _change(as_person("blair-sub", "blair@example.com")) is None

    fund.visibility = "PRIVATE"  # not in Blair's figures at all, so nothing to give away
    db_session.commit()
    assert _change(as_person("blair-sub", "blair@example.com")) == {"amount": -100.0, "left_out_account_ids": []}
