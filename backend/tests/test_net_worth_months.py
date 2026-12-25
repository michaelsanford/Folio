"""Past months are worked out from the records, not from the day they were typed in."""
from datetime import date, datetime, timedelta
from types import SimpleNamespace

import pytest
from dateutil.relativedelta import relativedelta

from app.core import clock
from app.models.account import Account, AccountType, LoanCompounding, PaymentFrequency
from app.models.account_valuation import AccountValuation
from app.models.snapshot import AccountBalanceSnapshot
from app.models.transaction import Transaction, TransactionSplit
from app.services.analytics.engine import ASSET_TYPES, LIABILITY_TYPES
from app.services.ledger.transactions import anchor_account_balance, recalculate_account_balance
from app.services.snapshots.net_worth import net_worth_series

TODAY = date(2026, 12, 24)


@pytest.fixture(autouse=True)
def _today(monkeypatch):
    monkeypatch.setattr(clock, "now_local", lambda: datetime(2026, 12, 24, 12))
    monkeypatch.setattr(clock, "today", lambda: TODAY)


def _account(db, name, kind, balance_cents=0, as_of=TODAY, **extra):
    account = Account(name=name, type=kind, currency="CAD", **extra)
    db.add(account)
    db.flush()
    if balance_cents:
        anchor_account_balance(account, balance_cents, as_of)
    return account


def _txn(db, account, day, cents):
    txn = Transaction(
        account_id=account.id, transaction_date=datetime(day.year, day.month, day.day),
        raw_payee="X", normalized_payee="X", amount_cents=cents,
    )
    txn.splits.append(TransactionSplit(amount_cents=cents))
    db.add(txn)
    db.flush()


def _series(db, months=12):
    db.commit()
    for account in db.query(Account).all():
        recalculate_account_balance(db, account.id)
    result = net_worth_series(db, ASSET_TYPES, LIABILITY_TYPES, months=months)
    return SimpleNamespace(
        by_month={p.label: p.net_worth for p in result.points}, missing=result.missing, estimated=result.estimated
    )


def test_statements_imported_today_fill_the_past(db_session):
    chequing = _account(db_session, "Chequing", AccountType.CHECKING, 100_000)
    card = _account(db_session, "Card", AccountType.CREDIT_CARD, 30_000)
    _txn(db_session, chequing, date(2025, 3, 1), 5_000)
    _txn(db_session, chequing, date(2026, 11, 30), 20_000)  # on the month end: in November
    _txn(db_session, chequing, date(2026, 12, 1), -40_000)
    _txn(db_session, card, date(2025, 3, 1), -100)
    _txn(db_session, card, date(2026, 12, 5), -10_000)

    got = _series(db_session)
    assert got.by_month["Dec 2026"] == 700.0
    assert got.by_month["Nov 2026"] == 1400.0 - 200.0
    assert got.by_month["Oct 2026"] == 1200.0 - 200.0
    assert not got.missing


def test_correcting_an_old_transaction_corrects_the_chart(db_session):
    savings = _account(db_session, "Savings", AccountType.SAVINGS)
    _txn(db_session, savings, date(2026, 9, 10), 10_000)
    db_session.add(AccountBalanceSnapshot(account_id=savings.id, as_of_date=date(2026, 9, 30), balance_cents=999))
    assert _series(db_session).by_month["Oct 2026"] == 100.0


def test_months_before_any_record_have_no_figures(db_session):
    savings = _account(db_session, "Savings", AccountType.SAVINGS)
    _txn(db_session, savings, date(2026, 11, 10), 10_000)
    got = _series(db_session, months=4)
    assert got.by_month == {"Sep 2026": None, "Oct 2026": None, "Nov 2026": 100.0, "Dec 2026": 100.0}
    assert not got.missing  # it started from zero, so nothing is left out


def test_an_account_with_no_past_is_left_out_and_named(db_session):
    chequing = _account(db_session, "Chequing", AccountType.CHECKING)
    _txn(db_session, chequing, date(2025, 1, 1), 10_000)
    home = _account(db_session, "Home", AccountType.REAL_ESTATE, 50_000_000)
    got = _series(db_session, months=3)
    assert got.by_month == {"Oct 2026": 100.0, "Nov 2026": 100.0, "Dec 2026": 500_100.0}
    assert got.missing == {home.id}


def test_balances_typed_in_by_hand_keep_their_recorded_history(db_session):
    fund = _account(db_session, "Elsewhere", AccountType.SAVINGS, 90_000)
    db_session.add(AccountBalanceSnapshot(account_id=fund.id, as_of_date=date(2026, 10, 15), balance_cents=50_000))
    assert _series(db_session, months=3).by_month["Nov 2026"] == 500.0


def _mortgage(client):
    loan = client.post("/api/accounts", json={
        "name": "Mortgage", "type": "MORTGAGE", "current_balance": 240000, "balance_as_of_date": "2026-11-10",
    }).json()
    terms = (
        {"start_date": "2023-05-10", "balance_as_of_date": "2023-05-10", "balance_as_of": 300000,
         "next_payment_date": "2023-06-10", "interest_rate": 5, "payment": 1750,
         "payment_frequency": "MONTHLY", "term_months": 36},
        {"start_date": "2026-05-10", "balance_as_of_date": "2026-11-10", "balance_as_of": 240000,
         "next_payment_date": "2026-12-10", "interest_rate": 4, "payment": 1500,
         "payment_frequency": "MONTHLY", "term_months": 60},
    )
    for term in terms:
        assert client.post(f"/api/accounts/{loan['id']}/terms", json=term).status_code == 201


def _monthly(rate):
    return (1 + rate / 200) ** (1 / 6)  # compounded twice a year


def test_a_mortgage_follows_its_schedule_across_a_renewal(client, db_session):
    _mortgage(client)
    got = _series(db_session, months=45).by_month
    growth = _monthly(5)

    def owed(payments):
        return 300000 * growth**payments - 1750 * (growth**payments - 1) / (growth - 1)

    assert got["Apr 2023"] is None
    assert got["May 2023"] == -300000
    assert got["Jun 2023"] == pytest.approx(-owed(1), abs=0.02)
    assert got["Apr 2026"] == pytest.approx(-owed(35), abs=0.3)
    # After the renewal: one payment before the balance that was entered.
    assert got["Oct 2026"] == pytest.approx(-(240000 + 1500) / _monthly(4), abs=0.02)
    assert got["Nov 2026"] == got["Dec 2026"] == -240000


def test_a_home_follows_a_line_between_entered_values(client, db_session):
    home = client.post("/api/accounts", json={
        "name": "Home", "type": "REAL_ESTATE", "current_balance": 500000, "balance_as_of_date": "2026-12-24",
    }).json()
    url = f"/api/accounts/{home['id']}/valuations"
    put = client.put(url, json={"as_of_date": "2022-03-01", "value": 440000, "note": "Price paid"})
    assert put.status_code == 200 and put.json()["is_current"] is False

    got = _series(db_session)
    days = (date(2026, 6, 30) - date(2022, 3, 1)).days / (TODAY - date(2022, 3, 1)).days
    assert got.by_month["Jun 2026"] == pytest.approx(440000 + 60000 * days, abs=0.01)
    assert got.by_month["Dec 2026"] == 500000
    assert got.estimated == {home["id"]} and not got.missing

    dashboard = client.get("/api/analytics/dashboard").json()
    assert dashboard["net_worth_estimated_account_ids"] == [home["id"]]

    listed = client.get(url).json()
    assert [(v["as_of_date"], v["value"], v["is_current"]) for v in listed] == [
        ("2022-03-01", 440000, False), ("2026-12-24", 500000, True),
    ]
    assert listed[1]["id"] is None and listed[0]["note"] == "Price paid"


def test_a_newer_value_keeps_the_one_it_replaces(client, db_session):
    home = client.post("/api/accounts", json={
        "name": "Home", "type": "REAL_ESTATE", "current_balance": 600000, "balance_as_of_date": "2025-01-01",
    }).json()
    url = f"/api/accounts/{home['id']}"
    client.put(url, json={"current_balance": 650000, "balance_as_of_date": "2026-01-01"})
    current = client.put(f"{url}/valuations", json={"as_of_date": "2026-12-01", "value": 700000}).json()
    assert current["is_current"] is True
    assert client.get(url).json()["current_balance"] == 700000
    values = client.get(f"{url}/valuations").json()
    assert [v["value"] for v in values] == [600000, 650000, 700000]

    deleted = client.delete(f"{url}/valuations/{current['id']}")
    assert deleted.status_code == 409
    deleted = client.delete(f"{url}/valuations/{values[0]['id']}")
    assert deleted.status_code == 204
    deleted = client.delete(f"{url}/valuations/{values[0]['id']}")
    assert deleted.status_code == 404
    # The same day again corrects it.
    client.put(url, json={"current_balance": 710000, "balance_as_of_date": "2026-12-01"})
    assert [v["value"] for v in client.get(f"{url}/valuations").json()] == [650000, 710000]


def test_what_valuations_refuse(client):
    card = client.post("/api/accounts", json={"name": "Card", "type": "CREDIT_CARD"}).json()
    home = client.post("/api/accounts", json={"name": "Home", "type": "REAL_ESTATE"}).json()
    body = {"as_of_date": "2026-01-01", "value": 1}
    assert client.put(f"/api/accounts/{card['id']}/valuations", json=body).status_code == 400
    assert client.put("/api/accounts/nope/valuations", json=body).status_code == 404
    url = f"/api/accounts/{home['id']}/valuations"
    tomorrow = (TODAY + timedelta(days=1)).isoformat()
    assert client.put(url, json={"as_of_date": tomorrow, "value": 1}).status_code == 422
    assert client.put(url, json={"as_of_date": "2026-01-01", "value": -1}).status_code == 422


def test_deleting_the_account_removes_its_values(client, db_session):
    home = client.post("/api/accounts", json={"name": "Home", "type": "REAL_ESTATE", "current_balance": 5}).json()
    client.put(f"/api/accounts/{home['id']}/valuations", json={"as_of_date": "2024-01-01", "value": 1})
    deleted = client.delete(f"/api/accounts/{home['id']}")
    assert deleted.status_code == 204
    assert db_session.query(AccountValuation).count() == 0


def test_an_investment_uses_what_it_held_at_the_prices_then(client, db_session):
    from app.models.investment import Holding, Lot, PriceQuote, Security

    rrsp = _account(db_session, "RRSP", AccountType.RRSP)
    fund = Security(symbol="MADEUP.TO", name="Made up", currency="CAD")
    db_session.add(fund)
    db_session.flush()
    holding = Holding(account_id=rrsp.id, security_id=fund.id)
    holding.lots.append(Lot(trade_date=date(2026, 9, 15), quantity=10, cost_basis_cents=10_000, is_snapshot=False))
    db_session.add(holding)
    for day, cents in ((date(2026, 9, 15), 1_000), (date(2026, 10, 30), 1_200), (date(2026, 12, 23), 1_500)):
        db_session.add(PriceQuote(security_id=fund.id, as_of_date=day, price_cents=cents, currency="CAD"))
    rrsp.current_balance_cents = 15_000
    db_session.commit()

    got = net_worth_series(db_session, ASSET_TYPES, LIABILITY_TYPES, months=4)
    assert [p.net_worth for p in got.points] == [100.0, 120.0, 120.0, 150.0]


def test_the_number_of_queries_does_not_grow_with_months(db_session):
    from tests.b_query_counter import count_queries

    account = _account(db_session, "Chequing", AccountType.CHECKING, 10_000)
    for back in range(30):
        _txn(db_session, account, TODAY - relativedelta(months=back), 100)
    db_session.commit()
    counts = []
    for months in (3, 24):
        with count_queries(db_session) as statements:
            net_worth_series(db_session, ASSET_TYPES, LIABILITY_TYPES, months=months)
        counts.append(len(statements))
    assert counts[0] == counts[1] <= 8


def test_an_investment_opened_later_does_not_make_earlier_months_zero(db_session):
    from app.models.investment import Holding, Lot, Security

    unknown = _account(db_session, "Chequing", AccountType.CHECKING, 10_000)
    tfsa = _account(db_session, "TFSA", AccountType.TFSA)
    fund = Security(symbol="MADEUP2.TO", name="Made up", currency="CAD")
    db_session.add(fund)
    db_session.flush()
    holding = Holding(account_id=tfsa.id, security_id=fund.id)
    holding.lots.append(Lot(trade_date=date(2026, 11, 5), quantity=1, cost_basis_cents=5_000, is_snapshot=False))
    db_session.add(holding)
    tfsa.current_balance_cents = 5_000
    unknown.current_balance_cents = 10_000
    db_session.commit()

    got = net_worth_series(db_session, ASSET_TYPES, LIABILITY_TYPES, months=4)
    assert [p.net_worth for p in got.points] == [None, None, 50.0, 150.0]
    assert got.missing == {unknown.id}


def _term(start, **extra):
    from app.models.loan_term import LoanTerm

    return LoanTerm(**{
        "start_date": start, "balance_as_of_date": start, "balance_as_of_cents": 1_000_000, "interest_rate": 5.0,
        "payment_cents": 50_000, "term_months": 60, "payment_frequency": PaymentFrequency.MONTHLY, **extra})


def test_a_loan_not_taken_out_yet_is_not_missing(db_session):
    chequing = _account(db_session, "Chequing", AccountType.CHECKING)
    _txn(db_session, chequing, date(2025, 1, 1), 100)
    car = _account(db_session, "Car loan", AccountType.VEHICLE_LOAN, 900_000,
                   loan_origination_date=datetime(2026, 8, 1))
    car.terms.append(_term(date(2026, 8, 1)))
    got = _series(db_session)
    assert got.by_month["Jul 2026"] == 1.0 and not got.missing


def test_terms_left_from_another_type_are_ignored(db_session):
    line = _account(db_session, "Line", AccountType.LINE_OF_CREDIT, 300_000)
    line.terms.append(_term(date(2025, 1, 1)))
    _txn(db_session, line, date(2025, 2, 1), -500_000)
    _txn(db_session, line, date(2026, 12, 1), 70_000)
    assert _series(db_session).by_month["Nov 2026"] == -3700.0


def test_overlapping_terms_use_the_later_one(db_session):
    loan = _account(db_session, "Loan", AccountType.MORTGAGE, 800_000)
    loan.terms.append(_term(date(2025, 1, 1), balance_as_of_date=date(2026, 12, 1), balance_as_of_cents=100))
    loan.terms.append(_term(date(2026, 6, 1), balance_as_of_cents=2_000_000, compounding=LoanCompounding.MONTHLY))
    owed = _series(db_session).by_month
    assert -20_000 < owed["Oct 2026"] < owed["Nov 2026"] < -17_000


def test_moving_the_current_value_back_replaces_it(client):
    home = client.post("/api/accounts", json={
        "name": "Home", "type": "REAL_ESTATE", "current_balance": 500000, "balance_as_of_date": "2026-10-01",
    }).json()
    url = f"/api/accounts/{home['id']}"
    moved = client.put(url, json={"current_balance": 440000, "balance_as_of_date": "2026-01-01"})
    assert moved.status_code == 200
    assert [v["value"] for v in client.get(f"{url}/valuations").json()] == [440000]

    client.put(f"{url}/valuations", json={"as_of_date": "2026-12-01", "value": 520000})
    refused = client.put(url, json={"current_balance": 1, "balance_as_of_date": "2025-01-01"})
    assert refused.status_code == 422 and "2026-01-01" in refused.json()["detail"]
    assert client.get(url).json()["current_balance"] == 520000


def test_losing_a_race_for_the_same_day_is_replayed(db_session, monkeypatch):
    from sqlalchemy.exc import OperationalError

    from app.core.db_retry import is_write_conflict
    from app.services.ledger import valuations

    home = _account(db_session, "Home", AccountType.REAL_ESTATE, 100)
    db_session.add(AccountValuation(account_id=home.id, as_of_date=date(2020, 1, 1), value_cents=1))
    db_session.commit()

    class _Unseen:  # the other session's row isn't in this one's snapshot
        def filter(self, *_):
            return self

        def first(self):
            return None

    monkeypatch.setattr(db_session, "query", lambda *_: _Unseen())
    with pytest.raises(OperationalError) as lost:
        valuations._put(db_session, home, date(2020, 1, 1), 2)
    assert is_write_conflict(lost.value)
