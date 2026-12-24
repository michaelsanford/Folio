"""Performance reporting must price every date from one load, with unchanged numbers.

The legacy implementation of the monthly history (one holdings load and one
price query per valued date) is kept here verbatim as the oracle, and no
report's query count may grow with the number of securities or cash flows. The
returns have known answers of their own in test_investment_returns.py.
"""
from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.models.account import Account, AccountType
from app.models.investment import (
    AssetClass,
    Holding,
    InvestmentActivity,
    InvestmentActivityType,
    Lot,
    PriceQuote,
    Security,
)
from app.services.investments import performance as perf
from app.services.investments.performance import (
    account_market_value_cents,
    account_performance,
    load_holdings,
    monthly_return_history,
)
from tests.b_query_counter import count_queries

END = date(2026, 6, 30)


# --------------------------------------------------------------------------- legacy oracle


def legacy_month_values(db, account_id, end):
    holdings = load_holdings(db, [account_id])
    ids = [h.security_id for h in holdings]
    first = min(
        (q.as_of_date for q in db.query(PriceQuote).filter(PriceQuote.security_id.in_(ids)) if q.as_of_date <= end),
        default=None,
    )
    if first is None:
        return []
    from dateutil.relativedelta import relativedelta

    start = max(first, end - relativedelta(months=120))
    return [
        # Today's quantities, on purpose, at each month's last price.
        (m, sum(
            perf.holding_valuation(
                db, h, quote=perf.latest_quote_rows(db, [h.security_id], m).get(h.security_id), batched=True
            )["market_value_cents"]
            for h in holdings
        ))
        for m in perf._month_ends(start, end)
    ]


# --------------------------------------------------------------------------- fixtures


def _account(db, name="TFSA"):
    account = Account(name=name, type=AccountType.INVESTMENT, institution="Broker", currency="CAD", current_balance=0.0)
    db.add(account)
    db.flush()
    return account


def _security(db, symbol, asset_class=AssetClass.ETF):
    sec = Security(symbol=symbol, name=symbol, currency="CAD", asset_class=asset_class)
    db.add(sec)
    db.flush()
    return sec


def _holding(db, account, sec, lots):
    h = Holding(account_id=account.id, security_id=sec.id)
    db.add(h)
    db.flush()
    for trade_date, qty, cost, closed in lots:
        db.add(Lot(
            holding_id=h.id, trade_date=trade_date, quantity=Decimal(qty),
            cost_basis_cents=cost, fee_cents=995, closed_quantity=Decimal(closed),
        ))
    return h


def _quotes(db, sec, start, count, step_days, base, drift):
    for i in range(count):
        db.add(PriceQuote(
            security_id=sec.id, as_of_date=start + timedelta(days=i * step_days),
            price_cents=base + i * drift + (i % 3) * 7,
        ))


def _flow(db, account, kind, when, amount_cents):
    db.add(InvestmentActivity(account_id=account.id, type=kind, trade_date=when, amount_cents=amount_cents))


def _portfolio(db, securities: int, flows: int, name="TFSA"):
    """A mixed account: priced and unpriced securities, cash, partially sold
    lots, a lot bought mid-period, quotes that begin mid-history, and flows."""
    account = _account(db, name)
    for n in range(securities):
        sec = _security(db, f"{name[:3]}{n:03d}")
        lots = [(date(2024, 1, 15), "100", 1_000_000 + n * 1000, "0")]
        if n % 3 == 1:
            lots.append((date(2026, 4, 10), "12.5", 160_000, "0"))  # bought mid-period
        if n % 4 == 2:
            lots.append((date(2024, 6, 1), "40", 400_000, "15.25"))  # partially sold
        _holding(db, account, sec, lots)
        if n % 5 != 4:  # every fifth security is never priced
            first_quote = date(2024, 1, 1) + timedelta(days=37 * n)
            _quotes(db, sec, first_quote, 40, 23, 9_000 + 150 * n, 31 - n)
    cash = _security(db, f"{name[:3]}CASH", AssetClass.CASH)
    _holding(db, account, cash, [(date(2024, 1, 1), "2500", 250_000, "0")])

    _flow(db, account, InvestmentActivityType.BUY, date(2024, 1, 15), -500_000)
    for i in range(flows):
        when = END - timedelta(days=13 + i * 29)
        kind = InvestmentActivityType.WITHDRAWAL if i % 4 == 3 else InvestmentActivityType.CONTRIBUTION
        _flow(db, account, kind, when, (-1 if kind == InvestmentActivityType.WITHDRAWAL else 1) * (50_000 + i * 1_337))
    # Two flows on one day, and one after the report date (ignored).
    _flow(db, account, InvestmentActivityType.CONTRIBUTION, date(2025, 3, 3), 20_000)
    _flow(db, account, InvestmentActivityType.DIVIDEND, date(2025, 3, 3), 1_234)
    _flow(db, account, InvestmentActivityType.CONTRIBUTION, END + timedelta(days=5), 99_999)
    db.flush()
    return account


# --------------------------------------------------------------------------- parity


@pytest.mark.parametrize("end", [END, date(2026, 1, 1), date(2024, 2, 1), date(2023, 6, 1)])
def test_performance_values_the_positions_of_the_day(db_session, end):
    account = _portfolio(db_session, securities=7, flows=12)
    report = account_performance(db_session, account.id, end)
    assert report["market_value_cents"] == account_market_value_cents(db_session, account.id, end)


def test_monthly_history_matches_legacy(db_session):
    account = _portfolio(db_session, securities=6, flows=3)
    history = monthly_return_history(db_session, account.id, END)
    assert [(p["month"], p["value_cents"]) for p in history["points"]] == legacy_month_values(
        db_session, account.id, END
    )
    assert len(history["points"]) > 12


def test_empty_account(db_session):
    account = _account(db_session)
    db_session.flush()
    returns = account_performance(db_session, account.id, END)["returns"]
    assert all(r == {"money_weighted": None, "time_weighted": None} for r in returns.values())
    assert monthly_return_history(db_session, account.id, END)["points"] == []


# --------------------------------------------------------------------------- query counts


def _report_queries(db, securities, flows, name):
    account = _portfolio(db, securities=securities, flows=flows, name=name)
    with count_queries(db) as statements:
        account_performance(db, account.id, END)
    return len(statements)


def test_performance_query_count_is_flat(db_session):
    small = _report_queries(db_session, securities=1, flows=1, name="AAA")
    large = _report_queries(db_session, securities=10, flows=12, name="BBB")
    assert large == small
    assert large <= 10


def test_monthly_history_query_count_is_flat(db_session):
    counts = []
    for securities, name in [(1, "CCC"), (10, "DDD")]:
        account = _portfolio(db_session, securities=securities, flows=2, name=name)
        with count_queries(db_session) as statements:
            monthly_return_history(db_session, account.id, END)
        counts.append(len(statements))
    assert counts[0] == counts[1]
