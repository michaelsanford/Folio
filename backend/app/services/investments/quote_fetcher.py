"""Delayed market quotes from keyless public sources, and portfolio revaluation.

Sources, tried per security in order:

* **Yahoo Finance** chart endpoint (unofficial; TSX, TSX-V, US, crypto), with
  pre- and post-market prices for US listings.
* **TMX Money** quote endpoint (unofficial; the TSX operator's own data, about
  15 minutes delayed), for TSX and TSX-V listings when Yahoo does not answer.

Neither is an official API, so every failure is logged with the provider, the
symbol and the reason, and reported back per symbol. Quotes are fetched only
while a listing trades (see ``market_hours``), never more than once per
``REFRESH_FLOOR``, and a price typed in by hand is never overwritten.
"""
import logging
import math
import re
import threading
import time
from collections import defaultdict
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from urllib.parse import quote as url_quote

import httpx
from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.core import clock
from app.core.db_retry import retry_on_conflict
from app.core.log_safety import safe
from app.core.period_lock import PeriodClosedError, closed_through_year
from app.core.visibility import unrestricted
from app.models.account import INVESTMENT_ACCOUNT_TYPES, Account
from app.models.investment import AssetClass, Holding, PriceQuote, QuoteSource, Security
from app.services.fx import load_rates, record_rate
from app.services.investments.market_hours import (
    default_timezone,
    has_extended_hours,
    should_fetch,
    trading_date,
)
from app.services.investments.performance import (
    holdings_on,
    load_holdings,
    quote_currency,
    value_holdings,
)
from app.services.investments.price_check import PriceCheck, imported_price_checks
from app.services.investments.securities import hidden_security_ids
from app.services.investments.symbols import is_canadian_listing, quote_candidates, tmx_symbol
from app.services.ledger.transactions import recalculate_account_balances
from app.services.snapshots.balance_history import record_snapshot

logger = logging.getLogger("folio.quote_fetcher")

BOC_VALET_URL = "https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?recent=1"
YAHOO_CHART_URL = (
    "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?interval=5m&range=1d&includePrePost=true"
)
TMX_GRAPHQL_URL = "https://app-money.tmx.com/graphql"
# Yahoo refuses requests without a browser User-Agent.
REQUEST_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
}
TMX_HEADERS = {
    "User-Agent": "Folio/1.0",
    "Accept": "application/json",
    "Referer": "https://money.tmx.com/",
    "Origin": "https://money.tmx.com",
}
TMX_QUERY = """query getQuoteBySymbol($symbol: String, $locale: String) {
  getQuoteBySymbol(symbol: $symbol, locale: $locale) {
    symbol name price prevClose exShortName datetime
  }
}"""

# The whole refresh must finish well inside the request budget. Quotes still
# outstanding at the deadline are reported as failed instead of holding the
# request open.
QUOTE_DEADLINE_SECONDS = 20.0
PER_REQUEST_TIMEOUT_SECONDS = 8.0
MAX_QUOTE_WORKERS = 8
# Repeated refreshes inside this window reuse the last fetch.
REFRESH_FLOOR = timedelta(minutes=10)

_client_lock = threading.Lock()
_http_client: httpx.Client | None = None


def get_http_client() -> httpx.Client:
    """One pooled HTTP client for the process (connection reuse; thread-safe)."""
    global _http_client
    if _http_client is None:
        with _client_lock:
            if _http_client is None:
                _http_client = httpx.Client(
                    headers=REQUEST_HEADERS,
                    timeout=PER_REQUEST_TIMEOUT_SECONDS,
                    limits=httpx.Limits(max_connections=MAX_QUOTE_WORKERS * 2),
                    follow_redirects=True,
                )
    return _http_client


def _past_day(db: Session, as_of: date | None) -> date | None:
    """``as_of`` when it is a day before today, else None (now). Refuses a closed year."""
    if as_of is None or as_of >= clock.today():
        return None
    closed = closed_through_year(db)
    if closed is not None and as_of.year <= closed:
        raise PeriodClosedError(closed)
    return as_of


def revalue_accounts(
    db: Session, as_of: date | None = None, account_ids: list[str] | None = None
) -> tuple[int, list[str]]:
    """Revalues investment accounts (all, or ``account_ids``) from their holdings'
    market value and records snapshots.

    A past ``as_of`` only writes that day's snapshot, from what was held then,
    and leaves the current balance alone. An account is skipped when nothing in
    it was bought by that day, or a holdings import has replaced what was.
    """
    as_of = _past_day(db, as_of)
    past = as_of is not None
    query = db.query(Account).filter(Account.type.in_(INVESTMENT_ACCOUNT_TYPES), Account.is_active.is_(True))
    if account_ids is not None:
        query = query.filter(Account.id.in_(account_ids))
    accounts = query.all()
    unpriced: list[str] = []
    revalued = 0
    if not accounts:
        db.commit()
        return 0, []

    # All holdings (with lots and securities) and all latest prices in a fixed
    # number of queries, instead of a holdings query per account plus a price
    # query per holding.
    holdings = load_holdings(db, [a.id for a in accounts])
    if past:
        replaced = {h.account_id for h in holdings if any(lot.is_snapshot and lot.trade_date > as_of for lot in h.lots)}
        holdings = [h for h in holdings_on(holdings, as_of) if h.lots and h.account_id not in replaced]
    valuations = value_holdings(db, holdings, as_of)
    by_account: dict[str, list[dict]] = {}
    for holding, valuation in zip(holdings, valuations):
        by_account.setdefault(holding.account_id, []).append(valuation)

    for account in accounts:
        account_valuations = by_account.get(account.id)
        if not account_valuations:
            continue
        total = 0
        for valuation in account_valuations:
            total += valuation["market_value_cents"]
            if not valuation["is_priced"]:
                unpriced.append(valuation["symbol"])
        if not past:
            account.current_balance_cents = total
        record_snapshot(db, account.id, total, as_of)
        revalued += 1

    db.commit()
    return revalued, sorted(set(unpriced))


def revalue_changed_accounts(db: Session, account_ids: list[str]) -> None:
    """Bring balances in line after holdings changed, and commit it all together.

    An account left with no holdings is tracked by its transactions again.
    """
    db.flush()
    held = set(db.scalars(select(Holding.account_id).where(Holding.account_id.in_(account_ids)).distinct()))
    recalculate_account_balances(db, [i for i in account_ids if i not in held], commit=False)
    revalue_accounts(db, account_ids=list(held))


def revalue_holders(db: Session, security_ids: set[str]) -> None:
    """Revalue the accounts holding any of these securities, and commit."""
    db.flush()
    holders = db.scalars(select(Holding.account_id).where(Holding.security_id.in_(security_ids)).distinct())
    revalue_accounts(db, account_ids=list(holders))


def fetch_boc_usdcad_rate(timeout: float = PER_REQUEST_TIMEOUT_SECONDS, client: httpx.Client | None = None) -> float | None:
    """Fetches the official Bank of Canada daily USD/CAD exchange rate."""
    try:
        resp = (client or get_http_client()).get(BOC_VALET_URL, timeout=timeout)
        if resp.status_code == 200:
            data = resp.json()
            observations = data.get("observations", [])
            if observations:
                latest = observations[-1]
                rate_str = latest.get("FXUSDCAD", {}).get("v")
                if rate_str:
                    return float(rate_str)
        else:
            logger.warning("Bank of Canada FX request returned HTTP %s", resp.status_code)
    except Exception as e:
        logger.warning(f"Could not fetch Bank of Canada FXUSDCAD rate: {e}")
    return None


# --------------------------------------------------------------------- providers

@dataclass
class Quote:
    """One delayed price from a provider."""

    symbol: str
    price: float
    source: str
    currency: str | None = None
    session: str = "REGULAR"
    quoted_at: datetime | None = None
    previous_close: float | None = None
    name: str | None = None
    exchange: str | None = None
    timezone: str | None = None


@dataclass
class QuoteResult:
    """What fetching one security produced: a quote, or why there is none."""

    quote: Quote | None = None
    # The listing that answered (``XEQT.TO`` for a typed ``XEQT``).
    resolved_symbol: str | None = None
    reasons: list[str] = field(default_factory=list)

    @property
    def reason(self) -> str:
        return "; ".join(self.reasons) or "no answer"


def _valid_price(value) -> float | None:
    try:
        price = float(value)
    except (TypeError, ValueError):
        return None
    return price if math.isfinite(price) and price > 0 else None


def _epoch(value) -> datetime | None:
    try:
        return datetime.fromtimestamp(int(value), tz=timezone.utc)
    except (TypeError, ValueError, OverflowError, OSError):
        return None


# Yahoo quotes some exchanges in a hundredth of the currency.
_MINOR_UNITS = {"GBp": "GBP", "GBX": "GBP", "ZAc": "ZAR", "ILA": "ILS"}


def _in_major_units(quote: Quote) -> Quote:
    """London's 250.00 GBp is 2.50 GBP."""
    major = _MINOR_UNITS.get(quote.currency or "")
    if major is not None:
        quote.currency = major
        quote.price /= 100
        if quote.previous_close is not None:
            quote.previous_close /= 100
    return quote


def parse_yahoo_chart(symbol: str, data: dict) -> tuple[Quote | None, str | None]:
    """A Yahoo chart response -> Quote, marking pre/post-market prices as such."""
    chart = (data or {}).get("chart") or {}
    results = chart.get("result") or []
    if not results:
        error = chart.get("error") or {}
        return None, error.get("description") or "no data"
    result = results[0]
    meta = result.get("meta") or {}
    regular = _valid_price(meta.get("regularMarketPrice"))
    if regular is None:
        return None, "no price"

    quote = Quote(
        symbol=meta.get("symbol") or symbol,
        price=regular,
        source=QuoteSource.YAHOO.value,
        currency=meta.get("currency"),
        quoted_at=_epoch(meta.get("regularMarketTime")),
        previous_close=_valid_price(meta.get("chartPreviousClose") or meta.get("previousClose")),
        name=meta.get("longName") or meta.get("shortName"),
        exchange=meta.get("exchangeName"),
        timezone=meta.get("exchangeTimezoneName"),
    )

    if meta.get("hasPrePostMarketData"):
        # The latest candle tells whether trading is now outside the regular session.
        stamps = result.get("timestamp") or []
        closes = (((result.get("indicators") or {}).get("quote") or [{}])[0].get("close")) or []
        last = next(
            ((ts, c) for ts, c in zip(reversed(stamps), reversed(closes)) if _valid_price(c) is not None),
            None,
        )
        periods = meta.get("currentTradingPeriod") or {}
        if last is not None:
            ts, close = last
            for name, session in (("pre", "PRE"), ("post", "POST")):
                window = periods.get(name) or {}
                start, end = window.get("start"), window.get("end")
                if start is not None and end is not None and start <= ts < end:
                    quote.session = session
                    # Change is measured against the regular session's last price.
                    quote.previous_close = regular
                    # Candles are 32-bit floats: drop the digits that are only noise.
                    quote.price = float(f"{float(close):.7g}")
                    quote.quoted_at = _epoch(ts)
                    break
    return _in_major_units(quote), None


_TICKER_RE = re.compile(r"[A-Za-z0-9^][A-Za-z0-9.\-=^]{0,19}")


def is_valid_ticker(symbol: object) -> bool:
    """Plain ticker characters only (``VFV.TO``, ``^GSPC``, ``CAD=X``, ``BRK-B``)."""
    return isinstance(symbol, str) and _TICKER_RE.fullmatch(symbol) is not None


def fetch_yahoo_quote(
    symbol: str,
    timeout: float = PER_REQUEST_TIMEOUT_SECONDS,
    client: httpx.Client | None = None,
) -> tuple[Quote | None, str | None]:
    """Yahoo Finance delayed quote, or (None, reason)."""
    if not is_valid_ticker(symbol):
        return None, "invalid symbol"
    try:
        resp = (client or get_http_client()).get(
            YAHOO_CHART_URL.format(symbol=url_quote(symbol, safe="")), timeout=timeout
        )
    except Exception as e:
        logger.warning("Yahoo quote for %s failed: %s", safe(symbol), safe(e))
        return None, f"Yahoo: {type(e).__name__}"
    if resp.status_code == 404:
        return None, "not found"
    if resp.status_code != 200:
        logger.warning("Yahoo quote for %s returned HTTP %s", safe(symbol), safe(resp.status_code))
        return None, f"Yahoo: HTTP {resp.status_code}"
    try:
        quote, reason = parse_yahoo_chart(symbol, resp.json())
    except Exception as e:
        logger.warning("Yahoo quote for %s could not be read: %s", safe(symbol), safe(e))
        return None, "Yahoo: unreadable response"
    if quote is None:
        logger.info("Yahoo had no quote for %s: %s", safe(symbol), safe(reason))
    return quote, reason


def parse_tmx_quote(symbol: str, data: dict) -> tuple[Quote | None, str | None]:
    """A TMX Money ``getQuoteBySymbol`` response -> Quote."""
    node = ((data or {}).get("data") or {}).get("getQuoteBySymbol")
    if not node:
        errors = (data or {}).get("errors") or []
        return None, "not found" if any(str(e.get("code")) == "404" for e in errors) else "no data"
    price = _valid_price(node.get("price"))
    if price is None:
        return None, "no price"
    quoted_at = None
    if node.get("datetime"):
        try:
            quoted_at = datetime.fromisoformat(node["datetime"]).astimezone(timezone.utc)
        except ValueError:
            quoted_at = None
    return Quote(
        symbol=symbol,
        price=price,
        source=QuoteSource.TMX.value,
        currency="CAD",
        quoted_at=quoted_at,
        previous_close=_valid_price(node.get("prevClose")),
        name=node.get("name"),
        exchange=node.get("exShortName"),
        timezone="America/Toronto",
    ), None


def fetch_tmx_quote(
    symbol: str,
    timeout: float = PER_REQUEST_TIMEOUT_SECONDS,
    client: httpx.Client | None = None,
) -> tuple[Quote | None, str | None]:
    """TMX Money delayed quote for a TSX/TSX-V listing, or (None, reason)."""
    body = {
        "operationName": "getQuoteBySymbol",
        "variables": {"symbol": tmx_symbol(symbol), "locale": "en"},
        "query": TMX_QUERY,
    }
    try:
        resp = (client or get_http_client()).post(TMX_GRAPHQL_URL, json=body, headers=TMX_HEADERS, timeout=timeout)
    except Exception as e:
        logger.warning("TMX quote for %s failed: %s", safe(symbol), safe(e))
        return None, f"TMX: {type(e).__name__}"
    if resp.status_code != 200:
        logger.warning("TMX quote for %s returned HTTP %s", safe(symbol), safe(resp.status_code))
        return None, f"TMX: HTTP {resp.status_code}"
    try:
        return parse_tmx_quote(symbol, resp.json())
    except Exception as e:
        logger.warning("TMX quote for %s could not be read: %s", safe(symbol), safe(e))
        return None, "TMX: unreadable response"


def fetch_security_quote(
    candidates: list[str],
    timeout: float = PER_REQUEST_TIMEOUT_SECONDS,
    client: httpx.Client | None = None,
    check: PriceCheck | None = None,
) -> QuoteResult:
    """Try each candidate listing on Yahoo, then TMX for Canadian ones.

    With a ``check``, a listing whose price is nowhere near the imported one is
    another security that shares the ticker: the next one is tried. The first
    close match wins, else the nearest that is still plausible.
    """
    result = QuoteResult()
    plausible: list[tuple[float, QuoteResult]] = []
    misfits: set[str] = set()

    def consider(symbol: str, quote: Quote) -> QuoteResult | None:
        answer = QuoteResult(quote=quote, resolved_symbol=symbol)
        if check is None:
            return answer
        ratio = check.ratio(symbol, quote.price, quote.currency)
        if ratio is not None and check.is_close(ratio):
            return answer
        if ratio is not None and check.is_plausible(ratio):
            plausible.append((ratio, answer))
        else:
            misfits.add(symbol)
            result.reasons.append(check.explain(symbol, quote.price, quote.currency, ratio))
        return None

    for symbol in candidates:
        # Module-level lookups at call time, so tests can patch the providers.
        quote, reason = fetch_yahoo_quote(symbol, timeout, client)
        if quote is None:
            result.reasons.append(f"{symbol}: {reason}")
        elif answer := consider(symbol, quote):
            return answer
        if check is not None and symbol == check.remembered and symbol not in misfits:
            # The listing already in use is only given up for a price that
            # doesn't fit, not because a provider didn't answer this once.
            candidates = [symbol]
            break
    if plausible:
        return min(plausible, key=lambda p: p[0])[1]
    for symbol in candidates:
        if not is_canadian_listing(symbol) or symbol in misfits:
            continue
        quote, reason = fetch_tmx_quote(symbol, timeout, client)
        if quote is None:
            result.reasons.append(f"{symbol} (TMX): {reason}")
        elif answer := consider(symbol, quote):
            return answer
    if plausible:
        return min(plausible, key=lambda p: p[0])[1]
    logger.warning("No quote for %s: %s", safe(candidates[0] if candidates else "?"), safe(result.reason))
    return result


def fetch_quotes_concurrently(
    requests: dict[str, list[str]],
    deadline_seconds: float = QUOTE_DEADLINE_SECONDS,
    include_fx: bool = True,
    checks: dict[str, PriceCheck] | None = None,
) -> tuple[dict[str, QuoteResult], float | None, bool]:
    """Fetch quotes (and the BoC FX rate) in parallel under one overall deadline.

    ``requests`` maps a caller's key (a security id) to the listings to try;
    ``checks`` holds the imported price some of them have to fit.
    Returns ``(results_by_key, fx_rate, timed_out)``; keys still pending at the
    deadline are absent.
    """
    started = time.monotonic()
    per_call = min(PER_REQUEST_TIMEOUT_SECONDS, deadline_seconds)
    client = get_http_client()
    checks = checks or {}
    results: dict[str, QuoteResult] = {}
    fx_rate: float | None = None
    timed_out = False

    work = len(requests) + (1 if include_fx else 0)
    if work == 0:
        return results, fx_rate, False

    pool = ThreadPoolExecutor(max_workers=min(MAX_QUOTE_WORKERS, work), thread_name_prefix="quotes")
    try:
        futures = {
            pool.submit(fetch_security_quote, candidates, per_call, client, checks.get(key)): key
            for key, candidates in requests.items()
        }
        fx_future = pool.submit(fetch_boc_usdcad_rate, per_call, client) if include_fx else None
        pending = set(futures) | ({fx_future} if fx_future else set())
        while pending:
            remaining = deadline_seconds - (time.monotonic() - started)
            if remaining <= 0:
                timed_out = True
                break
            done, pending = wait(pending, timeout=remaining, return_when=FIRST_COMPLETED)
            for fut in done:
                try:
                    value = fut.result()
                except Exception as e:  # providers already swallow errors; belt and braces
                    logger.warning("Quote fetch failed: %s", e)
                    value = None
                if fut is fx_future:
                    fx_rate = value
                else:
                    results[futures[fut]] = value if isinstance(value, QuoteResult) else QuoteResult(
                        reasons=["unexpected error"]
                    )
        if pending:
            timed_out = True
            for fut in pending:
                fut.cancel()
    finally:
        # Never wait on stragglers: their HTTP timeout bounds them anyway.
        pool.shutdown(wait=False, cancel_futures=True)

    if timed_out:
        logger.warning(
            "Quote refresh hit its %.0f s deadline; %d of %d securities unanswered",
            deadline_seconds,
            len(requests) - len(results),
            len(requests),
        )
    return results, fx_rate, timed_out


# ----------------------------------------------------------------------- refresh

def _latest_quotes(db: Session, security_ids: list[str]) -> dict[str, PriceQuote]:
    """The most recent PriceQuote row per security, in one query."""
    if not security_ids:
        return {}
    latest = (
        db.query(PriceQuote.security_id.label("security_id"), func.max(PriceQuote.as_of_date).label("d"))
        .filter(PriceQuote.security_id.in_(security_ids))
        .group_by(PriceQuote.security_id)
        .subquery()
    )
    rows = (
        db.query(PriceQuote)
        .join(latest, and_(PriceQuote.security_id == latest.c.security_id, PriceQuote.as_of_date == latest.c.d))
        .all()
    )
    return {r.security_id: r for r in rows}


def _aware(moment: datetime | None) -> datetime | None:
    if moment is not None and moment.tzinfo is None:
        return moment.replace(tzinfo=timezone.utc)
    return moment


def update_quotes_for_securities(
    db: Session,
    symbols: list[str] | None = None,
    as_of: date | None = None,
    deadline_seconds: float = QUOTE_DEADLINE_SECONDS,
    now: datetime | None = None,
) -> dict:
    """Fetch delayed quotes for held securities, record them, and revalue accounts.

    A security is skipped when its market is closed and its close is already
    recorded, when it was fetched within ``REFRESH_FLOOR``, or when today's
    price was typed in by hand. Every skip and failure is reported by symbol.
    Quotes are always stored for the day they were quoted; ``as_of`` only
    chooses the day that is revalued (see ``revalue_accounts``).
    """
    now = _aware(now) or datetime.now(timezone.utc)
    as_of = _past_day(db, as_of)
    query = db.query(Security)
    if symbols is not None:
        clean = [s.strip().upper() for s in symbols if s.strip()]
        query = query.filter(Security.symbol.in_(clean) | Security.quote_symbol.in_(clean))
    securities = query.all()
    # What only closed accounts ever held needs no new price.
    with unrestricted():
        held_by = defaultdict(set)
        for security_id, is_active in db.query(Holding.security_id, Account.is_active).join(
            Account, Holding.account_id == Account.id
        ):
            held_by[security_id].add(is_active)
    securities = [s for s in securities if held_by.get(s.id) != {False}]
    # Every security is refreshed, but the answer (counts included) leaves out
    # those held only in accounts the viewer can't see.
    hidden_ids = hidden_security_ids(db)
    hidden = {s.symbol for s in securities if s.id in hidden_ids}

    latest = _latest_quotes(db, [s.id for s in securities])

    to_fetch: dict[str, list[str]] = {}
    skipped_closed: list[str] = []
    skipped_recent: list[str] = []
    skipped_manual: list[str] = []
    for sec in securities:
        if sec.asset_class == AssetClass.CASH:
            continue  # valued at par, never quoted
        candidates = [sec.quote_symbol] if sec.quote_symbol else quote_candidates(sec.symbol, sec.currency)
        if not candidates:
            continue
        listing = candidates[0]
        tz = sec.exchange_timezone or default_timezone(listing)
        extended = has_extended_hours(listing)
        today_there = trading_date(now, tz, now.date())
        row = latest.get(sec.id)

        if row is not None and row.source == QuoteSource.MANUAL.value and row.as_of_date >= today_there:
            skipped_manual.append(sec.symbol)
            continue
        last_fetched = _aware(row.fetched_at) if row is not None and row.source != QuoteSource.MANUAL.value else None
        if last_fetched is not None and now - last_fetched < REFRESH_FLOOR:
            skipped_recent.append(sec.symbol)
            continue
        if not should_fetch(now, tz, extended, last_fetched):
            skipped_closed.append(sec.symbol)
            continue
        to_fetch[sec.id] = candidates

    rates = load_rates(db)
    checks = imported_price_checks(db, [s for s in securities if s.id in to_fetch], now.date(), rates)
    for sec in securities:
        if sec.id in checks:
            others = quote_candidates(sec.symbol, sec.currency)
            to_fetch[sec.id] = list(dict.fromkeys([*to_fetch[sec.id], *others]))

    symbol_by_id = {s.id: s.symbol for s in securities}
    # Release the read snapshot before external HTTP calls so we never hold a
    # REPEATABLE READ transaction open across Yahoo/TMX/BoC network latency.
    db.rollback()

    fx_rate = None
    started = time.monotonic()
    if checks and "USD" not in rates and (fx_rate := fetch_boc_usdcad_rate()):
        # Needed up front, to compare a US listing with an imported CAD price.
        rates["USD"] = Decimal(str(fx_rate))

    results, fetched_rate, timed_out = fetch_quotes_concurrently(
        to_fetch,
        deadline_seconds=max(deadline_seconds - (time.monotonic() - started), 0),
        include_fx=fx_rate is None,
        checks=checks,
    )
    fx_rate = fx_rate or fetched_rate

    failures: list[dict] = []
    fetched_quotes: list[tuple[str, QuoteResult, Quote]] = []
    for sec_id in to_fetch:
        symbol = symbol_by_id[sec_id]
        result = results.get(sec_id)
        if result is None:
            failures.append({"symbol": symbol, "reason": "timed out"})
            continue
        quote = result.quote
        if quote is None:
            failures.append({"symbol": symbol, "reason": result.reason})
            continue
        fetched_quotes.append((sec_id, result, quote))

    def _persist_quotes() -> tuple[list[dict], list[str]]:
        if not fetched_quotes and not fx_rate:
            return [], []

        if fx_rate:
            # Household totals convert USD accounts with the latest stored rate.
            record_rate(db, "USD", fx_rate)

        answered: list[tuple[Security, QuoteResult, Quote, date]] = []
        if fetched_quotes:
            by_id = {
                s.id: s
                for s in db.query(Security)
                .filter(Security.id.in_({sec_id for sec_id, _, _ in fetched_quotes}))
                .all()
            }
            for sec_id, result, quote in fetched_quotes:
                sec = by_id.get(sec_id)
                if sec is None:
                    continue
                # Remember the listing that answered, and its exchange.
                sec.quote_symbol = result.resolved_symbol
                sec.exchange_timezone = (
                    quote.timezone or sec.exchange_timezone or default_timezone(result.resolved_symbol)
                )
                sec.exchange = quote.exchange or sec.exchange
                if not sec.name and quote.name:
                    sec.name = quote.name
                quote_date = trading_date(quote.quoted_at, sec.exchange_timezone, now.date())
                answered.append((sec, result, quote, quote_date))

        # The rows already stored for those (security, date) pairs, in one query.
        stored: dict[tuple[str, date], PriceQuote] = {}
        if answered:
            for q in (
                db.query(PriceQuote)
                .filter(
                    PriceQuote.security_id.in_({a[0].id for a in answered}),
                    PriceQuote.as_of_date.in_({a[3] for a in answered}),
                )
                .all()
            ):
                stored[(q.security_id, q.as_of_date)] = q

        persisted: list[dict] = []
        manual_skips: list[str] = []
        for sec, result, quote, quote_date in answered:
            row = stored.get((sec.id, quote_date))
            if row is not None and row.source == QuoteSource.MANUAL.value:
                manual_skips.append(sec.symbol)
                continue
            if row is None:
                row = PriceQuote(security_id=sec.id, as_of_date=quote_date)
                db.add(row)
            row.price = quote.price
            row.currency = quote.currency.upper() if quote.currency else None
            row.source = quote.source
            row.session = quote.session
            row.quoted_at = quote.quoted_at
            row.fetched_at = now
            row.previous_close = quote.previous_close or None

            persisted.append({
                "symbol": sec.symbol,
                "listing": result.resolved_symbol,
                "price": float(row.price),
                "currency": quote_currency(row, sec) or sec.currency or "CAD",
                "as_of_date": quote_date.isoformat(),
                "source": quote.source,
                "session": quote.session,
                "quoted_at": quote.quoted_at.isoformat() if quote.quoted_at else None,
                "previous_close": quote.previous_close,
            })

        db.commit()
        return persisted, manual_skips

    # Retry only the short DB write phase on OCC conflicts, never the HTTP fetches.
    updated, manual_skips = retry_on_conflict(db, _persist_quotes)
    skipped_manual.extend(manual_skips)

    # Revalue all investment accounts to update balances and balance snapshots
    accounts_revalued, _ = retry_on_conflict(db, lambda: revalue_accounts(db=db, as_of=as_of))

    updated = [q for q in updated if q["symbol"] not in hidden]
    failures = [f for f in failures if f["symbol"] not in hidden]
    skipped_closed, skipped_recent, skipped_manual = (
        [s for s in group if s not in hidden] for group in (skipped_closed, skipped_recent, skipped_manual)
    )
    timed_out = timed_out and (not hidden or any(f["reason"] == "timed out" for f in failures))

    skipped = sorted(set(skipped_closed + skipped_recent + skipped_manual))
    return {
        "updated_count": len(updated),
        "failed_count": len(failures),
        "quotes": updated,
        "failed_symbols": [f["symbol"] for f in failures],
        "failures": failures,
        "usdcad_fx_rate": fx_rate,
        "accounts_revalued": accounts_revalued,
        "skipped_count": len(skipped),
        "skipped_symbols": skipped,
        "skipped_closed": sorted(skipped_closed),
        "skipped_recent": sorted(skipped_recent),
        "skipped_manual": sorted(set(skipped_manual)),
        "timed_out": timed_out,
        "refreshed_at": now.isoformat(),
    }


def lookup_listing(
    query: str,
    currency: str | None = "CAD",
    timeout: float = PER_REQUEST_TIMEOUT_SECONDS,
) -> QuoteResult:
    """Resolve what a typed symbol means, for the Add holding preview."""
    candidates = quote_candidates(query, currency)
    if not candidates:
        return QuoteResult(reasons=["empty symbol"])
    return fetch_security_quote(candidates, timeout, get_http_client())
