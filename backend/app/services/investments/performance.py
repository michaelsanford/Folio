"""Investment valuation and return calculation.

Two different returns are reported because they answer two different questions:

* **Money-weighted (XIRR)** -- what did *this investor* earn, given when they put
  money in? Deposit timing changes it, which is the point.
* **Time-weighted (TWR)** -- how did the *investments* perform, independent of
  deposit timing? This is the number comparable to a benchmark.

Reporting only one of them is how personal-finance tools mislead people: a large
contribution just before a rally flatters MWR while TWR is unchanged.
"""
import math
from bisect import bisect_right
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from dateutil.relativedelta import relativedelta

from sqlalchemy import and_, func
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core import clock
from app.core.config import settings
from app.core.money import round_half_up_cents, to_cents
from app.models.investment import (
    AssetClass,
    Holding,
    InvestmentActivity,
    InvestmentActivityType,
    Lot,
    PriceQuote,
    QuoteSource,
    Security,
    exact_or_cents,
)
from app.services.fx import load_rates, rate_between
from app.services.investments.history import AccountHistory
from app.services.investments.lots import closed_as_of
from app.services.investments.symbols import is_canadian_listing, listing_currency

DAYS_PER_YEAR = 365.0


# --------------------------------------------------------------------------
# Valuation
# --------------------------------------------------------------------------

_ID_CHUNK = 500


def latest_quote_rows(
    db: Session,
    security_ids: list[str],
    as_of: date | None = None,
) -> dict[str, PriceQuote]:
    """Latest PriceQuote row at or before ``as_of`` per security, in one query.

    The whole row, so callers also see where the price came from and when.
    """
    ids = list(dict.fromkeys(i for i in security_ids if i))
    prices: dict[str, PriceQuote] = {}
    for i in range(0, len(ids), _ID_CHUNK):
        chunk = ids[i : i + _ID_CHUNK]
        latest = db.query(
            PriceQuote.security_id.label("security_id"),
            func.max(PriceQuote.as_of_date).label("as_of_date"),
        ).filter(PriceQuote.security_id.in_(chunk))
        if as_of is not None:
            latest = latest.filter(PriceQuote.as_of_date <= as_of)
        latest = latest.group_by(PriceQuote.security_id).subquery()
        rows = (
            db.query(PriceQuote)
            .join(
                latest,
                and_(
                    PriceQuote.security_id == latest.c.security_id,
                    PriceQuote.as_of_date == latest.c.as_of_date,
                ),
            )
            .all()
        )
        for row in rows:
            prices[row.security_id] = row
    return prices


def quote_currency(quote, security: Security | None) -> str | None:
    """The currency a stored price is in, or None: the account's own.

    ``quote`` is a PriceQuote or a row with its columns. Prices from before the
    currency was stored count in the account's currency, as they always did,
    except a fetched one whose listing settles it.
    """
    stale = quote.exact_price is not None and to_cents(quote.exact_price) != quote.price_cents
    if quote.currency and not (stale and quote.source == QuoteSource.MANUAL.value):
        return quote.currency
    if quote.source == QuoteSource.TMX.value:
        return "CAD"
    if quote.source == QuoteSource.YAHOO.value and security is not None:
        # A bare symbol means a listing only once the listing answered.
        if security.quote_symbol:
            return listing_currency(security.quote_symbol)
        return "CAD" if is_canadian_listing(security.symbol) else None
    return None


def _account_currency(holding: Holding) -> str:
    account = holding.account
    return ((account.currency if account is not None else None) or settings.DEFAULT_CURRENCY).upper()


def _value_cents(price: Decimal, quantity: Decimal, rate: Decimal) -> int:
    """Units at a price, converted, rounded once at the end."""
    return round_half_up_cents(price * quantity * rate * 100)


def is_cash(holding: Holding) -> bool:
    """Uninvested cash: worth its face value, in the account's currency, on any date."""
    return holding.security is not None and holding.security.asset_class == AssetClass.CASH


def load_holdings(db: Session, account_ids: list[str] | None = None) -> list[Holding]:
    """Holdings with their lots, security and account loaded up front (no lazy loads per row)."""
    query = db.query(Holding).options(
        selectinload(Holding.lots), selectinload(Holding.security), joinedload(Holding.account)
    )
    if account_ids is not None:
        query = query.filter(Holding.account_id.in_(account_ids))
    return query.all()


def _lots_on(holding: Holding, as_of: date | None) -> list[Lot]:
    """The lots held on a past day; every lot for today."""
    if as_of is None or as_of >= clock.today():
        return list(holding.lots)
    return [lot for lot in holding.lots if lot.trade_date <= as_of]


def holdings_on(holdings: list[Holding], as_of: date | None) -> list[Holding]:
    """Leave out positions first bought after ``as_of``."""
    return [h for h in holdings if not h.lots or _lots_on(h, as_of)]


def value_holdings(
    db: Session,
    holdings: list[Holding],
    as_of: date | None = None,
    closed: Mapping[str, Decimal] | None = None,
) -> list[dict]:
    """Value many holdings with a single batched price lookup."""
    rows = latest_quote_rows(db, [h.security_id for h in holdings], as_of)
    rates = load_rates(db)
    if closed is None:
        closed = _past_closed(db, holdings, as_of)
    return [
        holding_valuation(
            db, h, as_of, quote=rows.get(h.security_id), batched=True, rates=rates, closed=closed
        )
        for h in holdings
    ]


def held_valuations(db: Session, holdings: list[Holding], as_of: date | None = None) -> list[dict]:
    """``value_holdings`` for listing: without the positions sold out by then."""
    return [
        v
        for h, v in zip(holdings, value_holdings(db, holdings, as_of))
        if not is_sold_out(h, v["quantity"])
    ]


def _closed(lot: Lot, closed: Mapping[str, Decimal] | None) -> Decimal:
    if closed is not None and lot.id in closed:
        return closed[lot.id]
    return Decimal(lot.closed_quantity)


def _past_closed(
    db: Session,
    holdings: list[Holding],
    as_of: date | None,
    activities: list[InvestmentActivity] | None = None,
) -> Mapping[str, Decimal] | None:
    """For a past day, what the lots had lost by then: ``closed_quantity``
    also counts sales made since."""
    if as_of is None or as_of >= clock.today():
        return None
    return closed_as_of(db, holdings, as_of, activities)


def open_quantity(
    holding: Holding, as_of: date | None = None, closed: Mapping[str, Decimal] | None = None
) -> Decimal:
    """Units held (today, or on ``as_of``), i.e. purchased minus disposed, across lots.

    A past ``as_of`` needs ``closed`` (``closed_as_of``) where sales reduced the lots.
    """
    return sum(
        (Decimal(lot.quantity) - _closed(lot, closed) for lot in _lots_on(holding, as_of)),
        Decimal(0),
    )


def open_cost_basis_cents(
    holding: Holding, as_of: date | None = None, closed: Mapping[str, Decimal] | None = None
) -> int:
    """Cost of the units held, pro-rated within each partially sold lot, in
    the account's currency. Rounded once, so lot shares don't drift by cents."""
    total = Decimal(0)
    for lot in _lots_on(holding, as_of):
        qty = Decimal(lot.quantity)
        if qty == 0:
            continue
        remaining = (qty - _closed(lot, closed)) / qty
        total += Decimal(lot.cost_basis_cents + lot.fee_cents) * remaining
    return int(total.to_integral_value())


def is_sold_out(holding: Holding, quantity: Decimal) -> bool:
    """Nothing left of what was bought. The row stays for the history but is not listed."""
    return bool(holding.lots) and quantity == 0


def holding_valuation(
    db: Session,
    holding: Holding,
    as_of: date | None = None,
    quote: PriceQuote | None = None,
    batched: bool = False,
    rates: Mapping[str, Decimal] | None = None,
    closed: Mapping[str, Decimal] | None = None,
) -> dict:
    """Market value, cost basis, and unrealized gain for one position, in the
    account's currency.

    A price in another currency is converted at the latest stored rate, also
    for a past ``as_of``: older rates are not kept. With no rate the position
    is not priced and ``missing_rate`` names the currency.

    When valuing many holdings, pass ``quote`` (from :func:`latest_quote_rows`)
    with ``batched=True``, and ``rates``, to avoid queries per holding.
    """
    if closed is None and not batched:
        closed = _past_closed(db, [holding], as_of)
    quantity = open_quantity(holding, as_of, closed)
    cost_cents = open_cost_basis_cents(holding, as_of, closed)
    if not batched:
        quote = latest_quote_rows(db, [holding.security_id], as_of).get(holding.security_id)

    account_currency = _account_currency(holding)
    price = price_date = rate = missing_rate = None
    price_currency = account_currency
    if is_cash(holding):
        price, price_date, quote, rate = Decimal(1), as_of or clock.today(), None, Decimal(1)
    elif quote is not None:
        price, price_date = quote.price, quote.as_of_date
        price_currency = quote_currency(quote, holding.security) or account_currency
        rate = rate_between(price_currency, account_currency, rates if rates is not None else load_rates(db))
        if rate is None:
            missing_rate = price_currency

    # Without a price, or a rate for it: report cost rather than pretending the
    # value is zero, and flag it so the UI can say so.
    priced = rate is not None
    market_cents = _value_cents(price, quantity, rate) if priced else cost_cents

    return {
        "holding_id": holding.id,
        "security_id": holding.security_id,
        "symbol": holding.security.symbol if holding.security else "",
        "name": holding.security.name if holding.security else None,
        "asset_class": holding.security.asset_class.value if holding.security else "OTHER",
        "quantity": quantity,
        "cost_basis_cents": cost_cents,
        "market_value_cents": market_cents,
        "unrealized_gain_cents": market_cents - cost_cents,
        "unrealized_gain_pct": (
            round(float(market_cents - cost_cents) / cost_cents * 100.0, 2) if cost_cents else 0.0
        ),
        "price": price,
        "price_currency": price_currency,
        "price_as_of": price_date,
        "is_priced": priced,
        "missing_rate": missing_rate,
        "price_source": quote.source if quote is not None else None,
        "price_session": quote.session if quote is not None else None,
        "price_quoted_at": quote.quoted_at if quote is not None else None,
        "previous_close": quote.previous_close if quote is not None else None,
        "quote_symbol": holding.security.quote_symbol if holding.security else None,
    }


def account_market_value_cents(db: Session, account_id: str, as_of: date | None = None) -> int:
    holdings = load_holdings(db, [account_id])
    return sum(v["market_value_cents"] for v in value_holdings(db, holdings, as_of))


@dataclass(frozen=True)
class _DatedPrice:
    price: Decimal
    # Into the account's currency; None when no rate is stored.
    rate: Decimal | None
    source: str
    foreign: bool


class PositionValuer:
    """Values one account's holdings on many dates from one price load.

    Valuing per date used to reload the holdings and query prices every time,
    so a report's query count grew with securities x dates. Here the prices of
    every security in ``[earliest date, latest date]`` -- plus the latest quote
    on or before the earliest date -- are loaded once, and each date is valued
    by bisecting that security's sorted quote dates. Prices and rates are read
    exactly as in :func:`holding_valuation`.
    """

    def __init__(self, db: Session, holdings: list[Holding], dates: list[date]) -> None:
        self._holdings = holdings
        self._quote_dates: dict[str, list[date]] = {}
        self._quotes: dict[str, list[_DatedPrice]] = {}
        self._values: dict[date, int] = {}
        self._low = min(dates) if dates else None
        self._high = max(dates) if dates else None

        securities = {h.security_id: h for h in holdings if h.security_id and not is_cash(h)}
        ids = list(securities)
        if not ids or self._low is None:
            return
        rates = load_rates(db)

        def add(row) -> None:
            holding = securities[row.security_id]
            account_currency = _account_currency(holding)
            currency = quote_currency(row, holding.security) or account_currency
            self._quote_dates.setdefault(row.security_id, []).append(row.as_of_date)
            self._quotes.setdefault(row.security_id, []).append(
                _DatedPrice(
                    price=exact_or_cents(row.exact_price, row.price_cents),
                    rate=rate_between(currency, account_currency, rates),
                    source=row.source,
                    foreign=currency != account_currency,
                )
            )

        # The quote in force on the earliest date, then every later one in range.
        for row in latest_quote_rows(db, ids, self._low).values():
            add(row)
        for i in range(0, len(ids), _ID_CHUNK):
            for row in (
                db.query(
                    PriceQuote.security_id,
                    PriceQuote.as_of_date,
                    PriceQuote.price_cents,
                    PriceQuote.exact_price,
                    PriceQuote.currency,
                    PriceQuote.source,
                )
                .filter(
                    PriceQuote.security_id.in_(ids[i : i + _ID_CHUNK]),
                    PriceQuote.as_of_date > self._low,
                    PriceQuote.as_of_date <= self._high,
                )
                .order_by(PriceQuote.security_id, PriceQuote.as_of_date)
            ):
                add(row)

    def _quote(self, security_id: str, as_of: date) -> _DatedPrice | None:
        if self._low is None or not (self._low <= as_of <= self._high):
            raise ValueError(f"{as_of} is outside the valued range {self._low}..{self._high}")
        i = bisect_right(self._quote_dates.get(security_id, ()), as_of) - 1
        return self._quotes[security_id][i] if i >= 0 else None

    def quote_dated(self, security_id: str, day: date) -> _DatedPrice | None:
        """The price recorded for that very day, if there is one."""
        dates = self._quote_dates.get(security_id, ())
        i = bisect_right(dates, day) - 1
        return self._quotes[security_id][i] if i >= 0 and dates[i] == day else None

    def units_value_cents(self, security_id: str, quantity: Decimal, as_of: date) -> int | None:
        """What ``quantity`` units were worth on ``as_of``; None without a price or a rate."""
        quote = self._quote(security_id, as_of)
        if quote is None or quote.rate is None:
            return None
        return _value_cents(quote.price, quantity, quote.rate)

    def market_value_cents(self, as_of: date) -> int:
        """*Today's* positions at the prices of ``as_of`` (within the loaded
        dates); one without a price counts at cost."""
        cached = self._values.get(as_of)
        if cached is None:
            cached = 0
            for h in self._holdings:
                quantity = open_quantity(h)
                value = (
                    _value_cents(Decimal(1), quantity, Decimal(1))
                    if is_cash(h)
                    else self.units_value_cents(h.security_id, quantity, as_of)
                )
                cached += open_cost_basis_cents(h) if value is None else value
            self._values[as_of] = cached
        return cached


# --------------------------------------------------------------------------
# Money-weighted return (XIRR)
# --------------------------------------------------------------------------

def _xnpv(rate: float, flows: list[tuple[date, float]]) -> float:
    t0 = flows[0][0]
    total = 0.0
    for when, amount in flows:
        years = (when - t0).days / DAYS_PER_YEAR
        total += amount / ((1.0 + rate) ** years)
    return total


def xirr(flows: list[tuple[date, float]], *, tolerance: float = 1e-7, max_iterations: int = 200) -> float | None:
    """Annualized money-weighted return.

    Bisection rather than Newton-Raphson: it cannot diverge, and for cash-flow
    series with sign changes (a withdrawal mid-period) Newton frequently does.
    Requires at least one inflow and one outflow, otherwise no rate exists.
    """
    if len(flows) < 2:
        return None

    flows = sorted(flows, key=lambda f: f[0])
    amounts = [a for _, a in flows]
    if not (any(a > 0 for a in amounts) and any(a < 0 for a in amounts)):
        return None

    low, high = -0.9999, 10.0
    # Over many years the extreme rates tried here leave the range of a float.
    # No rate can be found then, which is not a reason to fail the page.
    try:
        f_low = _xnpv(low, flows)
        f_high = _xnpv(high, flows)

        # Expand the bracket if the root is not inside it.
        attempts = 0
        while f_low * f_high > 0 and attempts < 60:
            high *= 2.0
            f_high = _xnpv(high, flows)
            attempts += 1
    except (OverflowError, ZeroDivisionError):
        return None
    if f_low * f_high > 0:
        return None

    for _ in range(max_iterations):
        mid = (low + high) / 2.0
        f_mid = _xnpv(mid, flows)
        if abs(f_mid) < tolerance:
            return mid
        if f_low * f_mid < 0:
            high, f_high = mid, f_mid
        else:
            low, f_low = mid, f_mid

    return (low + high) / 2.0


# --------------------------------------------------------------------------
# Combined report
# --------------------------------------------------------------------------

PERIODS = {
    "1M": 30,
    "3M": 91,
    "YTD": None,   # resolved against 1 January
    "1Y": 365,
    "ALL": None,   # resolved against the first record
}


def _period_start(label: str, end: date, first_record: date | None) -> date:
    if label == "YTD":
        return date(end.year, 1, 1)
    if label == "ALL":
        # The day before, so the first contribution is a flow like any other.
        return first_record - timedelta(days=1) if first_record is not None else end
    return end - timedelta(days=PERIODS[label])


def _percent(rate: float | None) -> float | None:
    return round(rate * 100.0, 2) if rate is not None else None


def _paid_in_cents(
    holdings: list[Holding], activities: list[InvestmentActivity], end: date, cost_cents: int
) -> int:
    """What purchases put into an account with no recorded contributions.

    The cost of what is held, until activity has moved money inside the
    account: then what a sale gained, or a dividend kept as cash, is growth.
    """
    lots = [(h, lot) for h in holdings for lot in _lots_on(h, end)]
    sales = [a for a in activities if a.type == InvestmentActivityType.SELL and a.reduces_holding]
    if not sales and not any(lot.activity_id for _, lot in lots):
        return cost_cents
    # Everything bought with money from outside, less proceeds that left again.
    paid = sum(lot.cost_basis_cents + lot.fee_cents for _, lot in lots if lot.activity_id is None)
    kept = {lot.activity_id for h, lot in lots if is_cash(h)}
    return paid - sum(a.amount_cents - a.fee_cents for a in sales if a.id not in kept)


def account_performance(db: Session, account_id: str, as_of: date | None = None) -> dict:
    """Valuation plus money-weighted and time-weighted returns per period.

    A return is None when the account's records don't say what it held, or what
    that was worth, on a date the return depends on (see ``history``). A
    purchase no recorded money covers counts as a contribution in the returns;
    ``implied_contributions_cents`` says how much, over the longest period shown.

    ``net_invested_cents`` includes them when the whole history is known. With no
    contribution or withdrawal on record and an unknown history (a holdings
    import, say) it is what the holdings cost. ``net_invested_basis`` says which.
    """
    end = as_of or clock.today()

    holdings = holdings_on(load_holdings(db, [account_id]), end)
    # All of it: valuing a past day also needs to know which sales came later.
    every = (
        db.query(InvestmentActivity)
        .filter(InvestmentActivity.account_id == account_id)
        .order_by(InvestmentActivity.trade_date.asc())
        .all()
    )
    activities = [a for a in every if a.trade_date <= end]
    closed = _past_closed(db, holdings, end, every)
    valuations = value_holdings(db, holdings, end, closed)

    market_cents = sum(v["market_value_cents"] for v in valuations)
    cost_cents = sum(v["cost_basis_cents"] for v in valuations)

    contributions_cents = sum(
        a.amount_cents for a in activities if a.type == InvestmentActivityType.CONTRIBUTION
    )
    withdrawals_cents = sum(
        -a.amount_cents for a in activities if a.type == InvestmentActivityType.WITHDRAWAL
    )
    net_invested_cents = contributions_cents - withdrawals_cents
    net_invested_basis = "RECORDED"

    first_record = min(
        [a.trade_date for a in activities]
        + [lot.trade_date for h in holdings for lot in h.lots if not is_cash(h) and lot.trade_date <= end],
        default=None,
    )
    starts = {label: _period_start(label, end, first_record) for label in PERIODS}

    # Every date the history can ask for, priced in one load.
    valuer = PositionValuer(db, holdings, [end, *starts.values()])
    history = AccountHistory(holdings, activities, end, market_cents, valuer, closed)

    returns = {}
    implied_cents = 0
    for label, start in starts.items():
        flows = history.cash_flows(start)
        returns[label] = {
            "money_weighted": _percent(xirr(flows)) if flows is not None else None,
            "time_weighted": _percent(history.time_weighted_return(start)),
        }
        if any(value is not None for value in returns[label].values()):
            implied_cents = max(implied_cents, history.implied_contributions_cents(start))

    if any(value is not None for value in returns["ALL"].values()):
        if implied := history.implied_contributions_cents(starts["ALL"]):
            net_invested_cents += implied
            net_invested_basis = "WITH_PURCHASES"
    elif holdings and not any(a.type.is_external_flow for a in activities):
        net_invested_cents = _paid_in_cents(holdings, activities, end, cost_cents)
        net_invested_basis = "COST"

    listed = [v for h, v in zip(holdings, valuations) if not is_sold_out(h, v["quantity"])]

    return {
        "account_id": account_id,
        "as_of": end,
        "has_cash_position": any(is_cash(h) for h in holdings),
        "market_value_cents": market_cents,
        "cost_basis_cents": cost_cents,
        "unrealized_gain_cents": market_cents - cost_cents,
        "contributions_cents": contributions_cents,
        "withdrawals_cents": withdrawals_cents,
        "net_invested_cents": net_invested_cents,
        "net_invested_basis": net_invested_basis,
        "implied_contributions_cents": implied_cents,
        # The question the net worth chart cannot answer on its own: how much of
        # the balance is money saved versus money earned.
        "market_growth_cents": market_cents - net_invested_cents,
        "holdings": listed,
        "returns": returns,
        "unpriced_holdings": [v["symbol"] for v in listed if not v["is_priced"]],
    }


# --------------------------------------------------------------------------
# Monthly return history (feeds the projection)
# --------------------------------------------------------------------------

MIN_MONTHS_FOR_STATS = 6


def _month_ends(first: date, last: date) -> list[date]:
    """Every month end from ``first``'s month up to ``last`` (``last`` itself closes the run)."""
    ends: list[date] = []
    cursor = date(first.year, first.month, 1)
    while True:
        next_first = date(cursor.year + (cursor.month == 12), cursor.month % 12 + 1, 1)
        month_end = next_first - timedelta(days=1)
        if month_end >= last:
            ends.append(last)
            return ends
        ends.append(month_end)
        cursor = next_first


def monthly_return_history(
    db: Session,
    account_id: str,
    end: date | None = None,
    max_months: int = 120,
) -> dict:
    """Month-end values and monthly returns of the account's *current* positions.

    Each month is valued with today's quantities at that month's last known
    prices, so contributions and withdrawals never show up as growth, and the
    volatility describes the portfolio the investor holds now. The summary
    statistics are drawn from monthly log returns; with fewer than
    ``MIN_MONTHS_FOR_STATS`` returns they are ``None``.
    """
    end = end or clock.today()
    holdings = load_holdings(db, [account_id])
    security_ids = [h.security_id for h in holdings]

    first_price = None
    if security_ids:
        first_price = (
            db.query(func.min(PriceQuote.as_of_date))
            .filter(PriceQuote.security_id.in_(security_ids), PriceQuote.as_of_date <= end)
            .scalar()
        )

    points: list[dict] = []
    if first_price is not None:
        start = max(first_price, end - relativedelta(months=max_months))
        previous = None
        month_ends = _month_ends(start, end)
        valuer = PositionValuer(db, holdings, month_ends)
        for month_end in month_ends:
            value = valuer.market_value_cents(month_end)
            ret = None
            if previous:
                ret = value / previous - 1.0
            points.append({"month": month_end, "value_cents": value, "return": ret})
            previous = value

    log_returns = [math.log1p(p["return"]) for p in points if p["return"] is not None and p["return"] > -1]

    mean = stdev = None
    if len(log_returns) >= MIN_MONTHS_FOR_STATS:
        mean = sum(log_returns) / len(log_returns)
        stdev = math.sqrt(sum((r - mean) ** 2 for r in log_returns) / (len(log_returns) - 1))

    # Recent saving habit: net external flows over the last year, per month.
    year_ago = end - timedelta(days=365)
    flows = (
        db.query(func.coalesce(func.sum(InvestmentActivity.amount_cents), 0))
        .filter(
            InvestmentActivity.account_id == account_id,
            InvestmentActivity.trade_date > year_ago,
            InvestmentActivity.trade_date <= end,
            InvestmentActivity.type.in_(
                [InvestmentActivityType.CONTRIBUTION, InvestmentActivityType.WITHDRAWAL]
            ),
        )
        .scalar()
    )

    return {
        "account_id": account_id,
        "as_of": end,
        "points": points,
        "months_of_history": len(log_returns),
        "mean_monthly_log_return": mean,
        "stdev_monthly_log_return": stdev,
        "annualized_return": math.expm1(12 * mean) if mean is not None else None,
        "annualized_volatility": stdev * math.sqrt(12) if stdev is not None else None,
        "average_monthly_contribution_cents": int(flows or 0) // 12,
    }
