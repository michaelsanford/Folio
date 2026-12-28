"""Bring an investment account in line with a broker holdings export.

The export is a snapshot, so the import sets each position to what the file
says rather than adding to it:

- a position that already matches (same quantity and book cost) is left alone,
  so its lots keep their real trade dates;
- any other position gets one lot dated the export day, at the file's book cost;
- the file's last prices are recorded for that day (a fetched or hand-typed
  price for the day is kept), and later refreshes take over;
- a position in another currency is converted into the account's: its book cost
  once, at the file's exchange rate, and its price whenever it is valued;
- the account's uninvested cash becomes a par-valued cash position;
- positions the file does not mention are removed only when the person ticks them.
"""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from typing import Iterable

from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.money import from_cents, round_half_up_cents, to_cents
from app.models.account import Account
from app.models.investment import AssetClass, Holding, Lot, PriceQuote, QuoteSource
from app.schemas.ingestion import (
    HoldingsCashLine,
    HoldingsCommitPosition,
    HoldingsComparison,
    HoldingsMissingPosition,
    HoldingsPositionPreview,
)
from app.services.fx import load_rates, rate_between, record_rate
from app.services.ingestion.holdings_parser import ParsedHoldingsFile
from app.services.investments.activities import release_sales
from app.services.investments.performance import (
    is_sold_out,
    load_holdings,
    open_cost_basis_cents,
    open_quantity,
    value_holdings,
)
from app.services.investments.securities import (
    find_security,
    get_or_create_cash_security,
    get_or_create_security,
)

_CENT = Decimal("0.01")


def positions_from_file(parsed: ParsedHoldingsFile) -> list[HoldingsCommitPosition]:
    return [
        HoldingsCommitPosition(
            symbol=p.symbol,
            name=p.name,
            asset_class=p.asset_class,
            currency=p.currency,
            quantity=p.quantity,
            book_cost=p.book_cost,
            last_price=p.last_price,
            previous_close=p.previous_close,
            market_value=p.market_value,
        )
        for p in parsed.positions
    ]


def cash_from_file(parsed: ParsedHoldingsFile) -> list[HoldingsCashLine]:
    return [
        HoldingsCashLine(currency=c.currency, amount=float(c.amount), rate_to_cad=float(c.rate_to_cad))
        for c in parsed.cash
    ]


class MissingRateError(ValueError):
    """The file has amounts in a currency nothing says the rate of."""

    def __init__(self, currencies: Iterable[str]) -> None:
        self.currencies = sorted(set(currencies))
        super().__init__(f"There is no exchange rate for {', '.join(self.currencies)} yet.")


class _Rates:
    """Into the account's currency: the file's own rates, else the stored ones."""

    def __init__(self, db: Session, cash: Iterable[HoldingsCashLine], currency: str) -> None:
        self._stored = load_rates(db)
        self._currency = currency.upper()
        # A line without a rate reads as 1, which only CAD really has.
        self.to_cad = {"CAD": Decimal(1)} | {
            c.currency.upper(): Decimal(str(c.rate_to_cad)) for c in cash if c.rate_to_cad and c.rate_to_cad != 1
        }

    def get(self, source: str) -> Decimal | None:
        source = source.upper()
        if source == self._currency:
            return Decimal(1)
        if source in self.to_cad and self._currency in self.to_cad:
            return self.to_cad[source] / self.to_cad[self._currency]
        return rate_between(source, self._currency, self._stored)

    def missing(self, positions: Iterable[HoldingsCommitPosition], cash: Iterable[HoldingsCashLine]) -> set[str]:
        used = {p.currency for p in positions} | {c.currency.upper() for c in cash if c.amount}
        return {currency for currency in used if self.get(currency) is None}

    def keep(self, db: Session, currencies: Iterable[str], as_of: date) -> None:
        """Store the file's rate for a currency that has none, or the position
        could not be valued until a refresh fetches one."""
        if settings.DEFAULT_CURRENCY.upper() != "CAD":
            return
        for currency in {c.upper() for c in currencies} - set(self._stored):
            record_rate(db, currency, self.to_cad.get(currency), source="Holdings file", as_of=as_of)


def _convert_cash(cash: Iterable[HoldingsCashLine], rates: _Rates) -> tuple[list[HoldingsCashLine], Decimal]:
    """Each cash line in the account's currency; one with no known rate counts as nothing."""
    out: list[HoldingsCashLine] = []
    total = Decimal(0)
    for c in cash:
        rate = rates.get(c.currency) or Decimal(0)
        converted = (Decimal(str(c.amount)) * rate).quantize(_CENT)
        total += converted
        out.append(
            HoldingsCashLine(
                currency=c.currency.upper(),
                amount=c.amount,
                rate_to_cad=c.rate_to_cad,
                rate_to_account=float(rate),
                amount_in_account_currency=float(converted),
            )
        )
    return out, total


def _value_cents(position: HoldingsCommitPosition, rate: Decimal) -> int:
    """What Folio will value the position at: quantity times price, converted."""
    if position.last_price is None:
        return round_half_up_cents(position.book_cost * rate * 100)
    return round_half_up_cents(position.last_price * position.quantity * rate * 100)


@dataclass
class _Current:
    holding: Holding
    quantity: Decimal
    cost_cents: int


def _current_holdings(db: Session, account: Account | None) -> dict[str, _Current]:
    if account is None or not account.id:
        return {}
    return {
        h.security_id: _Current(h, open_quantity(h), open_cost_basis_cents(h))
        for h in load_holdings(db, [account.id])
    }


def _matches(current: _Current | None, quantity: Decimal, book_cost: Decimal, foreign: bool = False) -> bool:
    if current is None or current.quantity != quantity:
        return False
    if foreign:
        # Converted when it was first imported, so it differs from today's
        # conversion. Equal to the unconverted figure means it never was.
        return current.cost_cents != to_cents(book_cost)
    return current.cost_cents == to_cents(book_cost)


def compare_holdings(
    db: Session,
    account: Account | None,
    currency: str,
    positions: list[HoldingsCommitPosition],
    cash: Iterable[HoldingsCashLine],
    file_total: float | None,
) -> HoldingsComparison:
    """Line the file's positions up with what ``account`` holds now (None: a new account)."""
    # A sold-out position is neither held now nor something the file left out.
    current = {
        sid: c for sid, c in _current_holdings(db, account).items() if not is_sold_out(c.holding, c.quantity)
    }
    cash = list(cash)
    rates = _Rates(db, cash, currency)
    cash_lines, cash_total = _convert_cash(cash, rates)
    missing_rates = rates.missing(positions, cash)

    matched: set[str] = set()
    previews: list[HoldingsPositionPreview] = []
    total_cents = to_cents(cash_total)
    for p in positions:
        security = find_security(db, p.symbol, p.currency) if current else None
        existing = current.get(security.id) if security is not None else None
        if existing is not None:
            matched.add(security.id)
        status = "NEW" if existing is None else ("UNCHANGED" if _matches(existing, p.quantity, p.book_cost, p.currency != currency.upper()) else "CHANGED")
        rate = rates.get(p.currency)
        if rate is not None:
            total_cents += _value_cents(p, rate)
        previews.append(
            HoldingsPositionPreview(
                symbol=p.symbol,
                name=p.name,
                asset_class=p.asset_class,
                currency=p.currency,
                quantity=p.quantity,
                book_cost=float(p.book_cost),
                market_value=float(p.market_value if p.market_value is not None else from_cents(_value_cents(p, Decimal(1)))),
                last_price=float(p.last_price) if p.last_price is not None else None,
                previous_close=float(p.previous_close) if p.previous_close is not None else None,
                status=status,
                current_quantity=existing.quantity if existing is not None and status == "CHANGED" else None,
                current_book_cost=(
                    float(from_cents(existing.cost_cents)) if existing is not None and status == "CHANGED" else None
                ),
            )
        )

    leftovers = [
        c.holding for sid, c in current.items()
        if sid not in matched and c.holding.security is not None and c.holding.security.asset_class != AssetClass.CASH
    ]
    missing = [
        HoldingsMissingPosition(
            holding_id=v["holding_id"],
            symbol=v["symbol"],
            name=v["name"],
            quantity=v["quantity"],
            market_value=float(from_cents(v["market_value_cents"])),
        )
        for v in value_holdings(db, leftovers)
    ]

    return HoldingsComparison(
        account_id=account.id if account is not None else None,
        account_currency=currency.upper(),
        positions=previews,
        cash=cash_lines,
        cash_total=float(cash_total),
        missing=missing,
        import_total=float(from_cents(total_cents)),
        file_total=file_total,
        missing_rates=sorted(missing_rates),
    )


@dataclass
class HoldingsImportResult:
    added: int = 0
    updated: int = 0
    unchanged: int = 0
    removed: int = 0
    cash_total: Decimal = Decimal(0)


def _replace_lots(holding: Holding, as_of: date, quantity: Decimal, cost_cents: int) -> None:
    holding.lots.clear()  # delete-orphan removes the old lots
    holding.lots.append(
        Lot(trade_date=as_of, quantity=quantity, cost_basis_cents=cost_cents, fee_cents=0, is_snapshot=True)
    )


def _record_import_price(db: Session, security_id: str, as_of: date, position: HoldingsCommitPosition) -> None:
    """The file's last price for the day, unless a typed or fetched price is already there."""
    if position.last_price is None:
        return
    quote = (
        db.query(PriceQuote)
        .filter(PriceQuote.security_id == security_id, PriceQuote.as_of_date == as_of)
        .first()
    )
    if quote is not None and quote.source != QuoteSource.IMPORT.value:
        return
    if quote is None:
        quote = PriceQuote(security_id=security_id, as_of_date=as_of)
        db.add(quote)
    quote.price = position.last_price
    quote.currency = position.currency
    quote.source = QuoteSource.IMPORT.value
    quote.session = None
    quote.quoted_at = None
    quote.fetched_at = None
    quote.previous_close = position.previous_close or None


def apply_holdings(
    db: Session,
    account: Account,
    as_of: date,
    positions: list[HoldingsCommitPosition],
    cash_total: Decimal,
    remove_holding_ids: Iterable[str],
    cash: Iterable[HoldingsCashLine] = (),
) -> HoldingsImportResult:
    """Write the snapshot into ``account``. The caller commits.

    ``cash`` carries the file's exchange rates. Raises MissingRateError, before
    writing anything, when a position's currency has no rate anywhere.
    """
    currency = (account.currency or settings.DEFAULT_CURRENCY).upper()
    cash = list(cash)
    rates = _Rates(db, cash, currency)
    if missing := rates.missing(positions, cash):
        raise MissingRateError(missing)
    rates.keep(db, {p.currency for p in positions if p.currency != currency} | ({currency} - {"CAD"}), as_of)
    result = HoldingsImportResult(cash_total=cash_total.quantize(_CENT))
    current = _current_holdings(db, account)

    # The same security listed twice (two rows for one fund) is one position.
    merged: dict[str, tuple[HoldingsCommitPosition, Decimal, Decimal]] = {}
    for p in positions:
        security = get_or_create_security(db, p.symbol, p.name, p.asset_class, currency=p.currency)
        if security.id in merged:
            first, qty, cost = merged[security.id]
            merged[security.id] = (first, qty + p.quantity, cost + p.book_cost)
        else:
            merged[security.id] = (p, p.quantity, p.book_cost)

    for security_id, (p, quantity, book_cost) in merged.items():
        existing = current.get(security_id)
        cost_cents = round_half_up_cents(book_cost * rates.get(p.currency) * 100)
        if existing is None:
            holding = Holding(account_id=account.id, security_id=security_id)
            db.add(holding)
            _replace_lots(holding, as_of, quantity, cost_cents)
            result.added += 1
        elif _matches(existing, quantity, book_cost, p.currency != currency):
            result.unchanged += 1
        else:
            release_sales(db, account.id, security_id, cash_confirmed=True)
            _replace_lots(existing.holding, as_of, quantity, cost_cents)
            if is_sold_out(existing.holding, existing.quantity):
                result.added += 1
            else:
                result.updated += 1
        _record_import_price(db, security_id, as_of, p)

    cash_security = get_or_create_cash_security(db, account.currency or "CAD")
    cash_holding = current.get(cash_security.id)
    if result.cash_total > 0:
        if cash_holding is None:
            holding = Holding(account_id=account.id, security_id=cash_security.id)
            db.add(holding)
            _replace_lots(holding, as_of, result.cash_total, to_cents(result.cash_total))
        elif not _matches(cash_holding, result.cash_total, result.cash_total):
            _replace_lots(cash_holding.holding, as_of, result.cash_total, to_cents(result.cash_total))
    elif cash_holding is not None:
        db.delete(cash_holding.holding)

    ids = {i for i in remove_holding_ids if i}
    if ids:
        for c in current.values():
            if c.holding.id in ids and c.holding.security_id not in merged:
                release_sales(db, account.id, c.holding.security_id, cash_confirmed=True)
                db.delete(c.holding)
                result.removed += 1

    db.flush()
    return result
