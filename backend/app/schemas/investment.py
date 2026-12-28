from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, field_validator

from app.models.investment import AssetClass, InvestmentActivityType

CurrencyCode = Annotated[str, Field(pattern=r"^[A-Za-z]{3}$"), AfterValidator(str.upper)]


class SecurityBase(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=32)
    name: str | None = Field(None, max_length=200)
    exchange: str | None = Field(None, max_length=32)
    currency: str = Field("CAD", min_length=3, max_length=3)
    asset_class: AssetClass = AssetClass.EQUITY

    @field_validator("symbol")
    @classmethod
    def normalize_symbol(cls, v: str) -> str:
        return v.strip().upper()


class SecurityCreate(SecurityBase):
    pass


class SecurityResponse(SecurityBase):
    id: str
    model_config = ConfigDict(from_attributes=True)


class LotCreate(BaseModel):
    trade_date: date
    quantity: Decimal = Field(..., gt=0)
    # Total paid for the tranche, not the per-unit price.
    cost_basis: Decimal = Field(..., ge=0)
    fee: Decimal = Field(Decimal("0"), ge=0)
    # The lot is what was held on trade_date, not a purchase made that day.
    is_snapshot: bool = False


class LotResponse(BaseModel):
    id: str
    trade_date: date
    quantity: Decimal
    closed_quantity: Decimal
    cost_basis: Decimal
    fee: Decimal
    model_config = ConfigDict(from_attributes=True)


class HoldingCreate(BaseModel):
    account_id: str
    symbol: str = Field(..., min_length=1, max_length=32)
    name: str | None = None
    asset_class: AssetClass = AssetClass.EQUITY
    lots: list[LotCreate] = []
    # Today's price, saved with the holding so it is valued straight away.
    # MANUAL when the person typed it; otherwise the source of the looked-up
    # quote, which later refreshes may update.
    price: Decimal | None = Field(None, ge=0)
    # The price's currency; left out, a typed price is in the account's.
    price_currency: CurrencyCode | None = None
    price_source: Literal["MANUAL", "YAHOO", "TMX"] | None = None
    price_session: Literal["PRE", "REGULAR", "POST"] | None = None
    # Paid with the account's cash: records the purchase and takes the money out.
    pay_from_cash: bool = False

    @field_validator("symbol")
    @classmethod
    def normalize_symbol(cls, v: str) -> str:
        return v.strip().upper()


class HoldingValuation(BaseModel):
    holding_id: str
    security_id: str
    symbol: str
    name: str | None = None
    asset_class: str
    quantity: Decimal
    cost_basis: float
    market_value: float
    unrealized_gain: float
    unrealized_gain_pct: float
    # Per unit, in price_currency; every other amount is in the account's currency.
    price: float | None = None
    price_currency: str | None = None
    # The price's currency when there is no exchange rate to value it with.
    missing_rate: str | None = None
    price_as_of: date | None = None
    # False when no quote has been entered, or it can't be converted, so the UI can label the row rather
    # than let a cost-basis fallback pass for a market valuation.
    is_priced: bool
    # MANUAL, YAHOO or TMX; automated prices are delayed.
    price_source: str | None = None
    # PRE, REGULAR or POST for automated prices.
    price_session: str | None = None
    price_quoted_at: datetime | None = None
    # The day's reference price and the change from it, in price_currency.
    previous_close: float | None = None
    day_change: float | None = None
    day_change_pct: float | None = None
    # The exchange listing quotes come from (XEQT.TO for a typed XEQT).
    quote_symbol: str | None = None


class PriceQuoteCreate(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=32)
    as_of_date: date
    price: Decimal = Field(..., ge=0)
    # Left out, the price counts in the currency of the account holding it.
    currency: CurrencyCode | None = None

    @field_validator("symbol")
    @classmethod
    def normalize_symbol(cls, v: str) -> str:
        return v.strip().upper()


class PriceQuoteBulkCreate(BaseModel):
    quotes: list[PriceQuoteCreate]


class PriceQuoteResponse(BaseModel):
    id: str
    security_id: str
    symbol: str
    as_of_date: date
    price: float
    # None: the currency of the account holding it.
    currency: str | None = None
    source: str = "MANUAL"
    session: str | None = None
    quoted_at: datetime | None = None


class SymbolLookupResponse(BaseModel):
    """What a typed symbol resolves to, before a holding is saved."""

    query: str
    found: bool
    listing: str | None = None
    name: str | None = None
    exchange: str | None = None
    currency: str | None = None
    price: float | None = None
    source: str | None = None
    session: str | None = None
    reason: str | None = None


class InvestmentActivityCreate(BaseModel):
    account_id: str
    type: InvestmentActivityType
    trade_date: date
    symbol: str | None = None
    quantity: Decimal | None = None
    # Signed in account terms: money arriving in the account is positive.
    amount: Decimal
    fee: Decimal = Decimal("0")
    notes: str | None = Field(None, max_length=500)
    # Move the account's cash by amount less fee. None: only for a sale that
    # reduces its position.
    affects_cash: bool | None = None
    # A sale takes its units out of the position. False only records it.
    adjust_holding: bool = True


class InvestmentActivityUpdate(BaseModel):
    """Fields left out stay as they are. The type, account and symbol can't change."""

    account_id: str | None = None
    type: InvestmentActivityType | None = None
    symbol: str | None = None
    trade_date: date | None = None
    quantity: Decimal | None = None
    amount: Decimal | None = None
    fee: Decimal | None = None
    notes: str | None = Field(None, max_length=500)
    affects_cash: bool | None = None


class InvestmentActivityResponse(BaseModel):
    id: str
    account_id: str
    type: InvestmentActivityType
    trade_date: date
    symbol: str | None = None
    quantity: Decimal | None = None
    amount: float
    fee: float
    notes: str | None = None
    account_name: str | None = None
    # The security's name.
    name: str | None = None
    # It moved the account's cash, by amount less fee.
    affects_cash: bool = False
    # A sale whose units are out of the position.
    reduces_holding: bool = False
    # A purchase that made its own lots, which go if it is deleted.
    adds_holding: bool = False


class PeriodReturn(BaseModel):
    # Null when the period has no meaningful return (no flows, or no valuation).
    money_weighted: float | None = None
    time_weighted: float | None = None


class PerformanceResponse(BaseModel):
    account_id: str
    as_of: date
    market_value: float
    cost_basis: float
    unrealized_gain: float
    contributions: float
    withdrawals: float
    net_invested: float
    # RECORDED: contributions less withdrawals. WITH_PURCHASES: plus purchases
    # no recorded money covers. COST: nothing on record, so what the holdings cost.
    net_invested_basis: Literal["RECORDED", "WITH_PURCHASES", "COST"] = "RECORDED"
    # Balance attributable to market movement rather than money added.
    market_growth: float
    holdings: list[HoldingValuation]
    returns: dict[str, PeriodReturn]
    # Purchases no recorded money covers, counted in ``returns`` as
    # money put in on the day.
    implied_contributions: float = 0.0
    unpriced_holdings: list[str]
    # The account keeps a cash position, even one now at zero (not listed).
    has_cash_position: bool = False


class ReturnHistoryPoint(BaseModel):
    month: date
    value: float
    # Fractional monthly return (0.012 = 1.2%); null for the first month.
    return_pct: float | None = None


class ReturnHistoryResponse(BaseModel):
    """Monthly history of the current positions, for projecting forward."""

    account_id: str
    as_of: date
    points: list[ReturnHistoryPoint]
    months_of_history: int
    # Null until there are enough months to estimate them.
    mean_monthly_log_return: float | None = None
    stdev_monthly_log_return: float | None = None
    annualized_return: float | None = None
    annualized_volatility: float | None = None
    average_monthly_contribution: float
