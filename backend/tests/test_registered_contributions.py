"""TFSA/FHSA contributions and the emergency fund: what counts, and per whom."""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from app.core import clock
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.household import HouseholdMember
from app.models.investment import InvestmentActivity, InvestmentActivityType
from app.models.transaction import Transaction, TransactionSplit
from app.services.fx import record_rate
from app.services.goals.cra_rules import tfsa_limit_for


@pytest.fixture
def robin(db_session):
    return _member(db_session, "Robin")


def _member(db, name):
    member = HouseholdMember(name=name)
    db.add(member)
    db.commit()
    return member


def _account(db, kind, owner, name="Registered", **kwargs):
    account = Account(name=name, type=kind, owners=[owner] if owner else [], **kwargs)
    db.add(account)
    db.commit()
    return account


def _add(db, account, amount, when=datetime(2026, 3, 2), slug=None, payee="DEPOSIT"):
    category_id = db.query(Category.id).filter(Category.slug == slug).scalar() if slug else None
    txn = Transaction(account_id=account.id, transaction_date=when, raw_payee=payee, amount=amount)
    txn.splits.append(TransactionSplit(amount=amount, category_id=category_id))
    db.add(txn)
    db.commit()
    return txn


def _link(db, one, other):
    one.transfer_transaction_id, other.transfer_transaction_id = other.id, one.id
    db.commit()


def _activity(db, account, kind, amount, when=date(2026, 3, 3)):
    db.add(InvestmentActivity(account_id=account.id, type=kind, amount=amount, trade_date=when))
    db.commit()


def _limits(client, year=2026):
    return client.get(f"/api/goals/cra-limits?year={year}").json()


def test_income_and_sales_inside_the_account_are_not_contributions(client, db_session, robin):
    tfsa = _account(db_session, AccountType.TFSA, robin)
    _add(db_session, tfsa, 1000)
    _add(db_session, tfsa, 500, slug="internal-transfer")
    _add(db_session, tfsa, 40, slug="other-income")
    _add(db_session, tfsa, 25, payee="DIVIDEND XYZ")
    _add(db_session, tfsa, 700, payee="SOLD 10 XYZ")
    _add(db_session, tfsa, 60, payee="XYZ 10 UNITS")
    _activity(db_session, tfsa, InvestmentActivityType.SELL, 60)
    assert _limits(client)["tfsa_contributed"] == 1500.0


def test_a_deposit_recorded_in_both_ledgers_counts_once(client, db_session, robin):
    tfsa = _account(db_session, AccountType.TFSA, robin)
    _add(db_session, tfsa, 1000)
    _activity(db_session, tfsa, InvestmentActivityType.CONTRIBUTION, 1000)
    _activity(db_session, tfsa, InvestmentActivityType.CONTRIBUTION, 1000, date(2026, 8, 1))
    _activity(db_session, tfsa, InvestmentActivityType.DIVIDEND, 15)
    assert _limits(client)["tfsa_contributed"] == 2000.0


def test_only_transfers_between_the_same_persons_tfsas_are_left_out(client, db_session, robin):
    first = _account(db_session, AccountType.TFSA, robin, "First")
    second = _account(db_session, AccountType.TFSA, robin, "Second")
    bank = _account(db_session, AccountType.CHECKING, robin, "Bank")
    _link(db_session, _add(db_session, bank, -2000), _add(db_session, first, 2000))
    _link(db_session, _add(db_session, first, -800), _add(db_session, second, 800))
    assert _limits(client)["tfsa_contributed"] == 2000.0

    # Closing the first account does not give its room back.
    first.is_active = False
    db_session.commit()
    assert _limits(client)["tfsa_contributed"] == 2000.0


def test_household_room_is_the_sum_of_each_persons(client, db_session, robin):
    sam = _member(db_session, "Sam")
    _add(db_session, _account(db_session, AccountType.TFSA, robin), 6000)
    _add(db_session, _account(db_session, AccountType.TFSA, sam), 5000)
    body = _limits(client)
    assert (body["tfsa_contributed"], body["tfsa_remaining_room"], body["tfsa_total_limit"]) == (11000.0, 3000.0, 14000.0)
    assert body["tfsa_annual_limit"] == 7000.0
    assert not any(row["exceeds_annual_amount"] for row in body["limits"])


def test_more_than_the_annual_tfsa_amount_is_not_called_over_the_limit(client, db_session, robin):
    _add(db_session, _account(db_session, AccountType.TFSA, robin), 9000)
    row = _limits(client)["limits"][0]
    assert (row["exceeds_annual_amount"], row["is_over_limit"], row["remaining_annual_room"]) == (True, False, 0.0)


def test_fhsa_room_is_capped_by_the_lifetime_limit(client, db_session, robin):
    fhsa = _account(db_session, AccountType.FHSA, robin)
    for year in (2023, 2024, 2025):
        _add(db_session, fhsa, 12_500, datetime(year, 5, 1))
    row = _limits(client)["limits"][0]
    assert (row["total_lifetime_contributions"], row["remaining_annual_room"], row["is_over_limit"]) == (37500.0, 2500.0, False)

    _add(db_session, fhsa, 2_501)
    assert _limits(client)["limits"][0]["is_over_limit"] is True


@pytest.mark.parametrize(("amount", "exceeds", "over"), [(8000, False, False), (16000, True, False), (16001, True, True)])
def test_fhsa_is_over_only_beyond_the_most_that_carries_forward(client, db_session, robin, amount, exceeds, over):
    _add(db_session, _account(db_session, AccountType.FHSA, robin), amount)
    row = _limits(client)["limits"][0]
    assert (row["exceeds_annual_amount"], row["is_over_limit"]) == (exceeds, over)


def test_foreign_contributions_are_converted(client, db_session, robin):
    _add(db_session, _account(db_session, AccountType.TFSA, robin, currency="USD"), 1000)
    body = _limits(client)
    assert (body["tfsa_contributed"], body["unconverted_currencies"]) == (0.0, ["USD"])
    record_rate(db_session, "USD", 1.4)
    db_session.commit()
    assert _limits(client)["tfsa_contributed"] == 1400.0


def test_tfsa_limits_of_earlier_years():
    expected = {
        2008: 0, 2009: 5000, 2012: 5000, 2013: 5500, 2014: 5500, 2015: 10000, 2016: 5500,
        2018: 5500, 2019: 6000, 2022: 6000, 2023: 6500, 2024: 7000, 2026: 7000, 2027: 7500, 2040: 7500,
    }
    assert {year: tfsa_limit_for(year) for year in expected} == expected


# ------------------------------------------------------------------ emergency fund


@pytest.fixture
def mid_june(monkeypatch):
    monkeypatch.setattr(clock, "now_local", lambda: datetime(2026, 6, 16, tzinfo=ZoneInfo("America/Toronto")))


def _emergency(client):
    return client.get("/api/goals/emergency-fund-calc?months=3&lookback_months=3").json()


def test_emergency_fund_averages_complete_months_of_real_spending(client, db_session, robin, mid_june):
    bank = _account(db_session, AccountType.CHECKING, robin)
    for month in (2, 3, 4, 5, 6):
        _add(db_session, bank, -900, datetime(2026, month, 5), "groceries")
    _add(db_session, bank, 4000, datetime(2026, 4, 5))  # uncategorized income
    _add(db_session, bank, 250, datetime(2026, 4, 6), "shopping")  # refund of an older purchase
    body = _emergency(client)
    assert body["monthly_fixed_expense"] == 900.0
    assert body["suggested_target"] == 2700.0
    assert [c["category_name"] for c in body["categories"]] == ["Groceries"]


def test_emergency_fund_converts_foreign_spending(client, db_session, robin, mid_june):
    us = _account(db_session, AccountType.CHECKING, robin, currency="USD")
    _add(db_session, us, -300, datetime(2026, 5, 5), "groceries")
    body = _emergency(client)
    assert (body["monthly_fixed_expense"], body["unconverted_currencies"]) == (0.0, ["USD"])
    record_rate(db_session, "USD", 1.4)
    db_session.commit()
    assert _emergency(client)["monthly_fixed_expense"] == 140.0
