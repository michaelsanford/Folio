"""Investment holdings, prices, activity, and performance."""
from datetime import date, datetime, timezone

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel
from sqlalchemy.orm import Session, joinedload

from app.core import clock
from app.core.database import get_db
from app.core.money import from_cents, to_cents
from app.models.account import INVESTMENT_ACCOUNT_TYPES, Account
from app.models.fx_rate import FxRate
from app.models.investment import (
    Holding,
    InvestmentActivity,
    Lot,
    PriceQuote,
    QuoteSource,
    Security,
)
from app.schemas.investment import (
    HoldingCreate,
    HoldingValuation,
    InvestmentActivityCreate,
    InvestmentActivityResponse,
    InvestmentActivityUpdate,
    PerformanceResponse,
    PriceQuoteBulkCreate,
    PriceQuoteCreate,
    PriceQuoteResponse,
    ReturnHistoryPoint,
    ReturnHistoryResponse,
    SecurityCreate,
    SymbolLookupResponse,
    SecurityResponse,
)
from app.services.investments import activities as activity_service
from app.services.investments.performance import (
    account_performance,
    held_valuations,
    holding_valuation,
    holdings_on,
    load_holdings,
    monthly_return_history,
    quote_currency,
)
from app.services.investments.quote_fetcher import (
    fetch_boc_usdcad_rate,
    lookup_listing,
    revalue_accounts,
    revalue_changed_accounts,
    revalue_holders,
    update_quotes_for_securities,
)
from app.services.investments.securities import (
    get_or_create_security as _get_or_create_security,
    hidden_security_ids,
)

router = APIRouter(prefix="/investments", tags=["Investments"])


def _require_investment_account(db: Session, account_id: str) -> Account:
    account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    if account.type not in INVESTMENT_ACCOUNT_TYPES:
        raise HTTPException(
            status_code=400,
            detail="Holdings and investment activity apply only to INVESTMENT and registered accounts",
        )
    return account


def _valuation_to_schema(v: dict) -> HoldingValuation:
    price, previous = v["price"], v["previous_close"]
    day_change = day_change_pct = None
    if price is not None and previous:
        day_change = float(price - previous)
        day_change_pct = round(float((price - previous) / previous) * 100.0, 2)
    return HoldingValuation(
        price_source=v.get("price_source"),
        price_session=v.get("price_session"),
        price_quoted_at=v.get("price_quoted_at"),
        previous_close=float(previous) if previous else None,
        day_change=day_change,
        day_change_pct=day_change_pct,
        quote_symbol=v.get("quote_symbol"),
        holding_id=v["holding_id"],
        security_id=v["security_id"],
        symbol=v["symbol"],
        name=v["name"],
        asset_class=v["asset_class"],
        quantity=v["quantity"],
        cost_basis=float(from_cents(v["cost_basis_cents"])),
        market_value=float(from_cents(v["market_value_cents"])),
        unrealized_gain=float(from_cents(v["unrealized_gain_cents"])),
        unrealized_gain_pct=v["unrealized_gain_pct"],
        price=float(price) if price is not None else None,
        price_currency=v["price_currency"],
        missing_rate=v["missing_rate"],
        price_as_of=v["price_as_of"],
        is_priced=v["is_priced"],
    )


# --------------------------------------------------------------------- securities

@router.get("/securities", response_model=list[SecurityResponse])
def list_securities(db: Session = Depends(get_db)):
    hidden = hidden_security_ids(db)
    return [s for s in db.query(Security).order_by(Security.symbol.asc()) if s.id not in hidden]


@router.post("/securities", response_model=SecurityResponse, status_code=status.HTTP_201_CREATED)
def create_security(payload: SecurityCreate, db: Session = Depends(get_db)):
    if db.query(Security).filter(Security.symbol == payload.symbol).first():
        raise HTTPException(status_code=400, detail=f"Security {payload.symbol} already exists")
    security = Security(**payload.model_dump())
    db.add(security)
    db.commit()
    db.refresh(security)
    return security


# ---------------------------------------------------------------------- holdings

@router.get("/holdings", response_model=list[HoldingValuation])
def list_holdings(
    account_id: str | None = None,
    as_of: date | None = Query(None, description="Value the positions as at this date"),
    db: Session = Depends(get_db),
):
    holdings = holdings_on(load_holdings(db, [account_id] if account_id else None), as_of)
    if not account_id:
        holdings = [h for h in holdings if h.account is None or h.account.is_active]
    # One batched price lookup for every position instead of one per holding.
    return [_valuation_to_schema(v) for v in held_valuations(db, holdings, as_of)]


@router.post("/holdings", response_model=HoldingValuation, status_code=status.HTTP_201_CREATED)
def create_holding(payload: HoldingCreate, db: Session = Depends(get_db)):
    account = _require_investment_account(db, payload.account_id)
    security = _get_or_create_security(
        db, payload.symbol, payload.name, payload.asset_class, currency=account.currency
    )

    holding = (
        db.query(Holding)
        .filter(Holding.account_id == payload.account_id, Holding.security_id == security.id)
        .first()
    )
    try:
        # Before anything is added: it refuses a purchase the cash can't cover.
        purchase = (
            activity_service.buy_with_cash(db, account, security, payload.lots)
            if payload.pay_from_cash
            else None
        )
        if holding is None:
            holding = Holding(account_id=payload.account_id, security=security)
            db.add(holding)
            db.flush()

        for lot_in in payload.lots:
            holding.lots.append(
                Lot(
                    trade_date=lot_in.trade_date,
                    quantity=lot_in.quantity,
                    cost_basis_cents=to_cents(lot_in.cost_basis),
                    fee_cents=to_cents(lot_in.fee),
                    is_snapshot=lot_in.is_snapshot and purchase is None,
                    activity_id=purchase.id if purchase else None,
                )
            )
        # A purchase dated before a sale changes what that sale took.
        activity_service.replay_holding(db, holding)
    except HTTPException:
        db.rollback()
        raise

    if payload.price is not None:
        _record_price_with_holding(db, security, payload, account.currency)

    if payload.price is not None:
        revalue_holders(db, {security.id})  # this account, and any other sharing the price
    else:
        revalue_changed_accounts(db, [account.id])
    db.refresh(holding)
    return _valuation_to_schema(holding_valuation(db, holding))


def _record_price_with_holding(
    db: Session, security: Security, payload: HoldingCreate, account_currency: str
) -> None:
    """Save the price chosen in the Add holding form as today's quote.

    A typed price is MANUAL and wins for the day, as on the prices form. A
    looked-up price keeps its source so a later refresh can update it, and
    never replaces a price typed by hand earlier today. A typed price without
    a currency is in the account's.
    """
    today = clock.today()
    quote = (
        db.query(PriceQuote)
        .filter(PriceQuote.security_id == security.id, PriceQuote.as_of_date == today)
        .first()
    )
    manual = payload.price_source in (None, QuoteSource.MANUAL.value)
    if quote is not None and quote.source == QuoteSource.MANUAL.value and not manual:
        return
    if quote is None:
        quote = PriceQuote(security_id=security.id, as_of_date=today)
        db.add(quote)
    if manual:
        _set_manual_price(quote, payload.price, payload.price_currency or account_currency)
        return
    now = datetime.now(timezone.utc)
    quote.price = payload.price
    quote.currency = payload.price_currency
    quote.source = payload.price_source
    quote.session = payload.price_session
    quote.quoted_at = now
    quote.fetched_at = now
    quote.previous_close = None


@router.delete("/holdings/{holding_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_holding(holding_id: str, db: Session = Depends(get_db)):
    holding = db.query(Holding).filter(Holding.id == holding_id).first()
    if not holding:
        raise HTTPException(status_code=404, detail="Holding not found")
    account_id = holding.account_id
    # Its activities and cash stay; its sales no longer have lots to come out of.
    activity_service.release_sales(db, account_id, holding.security_id)
    db.delete(holding)
    revalue_changed_accounts(db, [account_id])
    return None


# ------------------------------------------------------------------------ prices

def _set_manual_price(quote: PriceQuote, price, currency: str | None) -> None:
    """A typed price replaces a fetched one for that day and is never overwritten by a fetch.

    With no ``currency`` it counts in the currency of whichever account holds the security.
    """
    quote.price = price
    quote.currency = currency
    quote.source = "MANUAL"
    quote.session = None
    quote.quoted_at = None
    quote.fetched_at = None
    quote.previous_close = None


def _price_response(quote: PriceQuote, security: Security) -> PriceQuoteResponse:
    return PriceQuoteResponse(
        id=quote.id,
        security_id=security.id,
        symbol=security.symbol,
        as_of_date=quote.as_of_date,
        price=float(quote.price),
        currency=quote_currency(quote, security),
        source=quote.source,
        session=quote.session,
        quoted_at=quote.quoted_at,
    )


@router.post("/prices", response_model=PriceQuoteResponse, status_code=status.HTTP_201_CREATED)
def upsert_price(payload: PriceQuoteCreate, db: Session = Depends(get_db)):
    """Record a price by hand. It takes precedence over fetched quotes for that day."""
    security = _get_or_create_security(db, payload.symbol)

    quote = (
        db.query(PriceQuote)
        .filter(PriceQuote.security_id == security.id, PriceQuote.as_of_date == payload.as_of_date)
        .first()
    )
    if quote is None:
        quote = PriceQuote(security_id=security.id, as_of_date=payload.as_of_date)
        db.add(quote)
    _set_manual_price(quote, payload.price, payload.currency)

    revalue_holders(db, {security.id})
    db.refresh(quote)
    return _price_response(quote, security)


@router.post("/prices/bulk", response_model=list[PriceQuoteResponse])
def upsert_prices_bulk(payload: PriceQuoteBulkCreate, db: Session = Depends(get_db)):
    """Paste a batch of quotes at once -- the realistic way to keep prices current."""
    results: list[PriceQuoteResponse] = []
    securities = [_get_or_create_security(db, item.symbol) for item in payload.quotes]
    # Existing quotes for the whole batch in one query, not one per row.
    existing: dict[tuple[str, date], PriceQuote] = {}
    if payload.quotes:
        for q in (
            db.query(PriceQuote)
            .filter(
                PriceQuote.security_id.in_({s.id for s in securities}),
                PriceQuote.as_of_date.in_({i.as_of_date for i in payload.quotes}),
            )
            .all()
        ):
            existing[(q.security_id, q.as_of_date)] = q
    for item, security in zip(payload.quotes, securities):
        quote = existing.get((security.id, item.as_of_date))
        if quote is None:
            quote = PriceQuote(security_id=security.id, as_of_date=item.as_of_date)
            db.add(quote)
            existing[(security.id, item.as_of_date)] = quote
        _set_manual_price(quote, item.price, item.currency)
        db.flush()
        results.append(_price_response(quote, security))
    revalue_holders(db, {s.id for s in securities})
    return results


@router.get("/prices", response_model=list[PriceQuoteResponse])
def list_prices(symbol: str | None = None, db: Session = Depends(get_db)):
    query = db.query(PriceQuote).join(Security, PriceQuote.security_id == Security.id)
    if symbol:
        query = query.filter(Security.symbol == symbol.strip().upper())
    hidden = hidden_security_ids(db)
    if hidden:
        query = query.filter(PriceQuote.security_id.notin_(hidden))
    quotes = query.order_by(PriceQuote.as_of_date.desc()).limit(500).all()
    return [_price_response(q, q.security) for q in quotes]


# ---------------------------------------------------------------------- activity

@router.post("/activities", response_model=InvestmentActivityResponse, status_code=status.HTTP_201_CREATED)
def create_activity(payload: InvestmentActivityCreate, db: Session = Depends(get_db)):
    account = _require_investment_account(db, payload.account_id)
    held = _has_holdings(db, account.id)
    try:
        activity = activity_service.create_activity(db, account, payload)
    except HTTPException:
        db.rollback()
        raise
    _commit_activity_change(db, account.id, held)
    return activity_service.activity_responses(db, [activity])[0]


def _has_holdings(db: Session, account_id: str) -> bool:
    return db.query(Holding.id).filter(Holding.account_id == account_id).first() is not None


def _commit_activity_change(db: Session, account_id: str, held_before: bool) -> None:
    """Commit, revaluing an account that is (or was until now) valued from its holdings."""
    db.flush()
    if held_before or _has_holdings(db, account_id):
        revalue_changed_accounts(db, [account_id])
    else:
        db.commit()


def _require_activity(db: Session, activity_id: str) -> InvestmentActivity:
    # The visibility filter makes another person's private activity "not found".
    activity = db.query(InvestmentActivity).filter(InvestmentActivity.id == activity_id).first()
    if activity is None:
        raise HTTPException(status_code=404, detail="Activity not found")
    return activity


@router.put("/activities/{activity_id}", response_model=InvestmentActivityResponse)
def update_activity(activity_id: str, payload: InvestmentActivityUpdate, db: Session = Depends(get_db)):
    activity = _require_activity(db, activity_id)
    held = _has_holdings(db, activity.account_id)
    try:
        activity_service.update_activity(db, activity, payload)
    except HTTPException:
        db.rollback()
        raise
    _commit_activity_change(db, activity.account_id, held)
    db.refresh(activity)
    return activity_service.activity_responses(db, [activity])[0]


@router.delete("/activities/{activity_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_activity(activity_id: str, db: Session = Depends(get_db)):
    activity = _require_activity(db, activity_id)
    account_id = activity.account_id
    held = _has_holdings(db, account_id)
    try:
        activity_service.delete_activity(db, activity)
    except HTTPException:
        db.rollback()
        raise
    _commit_activity_change(db, account_id, held)
    return None


@router.get("/activities", response_model=list[InvestmentActivityResponse])
def list_activities(account_id: str | None = None, db: Session = Depends(get_db)):
    query = db.query(InvestmentActivity).options(
        joinedload(InvestmentActivity.security), joinedload(InvestmentActivity.account)
    )
    if account_id:
        query = query.filter(InvestmentActivity.account_id == account_id)
    activities = query.order_by(InvestmentActivity.trade_date.desc(), InvestmentActivity.created_at.desc()).all()
    return activity_service.activity_responses(db, activities)


# ------------------------------------------------------------------- performance

@router.get("/performance", response_model=PerformanceResponse)
def get_performance(
    account_id: str,
    as_of: date | None = Query(None, description="Report as at this date (default today)"),
    db: Session = Depends(get_db),
):
    _require_investment_account(db, account_id)
    report = account_performance(db, account_id, as_of)

    return PerformanceResponse(
        account_id=report["account_id"],
        as_of=report["as_of"],
        market_value=float(from_cents(report["market_value_cents"])),
        cost_basis=float(from_cents(report["cost_basis_cents"])),
        unrealized_gain=float(from_cents(report["unrealized_gain_cents"])),
        contributions=float(from_cents(report["contributions_cents"])),
        withdrawals=float(from_cents(report["withdrawals_cents"])),
        net_invested=float(from_cents(report["net_invested_cents"])),
        net_invested_basis=report["net_invested_basis"],
        market_growth=float(from_cents(report["market_growth_cents"])),
        holdings=[_valuation_to_schema(v) for v in report["holdings"]],
        returns=report["returns"],
        implied_contributions=float(from_cents(report["implied_contributions_cents"])),
        unpriced_holdings=report["unpriced_holdings"],
        has_cash_position=report["has_cash_position"],
    )


@router.get("/return-history", response_model=ReturnHistoryResponse)
def get_return_history(
    account_id: str,
    as_of: date | None = Query(None, description="History up to this date (default today)"),
    db: Session = Depends(get_db),
):
    """Month-end values of the current positions, with return and volatility estimates."""
    _require_investment_account(db, account_id)
    h = monthly_return_history(db, account_id, as_of)
    return ReturnHistoryResponse(
        account_id=h["account_id"],
        as_of=h["as_of"],
        points=[
            ReturnHistoryPoint(
                month=p["month"],
                value=float(from_cents(p["value_cents"])),
                return_pct=p["return"],
            )
            for p in h["points"]
        ],
        months_of_history=h["months_of_history"],
        mean_monthly_log_return=h["mean_monthly_log_return"],
        stdev_monthly_log_return=h["stdev_monthly_log_return"],
        annualized_return=h["annualized_return"],
        annualized_volatility=h["annualized_volatility"],
        average_monthly_contribution=float(from_cents(h["average_monthly_contribution_cents"])),
    )


class RevalueResponse(BaseModel):
    accounts_revalued: int
    unpriced_holdings: list[str]


@router.post("/revalue", response_model=RevalueResponse)
def revalue_investment_accounts(
    as_of: date | None = Query(
        None, description="A past date writes only that day's snapshot, at the prices and holdings of the time"
    ),
    db: Session = Depends(get_db),
):
    """Set each INVESTMENT account balance from its holdings' market value.

    Writing the balance rather than deriving it on read means net worth, the
    sidebar total, and the balance snapshot series all pick up real position
    values with no special-casing, and the figure stays stable until a holding
    or a price changes.
    """
    revalued, unpriced = revalue_accounts(db, as_of=as_of)
    return RevalueResponse(accounts_revalued=revalued, unpriced_holdings=unpriced)


class AutomatedQuotesResponse(BaseModel):
    updated_count: int
    failed_count: int
    quotes: list[dict]
    failed_symbols: list[str]
    usdcad_fx_rate: float | None = None
    accounts_revalued: int
    quotes_fetched: int = 0
    # Symbols not fetched: market closed with its close recorded, fetched in
    # the last few minutes, or priced by hand today.
    skipped_count: int = 0
    skipped_symbols: list[str] = []
    skipped_closed: list[str] = []
    skipped_recent: list[str] = []
    skipped_manual: list[str] = []
    # One entry per symbol that could not be quoted, with the reason.
    failures: list[dict] = []
    # True when the overall fetch deadline cut slow symbols off.
    timed_out: bool = False
    refreshed_at: str | None = None


class FxRateResponse(BaseModel):
    pair: str = "USDCAD"
    rate: float | None = None
    source: str = "Bank of Canada"
    as_of_date: str | None = None


@router.post("/quotes/fetch-automated", response_model=AutomatedQuotesResponse)
def fetch_automated_quotes(
    request: Request,
    payload: list[str] | dict | None = Body(None),
    as_of: date | None = Query(
        None,
        description="Revalue this past day instead of today; the quotes are stored under the day they were quoted",
    ),
    db: Session = Depends(get_db),
):
    """Fetches automated market quotes for TSX/US tickers and Bank of Canada FX."""
    # Fetching takes seconds; after a lost save race, ask the person to retry
    # rather than fetching everything again inside the same request.
    request.state.no_replay = True
    symbols: list[str] | None = None
    if isinstance(payload, list):
        symbols = payload
    elif isinstance(payload, dict):
        symbols = payload.get("symbols")
    # An empty list means "everything", not "nothing": the app used to send
    # {"symbols": []} and so refreshed zero securities.
    res = update_quotes_for_securities(db, symbols=symbols or None, as_of=as_of)
    res["quotes_fetched"] = res.get("updated_count", 0)
    return AutomatedQuotesResponse(**res)


@router.get("/symbol-lookup", response_model=SymbolLookupResponse)
def symbol_lookup(
    q: str = Query(..., min_length=1, max_length=32),
    currency: str = Query("CAD", min_length=3, max_length=3),
):
    """Which listing a typed symbol means (``XEQT`` -> ``XEQT.TO``), with its delayed price."""
    result = lookup_listing(q, currency)
    quote = result.quote
    if quote is None:
        return SymbolLookupResponse(query=q.strip().upper(), found=False, reason=result.reason)
    return SymbolLookupResponse(
        query=q.strip().upper(),
        found=True,
        listing=result.resolved_symbol,
        name=quote.name,
        exchange=quote.exchange,
        currency=quote.currency,
        price=quote.price,
        source=quote.source,
        session=quote.session,
    )


@router.get("/fx-rate", response_model=FxRateResponse)
def get_boc_fx_rate(pair: str = "USDCAD", db: Session = Depends(get_db)):
    """Returns official Bank of Canada USD/CAD daily exchange rate (read-only).

    Falls back to the latest stored rate if Bank of Canada cannot be reached.
    Stored rates are updated by quote refreshes, never on GET.
    """
    rate = fetch_boc_usdcad_rate()
    if rate is not None:
        return FxRateResponse(
            pair=pair,
            rate=rate,
            source="Bank of Canada",
            as_of_date=clock.today().isoformat(),
        )
    stored = db.get(FxRate, "USD")
    if stored is not None:
        return FxRateResponse(
            pair=pair,
            rate=float(stored.rate),
            source=stored.source or "Bank of Canada",
            as_of_date=stored.as_of_date.isoformat() if stored.as_of_date else None,
        )
    return FxRateResponse(
        pair=pair,
        rate=None,
        source="Bank of Canada",
        as_of_date=clock.today().isoformat(),
    )
