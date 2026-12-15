"""Performance reporting must price every date from one load, with unchanged numbers.

The legacy implementations (one holdings load and one price query per valued
date) are kept here verbatim as the oracle; the batched report must match them
field for field, and its query count must not grow with the number of
securities or cash flows.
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
    PERIODS,
    account_market_value_cents,
    account_performance,
    load_holdings,
    monthly_return_history,
    time_weighted_return,
    value_holdings,
    xirr,
)
from tests.b_query_counter import count_queries

END = date(2026, 6, 30)


# --------------------------------------------------------------------------- legacy oracle


def legacy_twr(db, account_id, start, end):
    flows = (
        db.query(InvestmentActivity)
        .filter(
            InvestmentActivity.account_id == account_id,
            InvestmentActivity.trade_date > start,
            InvestmentActivity.trade_date <= end,
            InvestmentActivity.type.in_(
                [InvestmentActivityType.CONTRIBUTION, InvestmentActivityType.WITHDRAWAL]
            ),
        )
        .order_by(InvestmentActivity.trade_date.asc())
        .all()
    )
    start_value = account_market_value_cents(db, account_id, start)
    if start_value <= 0 and not flows:
        return None
    cumulative = 1.0
    period_start_value = start_value
    for flow in flows:
        value_before = account_market_value_cents(db, account_id, flow.trade_date)
        if period_start_value > 0:
            cumulative *= value_before / period_start_value
        period_start_value = value_before + flow.amount_cents
    end_value = account_market_value_cents(db, account_id, end)
    if period_start_value > 0:
        cumulative *= end_value / period_start_value
    return cumulative - 1.0


def legacy_period_start(db, account_id, label, end):
    if label == "YTD":
        return date(end.year, 1, 1)
    if label == "ALL":
        first = (
            db.query(InvestmentActivity.trade_date)
            .filter(InvestmentActivity.account_id == account_id)
            .order_by(InvestmentActivity.trade_date.asc())
            .first()
        )
        return first[0] if first else end
    return end - timedelta(days=PERIODS[label])


def legacy_returns(db, account_id, end):
    holdings = load_holdings(db, [account_id])
    market_cents = sum(v["market_value_cents"] for v in value_holdings(db, holdings, end))
    activities = (
        db.query(InvestmentActivity)
        .filter(InvestmentActivity.account_id == account_id, InvestmentActivity.trade_date <= end)
        .order_by(InvestmentActivity.trade_date.asc())
        .all()
    )
    returns = {}
    for label in PERIODS:
        start = legacy_period_start(db, account_id, label, end)
        opening = account_market_value_cents(db, account_id, start)
        window_flows = []
        if opening:
            window_flows.append((start, -opening / 100.0))
        for a in activities:
            if start < a.trade_date <= end and a.type.is_external_flow:
                window_flows.append((a.trade_date, -a.amount_cents / 100.0))
        if market_cents:
            window_flows.append((end, market_cents / 100.0))
        mwr = xirr(window_flows)
        twr = legacy_twr(db, account_id, start, end)
        returns[label] = {
            "money_weighted": round(mwr * 100.0, 2) if mwr is not None else None,
            "time_weighted": round(twr * 100.0, 2) if twr is not None else None,
        }
    return returns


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
        (m, sum(v["market_value_cents"] for v in value_holdings(db, holdings, m)))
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
def test_performance_matches_legacy(db_session, end):
    account = _portfolio(db_session, securities=7, flows=12)
    report = account_performance(db_session, account.id, end)
    assert report["returns"] == legacy_returns(db_session, account.id, end)
    assert report["market_value_cents"] == account_market_value_cents(db_session, account.id, end)


def test_time_weighted_return_matches_legacy(db_session):
    account = _portfolio(db_session, securities=5, flows=8)
    for start, end in [
        (date(2024, 1, 1), END),
        (date(2025, 6, 1), date(2025, 12, 31)),
        (date(2026, 6, 1), END),
        (date(2023, 1, 1), date(2023, 6, 1)),  # before any quote
    ]:
        assert time_weighted_return(db_session, account.id, start, end) == legacy_twr(
            db_session, account.id, start, end
        )


def test_all_period_starts_at_a_first_activity_after_the_report_date(db_session):
    """With no activity up to the report date the ALL window starts at the first one after it."""
    account = _account(db_session)
    sec = _security(db_session, "LATE")
    _holding(db_session, account, sec, [(date(2025, 1, 1), "10", 100_000, "0")])
    _quotes(db_session, sec, date(2025, 1, 1), 30, 20, 10_000, 40)
    _flow(db_session, account, InvestmentActivityType.CONTRIBUTION, date(2026, 3, 1), 100_000)
    db_session.flush()
    end = date(2025, 12, 1)
    assert account_performance(db_session, account.id, end)["returns"] == legacy_returns(
        db_session, account.id, end
    )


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
    assert account_performance(db_session, account.id, END)["returns"] == legacy_returns(
        db_session, account.id, END
    )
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
