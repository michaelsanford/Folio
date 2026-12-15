"""The household's "today" follows FOLIO_TIMEZONE, not the server's UTC clock;
other-currency accounts are converted in household totals."""
from datetime import date, datetime
from zoneinfo import ZoneInfo

import pytest

from app.core import clock
from app.core.config import settings
from app.core.period_lock import _naive
from app.models.account import Account, AccountType
from app.models.fx_rate import FxRate
from app.models.snapshot import AccountBalanceSnapshot
from app.services.fx import household_amount_cents, record_rate
from app.services.snapshots.balance_history import record_snapshot

TORONTO = ZoneInfo("America/Toronto")


@pytest.fixture
def late_evening(monkeypatch):
    """23:30 on 31 July in Toronto: already 1 August in UTC."""
    frozen = datetime(2026, 7, 31, 23, 30, tzinfo=TORONTO)
    monkeypatch.setattr(clock, "now_local", lambda: frozen)
    return frozen


def test_dashboard_current_month_is_the_local_month(client, late_evening):
    cash_flow = client.get("/api/analytics/dashboard")
    assert cash_flow.status_code == 200
    # The last history point is the current month.
    assert cash_flow.json()["net_worth_history"] == [] or (
        cash_flow.json()["net_worth_history"][-1]["date"] == "Jul 2026"
    )


def test_current_budget_is_the_local_month(client, late_evening):
    body = client.get("/api/budgets/current").json()
    assert (body["year"], body["month"]) == (2026, 7)


def test_dashboard_history_ends_in_local_month(client, db_session, late_evening):
    account = Account(name="Chq", type=AccountType.CHECKING, current_balance=10.0)
    db_session.add(account)
    db_session.commit()
    record_snapshot(db_session, account.id, 1000)
    db_session.commit()
    history = client.get("/api/analytics/dashboard").json()["net_worth_history"]
    assert history[-1]["date"] == "Jul 2026"


def test_snapshot_recorded_today_is_dated_the_local_day(db_session, late_evening):
    account = Account(name="Chq", type=AccountType.CHECKING, current_balance=10.0)
    db_session.add(account)
    db_session.commit()
    record_snapshot(db_session, account.id, 1000)
    db_session.commit()
    row = db_session.query(AccountBalanceSnapshot).filter_by(account_id=account.id).one()
    assert row.as_of_date == date(2026, 7, 31)


def test_today_honours_the_configured_zone(monkeypatch):
    instant = datetime(2026, 7, 31, 23, 30, tzinfo=ZoneInfo("America/Vancouver"))
    real = datetime

    class FrozenDatetime(real):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)

    monkeypatch.setattr(clock, "datetime", FrozenDatetime)
    monkeypatch.setattr(settings, "TIMEZONE", "America/Vancouver")
    assert clock.household_zone().key == "America/Vancouver"
    assert clock.today() == date(2026, 7, 31)
    # 06:30 UTC on 1 August is 02:30 in Toronto, still the next day there.
    monkeypatch.setattr(settings, "TIMEZONE", "Asia/Tokyo")
    assert clock.today() == date(2026, 8, 1)
    assert clock.now_local_naive().tzinfo is None


def test_period_lock_converts_aware_datetimes_to_household_zone(monkeypatch):
    monkeypatch.setattr(settings, "TIMEZONE", "America/Toronto")
    # 03:30 UTC on 1 Jan 2027 is 22:30 on 31 Dec 2026 in Toronto (UTC-5).
    aware = datetime(2027, 1, 1, 3, 30, tzinfo=ZoneInfo("UTC"))
    assert _naive(aware) == datetime(2026, 12, 31, 22, 30)
    assert _naive(datetime(2026, 5, 1, 8, 0)) == datetime(2026, 5, 1, 8, 0)
    assert _naive(date(2026, 5, 1)) == datetime(2026, 5, 1)
    assert _naive(None) is None


def _usd_account(db_session, balance=1000.0):
    account = Account(name="US Chequing", type=AccountType.CHECKING, currency="USD", current_balance=balance)
    db_session.add(account)
    db_session.commit()
    return account


def test_household_amount_converts_only_foreign_currencies():
    rates = {"USD": 1.40}
    assert household_amount_cents(100_000, "USD", rates) == 140_000
    assert household_amount_cents(100_000, "CAD", rates) == 100_000
    assert household_amount_cents(100_000, "EUR", rates) == 100_000


def test_usd_account_with_a_stored_rate_converts(client, db_session):
    base = client.get("/api/analytics/dashboard").json()
    forecast_base = client.get("/api/budgets/forecast/cash-flow").json()["starting_balance"]
    _usd_account(db_session)
    record_rate(db_session, "USD", 1.40)
    db_session.commit()

    body = client.get("/api/analytics/dashboard").json()
    assert body["total_assets"] == pytest.approx(base["total_assets"] + 1400.0)
    assert body["current_net_worth"] == pytest.approx(base["current_net_worth"] + 1400.0)
    assert body["unconverted_currencies"] == []
    forecast = client.get("/api/budgets/forecast/cash-flow").json()
    assert forecast["starting_balance"] == pytest.approx(forecast_base + 1400.0)


def test_usd_account_without_a_rate_is_kept_and_reported(client, db_session):
    base = client.get("/api/analytics/dashboard").json()
    forecast_base = client.get("/api/budgets/forecast/cash-flow").json()["starting_balance"]
    _usd_account(db_session)
    assert db_session.query(FxRate).count() == 0

    body = client.get("/api/analytics/dashboard").json()
    assert body["total_assets"] == pytest.approx(base["total_assets"] + 1000.0)
    assert body["unconverted_currencies"] == ["USD"]
    forecast = client.get("/api/budgets/forecast/cash-flow").json()
    assert forecast["starting_balance"] == pytest.approx(forecast_base + 1000.0)
    assert forecast["unconverted_currencies"] == ["USD"]


def test_record_rate_keeps_the_latest(db_session):
    record_rate(db_session, "USD", 1.35)
    record_rate(db_session, "USD", 1.41)
    record_rate(db_session, "CAD", 1.0)  # the household currency has no rate
    db_session.commit()
    rows = db_session.query(FxRate).all()
    assert [(r.currency, float(r.rate)) for r in rows] == [("USD", 1.41)]
