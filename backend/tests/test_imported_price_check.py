"""A ticker listed in two countries: the imported price says which one is held."""
from datetime import date, datetime, timezone
from decimal import Decimal

import pytest

import app.services.investments.quote_fetcher as qf
from app.models.fx_rate import FxRate
from app.models.investment import PriceQuote, Security

NOW = datetime(2026, 11, 24, 16, 0, tzinfo=timezone.utc)  # a Tuesday, 11:00 in Toronto


@pytest.fixture
def market(monkeypatch):
    """Set prices per listing; the rate is 1.40 unless changed."""
    prices: dict[str, tuple[float, str]] = {}
    asked: list[str] = []
    rate = {"USD": 1.40}

    def yahoo(symbol, timeout=0, client=None):
        asked.append(symbol)
        if symbol not in prices:
            return None, "not found"
        price, currency = prices[symbol]
        return qf.Quote(symbol=symbol, price=price, source="YAHOO", currency=currency, quoted_at=NOW), None

    monkeypatch.setattr(qf, "fetch_yahoo_quote", yahoo)
    monkeypatch.setattr(qf, "fetch_tmx_quote", lambda *a, **k: (None, "not found"))
    monkeypatch.setattr(qf, "fetch_boc_usdcad_rate", lambda *a, **k: rate["USD"])
    prices_api = type("Market", (), {"prices": prices, "asked": asked, "rate": rate})
    return prices_api


def _security(db, *, symbol="DUAL", source="IMPORT", price="140", on=date(2026, 11, 20), quote_symbol=None):
    sec = Security(symbol=symbol, currency="CAD", quote_symbol=quote_symbol)
    db.add(sec)
    db.flush()
    db.add(PriceQuote(security_id=sec.id, as_of_date=on, price=Decimal(price), currency="CAD", source=source))
    db.commit()
    return sec


def _refresh(db):
    return qf.update_quotes_for_securities(db, now=NOW)


def test_the_listing_that_fits_the_imported_price_is_used(db_session, market):
    sec = _security(db_session)
    market.prices.update({"DUAL.TO": (20, "CAD"), "DUAL": (101, "USD")})
    res = _refresh(db_session)
    assert (sec.quote_symbol, res["quotes"][0]["price"], res["quotes"][0]["currency"]) == ("DUAL", 101, "USD")


def test_a_wrong_listing_used_before_is_corrected(db_session, market):
    sec = _security(db_session, quote_symbol="DUAL.TO")
    market.prices.update({"DUAL.TO": (20, "CAD"), "DUAL": (101, "USD")})
    _refresh(db_session)
    assert sec.quote_symbol == "DUAL"


def test_the_imported_price_stays_when_no_listing_fits(db_session, market):
    sec = _security(db_session)
    market.prices.update({"DUAL.TO": (20, "CAD"), "DUAL": (900, "USD")})
    res = _refresh(db_session)
    assert res["failed_symbols"] == ["DUAL"] and sec.quote_symbol is None
    assert "20 CAD is too far from the imported price of 140 CAD" in res["failures"][0]["reason"]
    assert [q.price for q in sec.quotes] == [Decimal("140")]


def test_a_foreign_listing_is_not_guessed_without_a_rate(db_session, market):
    sec = _security(db_session)
    market.rate["USD"] = None
    market.prices["DUAL"] = (101, "USD")
    res = _refresh(db_session)
    assert "no exchange rate" in res["failures"][0]["reason"] and sec.quote_symbol is None


def test_a_stored_rate_is_enough(db_session, market):
    sec = _security(db_session)
    db_session.add(FxRate(currency="USD", rate=Decimal("1.4"), as_of_date=date(2026, 11, 20), source="Test"))
    db_session.commit()
    market.rate["USD"] = None
    market.prices["DUAL"] = (101, "USD")
    _refresh(db_session)
    assert sec.quote_symbol == "DUAL"


def test_a_close_first_listing_ends_the_search(db_session, market):
    sec = _security(db_session)
    market.prices.update({"DUAL.TO": (150, "CAD"), "DUAL": (100, "USD")})
    _refresh(db_session)
    assert sec.quote_symbol == "DUAL.TO" and market.asked == ["DUAL.TO"]


def test_the_nearest_plausible_listing_wins(db_session, market):
    sec = _security(db_session)
    market.prices.update({"DUAL.TO": (250, "CAD"), "DUAL": (130, "USD")})
    _refresh(db_session)
    assert sec.quote_symbol == "DUAL"


def test_no_answer_does_not_change_the_listing_in_use(db_session, market):
    sec = _security(db_session, quote_symbol="DUAL.TO")
    market.prices["DUAL"] = (100, "USD")
    res = _refresh(db_session)
    assert res["failed_symbols"] == ["DUAL"] and sec.quote_symbol == "DUAL.TO"


def test_a_listing_in_use_is_trusted_over_an_old_import(db_session, market):
    sec = _security(db_session, on=date(2026, 1, 5), quote_symbol="DUAL.TO")
    market.prices.update({"DUAL.TO": (400, "CAD"), "DUAL": (100, "USD")})
    res = _refresh(db_session)
    assert res["quotes"][0]["price"] == 400 and sec.quote_symbol == "DUAL.TO"


@pytest.mark.parametrize("symbol,source", [("DUAL", "MANUAL"), ("DUAL.TO", "IMPORT")])
def test_typed_prices_and_explicit_exchanges_are_not_checked(db_session, market, symbol, source):
    sec = _security(db_session, symbol=symbol, source=source)
    market.prices.update({"DUAL.TO": (20, "CAD"), "DUAL": (101, "USD")})
    _refresh(db_session)
    assert sec.quote_symbol == "DUAL.TO"
