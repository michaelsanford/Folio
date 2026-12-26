"""Does a fetched price belong to the security a holdings file named?

One ticker can be two securities: a share on a US exchange and an unrelated or
differently priced one in Toronto. A broker's holdings file gives the ticker
without its exchange, but also gives its price, which tells them apart.
"""
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy.orm import Session

from app.models.investment import PriceQuote, QuoteSource, Security
from app.services.fx import rate_between
from app.services.investments.symbols import exchange_suffix, listing_currency

# Within this factor of the imported price, a listing is taken straight away.
CLOSE_RATIO = 1.25
# Within this one it is used when no other listing is nearer.
PLAUSIBLE_RATIO = 2.0
# A listing already in use is trusted over an import older than this: by then
# the price can have moved that far by itself.
RECHECK_WINDOW = timedelta(days=90)


@dataclass(frozen=True)
class PriceCheck:
    """The imported price a listing has to fit."""

    price: float
    currency: str
    # Shared with the caller, which may add a rate before the check is used.
    rates: Mapping[str, Decimal]
    # The listing used until now, if any.
    remembered: str | None = None

    def ratio(self, listing: str, price: float, currency: str | None) -> float | None:
        """How many times apart the two prices are (1 is equal); None without an exchange rate."""
        quoted_in = currency or listing_currency(listing) or self.currency
        rate = rate_between(quoted_in, self.currency, self.rates)
        if rate is None or price <= 0:
            return None
        converted = price * float(rate)
        return max(converted / self.price, self.price / converted)

    @staticmethod
    def is_close(ratio: float) -> bool:
        return ratio <= CLOSE_RATIO

    @staticmethod
    def is_plausible(ratio: float) -> bool:
        return ratio <= PLAUSIBLE_RATIO

    def explain(self, listing: str, price: float, currency: str | None, ratio: float | None) -> str:
        quoted = f"{price:g} {currency or listing_currency(listing) or self.currency}"
        if ratio is None:
            return f"{listing}: no exchange rate to compare {quoted} with the imported price"
        return f"{listing}: {quoted} is too far from the imported price of {self.price:g} {self.currency}"


def imported_price_checks(
    db: Session, securities: Iterable[Security], today: date, rates: Mapping[str, Decimal]
) -> dict[str, PriceCheck]:
    """A check for each security whose price last came from a holdings file.

    A symbol typed with its exchange (``XEQT.TO``) says which listing it means,
    so it has none.
    """
    by_id = {s.id: s for s in securities if not exchange_suffix(s.symbol)}
    if not by_id:
        return {}
    rows = (
        db.query(PriceQuote)
        .filter(PriceQuote.security_id.in_(by_id), PriceQuote.source == QuoteSource.IMPORT.value)
        .order_by(PriceQuote.as_of_date)
        .all()
    )
    checks: dict[str, PriceCheck] = {}
    for row in rows:  # oldest first, so the latest import is the one kept
        security = by_id[row.security_id]
        if not row.price or row.price <= 0:
            continue
        if security.quote_symbol and today - row.as_of_date > RECHECK_WINDOW:
            continue
        checks[security.id] = PriceCheck(
            price=float(row.price),
            currency=(row.currency or security.currency or "CAD").upper(),
            rates=rates,
            remembered=security.quote_symbol,
        )
    return checks
