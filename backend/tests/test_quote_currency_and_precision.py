"""Prices keep their own currency and every decimal; balances follow each change."""
import sqlite3
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy.orm import Session

import app.services.investments.quote_fetcher as qf
from app.core.archive_store import compress_file, decompress_file
from app.core.clock import today as household_today
from app.core.database import Base
from app.core.period_lock import PeriodClosedError
from app.models.account import Account, AccountType
from app.models.fx_rate import FxRate
from app.models.investment import Lot, PriceQuote, Security
from app.models.period_closure import PeriodClosure
from app.models.snapshot import AccountBalanceSnapshot
from app.services.archive.export import export_database, import_database
from app.services.investments.performance import account_performance, load_holdings, value_holdings
from app.services.investments.symbols import listing_currency
from tests.test_holdings_import import ROWS, commit_payload, make_export, upload


@pytest.fixture
def accounts(db_session):
    made = {
        currency: Account(name=f"{currency} account", type=AccountType.INVESTMENT, currency=currency)
        for currency in ("CAD", "USD")
    }
    db_session.add_all(made.values())
    db_session.commit()
    return made


@pytest.fixture
def usd_rate(db_session):
    db_session.add(FxRate(currency="USD", rate=Decimal("1.25")))
    db_session.commit()


def _add(client, account, symbol="ZZUS", quantity="10", cost="2000", **extra):
    resp = client.post("/api/investments/holdings", json={
        "account_id": account.id, "symbol": symbol,
        "lots": [{"trade_date": "2026-01-02", "quantity": quantity, "cost_basis": cost}], **extra,
    })
    assert resp.status_code == 201, resp.text
    return resp.json()


def _balance(client, account):
    return client.get(f"/api/accounts/{account.id}").json()["current_balance"]


def _provider(monkeypatch, quotes, rate=None):
    def yahoo(symbol, *args, **kwargs):
        if symbol not in quotes:
            return None, "not found"
        price, previous, currency = quotes[symbol]
        return qf.Quote(
            symbol=symbol, price=price, previous_close=previous, source="YAHOO", currency=currency,
            quoted_at=datetime.now(UTC), timezone="America/Toronto",
        ), None

    monkeypatch.setattr(qf, "fetch_yahoo_quote", yahoo)
    monkeypatch.setattr(qf, "fetch_tmx_quote", lambda *a, **k: (None, "not found"))
    monkeypatch.setattr(qf, "fetch_boc_usdcad_rate", lambda *a, **k: rate)
    monkeypatch.setattr(qf, "should_fetch", lambda *a, **k: True)


# ------------------------------------------------------------------ conversion

def test_a_us_quote_is_converted_for_a_cad_account(client, db_session, accounts, monkeypatch):
    _add(client, accounts["CAD"])
    _provider(monkeypatch, {"ZZUS": (300.0, 290.0, "USD")}, rate=1.25)
    client.post("/api/investments/quotes/fetch-automated")

    holding = client.get(f"/api/investments/holdings?account_id={accounts['CAD'].id}").json()[0]
    assert (holding["price"], holding["price_currency"]) == (300.0, "USD")
    assert (holding["previous_close"], holding["day_change"], holding["day_change_pct"]) == (290.0, 10.0, 3.45)
    assert holding["market_value"] == 3750.0
    assert holding["unrealized_gain"] == 1750.0, "cost is in the account's currency"
    assert _balance(client, accounts["CAD"]) == 3750.0
    report = client.get(f"/api/investments/performance?account_id={accounts['CAD'].id}").json()
    assert report["market_value"] == 3750.0
    history = client.get(f"/api/investments/return-history?account_id={accounts['CAD'].id}").json()
    assert history["points"][-1]["value"] == 3750.0


def test_a_cad_listing_is_converted_for_a_usd_account(client, accounts, usd_rate, monkeypatch):
    _add(client, accounts["USD"], symbol="ZZCA.TO")
    _provider(monkeypatch, {"ZZCA.TO": (50.0, None, "CAD")})
    client.post("/api/investments/quotes/fetch-automated")
    assert _balance(client, accounts["USD"]) == 400.0


def test_without_a_rate_the_holding_is_flagged_at_cost(client, accounts, monkeypatch):
    _add(client, accounts["CAD"])
    _provider(monkeypatch, {"ZZUS": (300.0, 290.0, "USD")}, rate=None)
    client.post("/api/investments/quotes/fetch-automated")

    report = client.get(f"/api/investments/performance?account_id={accounts['CAD'].id}").json()
    holding = report["holdings"][0]
    assert holding["is_priced"] is False and holding["missing_rate"] == "USD"
    assert holding["market_value"] == 2000.0
    assert report["unpriced_holdings"] == ["ZZUS"]


def test_pence_are_hundredths_of_a_pound():
    quote, _ = qf.parse_yahoo_chart("ZZ.L", {"chart": {"result": [{"meta": {
        "symbol": "ZZ.L", "currency": "GBp", "regularMarketPrice": 250.0, "previousClose": 240.0,
    }}]}})
    assert (quote.currency, quote.price, quote.previous_close) == ("GBP", 2.5, 2.4)


@pytest.mark.parametrize(("listing", "currency"), [
    ("ZZ.TO", "CAD"), ("ZZ.V", "CAD"), ("ZZ", "USD"), ("ZZ-B", "USD"), ("BTC-USD", "USD"), ("BTC-CAD", "CAD"),
    ("ZZ.L", None), ("^GSPC", None), ("CAD=X", None),
])
def test_listing_currency(listing, currency):
    assert listing_currency(listing) == currency


def _stored(db_session, account, source, cents=30000, quote_symbol="ZZUS", **kw):
    """A price as the previous release stored it: whole cents, no currency."""
    security = db_session.query(Security).filter(Security.symbol == "ZZUS").one()
    security.quote_symbol = quote_symbol
    db_session.add(PriceQuote(
        security_id=security.id, as_of_date=date(2026, 3, 2), price_cents=cents, source=source, **kw
    ))
    db_session.commit()
    return value_holdings(db_session, load_holdings(db_session, [account.id]))[0]


@pytest.mark.parametrize(("source", "quote_symbol", "value"), [
    ("YAHOO", "ZZUS", 375000),  # a US listing: always was in USD
    ("YAHOO", "ZZUS.TO", 300000),
    ("TMX", "ZZUS.TO", 300000),
    ("YAHOO", None, 300000),  # nothing says which listing answered
    ("MANUAL", "ZZUS", 300000),  # typed in the account's currency, as before
    ("IMPORT", "ZZUS", 300000),
])
def test_prices_stored_without_a_currency(client, db_session, accounts, usd_rate, source, quote_symbol, value):
    _add(client, accounts["CAD"])
    assert _stored(db_session, accounts["CAD"], source, quote_symbol=quote_symbol)["market_value_cents"] == value


def test_a_price_the_previous_release_wrote_over_an_exact_one_wins(client, db_session, accounts, usd_rate):
    """After a rollback only the cents and the source are updated."""
    _add(client, accounts["CAD"])
    value = _stored(
        db_session, accounts["CAD"], "MANUAL", cents=31000, exact_price=Decimal("300.123"), currency="USD"
    )
    assert (value["price"], value["price_currency"], value["market_value_cents"]) == (Decimal("310.00"), "CAD", 310000)


# ----------------------------------------------------------------- typed prices

def test_a_typed_price_is_in_the_accounts_currency_unless_it_says(client, accounts, usd_rate):
    cad = _add(client, accounts["CAD"], price="300", price_source="MANUAL")
    assert (cad["price_currency"], cad["market_value"]) == ("CAD", 3000.0)
    usd = _add(client, accounts["USD"])
    assert usd["market_value"] == 2400.0, "the same C$300 in the USD account"
    assert _balance(client, accounts["USD"]) == 2400.0

    today = household_today().isoformat()
    body = {"symbol": "ZZUS", "as_of_date": today, "price": "300", "currency": "usd"}
    assert client.post("/api/investments/prices", json=body).json()["currency"] == "USD"
    assert (_balance(client, accounts["CAD"]), _balance(client, accounts["USD"])) == (3750.0, 3000.0)

    body.pop("currency")
    assert client.post("/api/investments/prices/bulk", json={"quotes": [body]}).json()[0]["currency"] is None
    assert (_balance(client, accounts["CAD"]), _balance(client, accounts["USD"])) == (3000.0, 3000.0)


def test_a_looked_up_us_price_is_stored_in_usd(client, accounts, usd_rate):
    body = _add(client, accounts["CAD"], price="300", price_source="YAHOO", price_currency="USD")
    assert (body["price"], body["price_currency"], body["market_value"]) == (300.0, "USD", 3750.0)


# -------------------------------------------------------------------- precision

@pytest.mark.parametrize(("price", "quantity", "value"), [
    ("0.045", "100000", 4500.0),
    ("0.00001234", "50000000", 617.0),
    ("14.0237", "1000", 14023.7),
])
def test_prices_keep_every_decimal(client, db_session, accounts, price, quantity, value):
    body = _add(client, accounts["CAD"], quantity=quantity, price=price, price_source="MANUAL")
    assert body["price"] == float(price)
    assert body["market_value"] == value
    db_session.expire_all()
    row = db_session.query(PriceQuote).one()
    assert row.price == Decimal(price)
    assert row.price_cents == int((Decimal(price) * 100).quantize(Decimal(1), rounding="ROUND_HALF_UP"))
    assert client.get("/api/investments/prices").json()[0]["price"] == float(price)


def test_a_fetched_sub_cent_price_and_its_change(client, accounts, monkeypatch):
    _add(client, accounts["CAD"], symbol="ZZP.V", quantity="100000", cost="4000")
    _provider(monkeypatch, {"ZZP.V": (0.045, 0.04, "CAD")})
    refreshed = client.post("/api/investments/quotes/fetch-automated").json()
    assert refreshed["quotes"][0]["price"] == 0.045
    holding = client.get("/api/investments/holdings").json()[0]
    assert (holding["price"], holding["previous_close"], holding["day_change_pct"]) == (0.045, 0.04, 12.5)
    assert holding["day_change"] == pytest.approx(0.005)
    assert _balance(client, accounts["CAD"]) == 4500.0


def test_an_export_from_the_previous_release_can_be_imported(client, db_session, scratch_db, accounts, tmp_path):
    _add(client, accounts["CAD"], price="0.045", price_source="MANUAL")
    path = tmp_path / "folio.db.zst"
    export_database(db_session, path)
    _, scratch = scratch_db
    Base.metadata.create_all(bind=scratch)
    with Session(scratch) as target:
        import_database(target, path)
        assert target.query(PriceQuote).one().price == Decimal("0.045")
    Base.metadata.drop_all(bind=scratch)
    Base.metadata.create_all(bind=scratch)

    plain = tmp_path / "old.db"
    decompress_file(path, plain)
    with sqlite3.connect(plain) as conn:
        for column in ("price", "previous_close", "currency"):
            conn.execute(f"ALTER TABLE price_quotes DROP COLUMN {column}")
        conn.execute("ALTER TABLE lots DROP COLUMN is_snapshot")
    conn.close()
    compress_file(plain, path)
    with Session(scratch) as target:
        import_database(target, path)
        assert target.query(PriceQuote).one().price == Decimal("0.05")
        assert target.query(Lot).one().is_snapshot is None


# --------------------------------------------------------- balances follow along

def test_adding_and_deleting_holdings_moves_the_balance(client, db_session, accounts):
    account = accounts["CAD"]
    first = _add(client, account, price="100", price_source="MANUAL")
    assert _balance(client, account) == 1000.0
    second = _add(client, account, symbol="ZZTWO", cost="500")
    assert _balance(client, account) == 1500.0, "an unpriced holding counts at cost"
    client.delete(f"/api/investments/holdings/{first['holding_id']}")
    assert _balance(client, account) == 500.0
    client.delete(f"/api/investments/holdings/{second['holding_id']}")
    assert _balance(client, account) == 0.0, "no holdings left: the transactions, of which there are none"
    db_session.expire_all()
    snapshots = db_session.query(AccountBalanceSnapshot).filter_by(account_id=account.id).all()
    assert [(s.as_of_date, s.balance_cents) for s in snapshots] == [(household_today(), 0)]


# ----------------------------------------------------------------------- as_of

def test_revaluing_a_past_day_leaves_today_alone(client, db_session, accounts):
    account = accounts["CAD"]
    _add(client, account, price="120", price_source="MANUAL")
    client.post("/api/investments/prices", json={"symbol": "ZZUS", "as_of_date": "2026-01-31", "price": "80"})
    assert client.post("/api/investments/revalue?as_of=2026-02-15").json()["accounts_revalued"] == 1
    assert _balance(client, account) == 1200.0
    db_session.expire_all()
    days = {s.as_of_date: s.balance_cents for s in db_session.query(AccountBalanceSnapshot)}
    assert days == {date(2026, 2, 15): 80000, household_today(): 120000}

    # Nothing was held yet: no snapshot rather than a zero one.
    assert client.post("/api/investments/revalue?as_of=2025-12-31").json()["accounts_revalued"] == 0


def test_a_past_day_before_a_holdings_import_is_not_written(client, db_session, accounts):
    _add(client, accounts["CAD"], price="100", price_source="MANUAL")
    db_session.query(Lot).one().is_snapshot = True
    _add(client, accounts["CAD"], symbol="ZZOLD")
    db_session.query(Lot).filter(Lot.is_snapshot.is_(True)).update({"trade_date": date(2026, 6, 1)})
    db_session.commit()
    assert qf.revalue_accounts(db_session, date(2026, 5, 1)) == (0, [])
    assert qf.revalue_accounts(db_session, date(2026, 6, 2))[0] == 1


def test_a_closed_year_keeps_its_snapshots(client, db_session, accounts):
    _add(client, accounts["CAD"])
    db_session.add(PeriodClosure(year=2026, closed_through=date(2026, 12, 31)))
    db_session.commit()
    with pytest.raises(PeriodClosedError):
        qf.revalue_accounts(db_session, date(2026, 3, 1))
    assert client.post("/api/investments/revalue?as_of=2026-03-01").status_code == 409


def test_live_quotes_are_never_stored_under_a_past_day(client, db_session, accounts, monkeypatch):
    _add(client, accounts["CAD"], price="100", price_source="YAHOO", price_currency="CAD")
    db_session.query(PriceQuote).delete()
    db_session.commit()
    _provider(monkeypatch, {"ZZUS": (300.0, None, "CAD")})
    past = household_today() - timedelta(days=60)
    client.post(f"/api/investments/quotes/fetch-automated?as_of={past}")
    db_session.expire_all()
    quote = db_session.query(PriceQuote).one()
    assert abs((quote.as_of_date - household_today()).days) <= 1
    assert db_session.query(AccountBalanceSnapshot).filter_by(as_of_date=past).one().balance_cents == 200000


# ------------------------------------------------------------- holdings imports

US_ROW = (
    'USD Holdings,"Common Shares",ZZUS,SAMPLE CORP COM,"10","30.00",USD,"0.30","1%","200.00","300.00",'
    '"100.00","50%","20.00",,,"","","","",,,,'
)


def test_an_import_converts_us_positions(client, db_session):
    preview = upload(client, make_export(rows=[ROWS[0], US_ROW])).json()
    h = preview["holdings"]
    # 400 in XEQT, US$300 at the file's 1.40, 114 in cash.
    assert h["import_total"] == 400 + 420 + 114
    assert next(p for p in h["positions"] if p["symbol"] == "ZZUS")["market_value"] == 300.0

    payload = commit_payload(preview, cash=h["cash"])
    body = client.post("/api/ingestion/holdings/commit", json=payload).json()
    assert body["new_account_balance"] == 934.0, "the file's rate is kept, as none was stored"
    db_session.expire_all()
    value = {v["symbol"]: v for v in value_holdings(db_session, load_holdings(db_session, [body["account_id"]]))}
    assert (value["ZZUS"]["cost_basis_cents"], value["ZZUS"]["market_value_cents"]) == (28000, 42000)
    assert all(lot.is_snapshot for lot in db_session.query(Lot))

    # Another day's rate does not make an untouched position look changed.
    later = upload(client, make_export(rows=[ROWS[0], US_ROW]).replace(",1.40", ",1.45")).json()["holdings"]
    assert {p["status"] for p in later["positions"]} == {"UNCHANGED"}
    # A cost an earlier release stored without converting is put right.
    db_session.query(Lot).filter(Lot.cost_basis_cents == 28000).update({"cost_basis_cents": 20000})
    db_session.commit()
    again = upload(client, make_export(rows=[ROWS[0], US_ROW])).json()["holdings"]
    assert {p["symbol"]: p["status"] for p in again["positions"]} == {"XEQT": "UNCHANGED", "ZZUS": "CHANGED"}


def test_an_import_without_a_rate_is_refused(client, db_session):
    preview = upload(client, make_export(rows=[US_ROW.replace(",USD,", ",GBP,")])).json()
    assert preview["holdings"]["missing_rates"] == ["GBP"]
    assert preview["holdings"]["import_total"] == 114.0
    resp = client.post("/api/ingestion/holdings/commit", json=commit_payload(preview))
    assert resp.status_code == 400 and "GBP" in resp.json()["detail"]
    assert db_session.query(Account).count() == 0


def test_past_values_use_the_current_rate(client, db_session, accounts, usd_rate):
    _add(client, accounts["CAD"])
    client.post("/api/investments/prices", json={
        "symbol": "ZZUS", "as_of_date": "2026-03-01", "price": "200", "currency": "USD",
    })
    report = account_performance(db_session, accounts["CAD"].id, date(2026, 3, 31))
    assert report["market_value_cents"] == 250000



def test_cash_without_a_rate_is_not_counted_at_par(client):
    preview = upload(client, make_export(rows=[ROWS[0]]).replace(",1.40", ",")).json()["holdings"]
    assert preview["missing_rates"] == ["USD"]
    assert preview["cash_total"] == 100.0
