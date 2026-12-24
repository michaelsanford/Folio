"""Exchange rates for household totals.

Rates are stored, never fetched here: the totals (net worth, cash flow, the
forecast) must not depend on the network. ``record_rate`` is called where a
rate is fetched anyway (the quote refresh, the rate lookup).
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping
from datetime import date, datetime, timezone
from decimal import ROUND_HALF_UP, Decimal

from sqlalchemy.orm import Session

from app.core import clock
from app.core.config import settings
from app.models.fx_rate import FxRate


def _is_home(currency: str | None) -> bool:
    return not currency or currency.upper() == settings.DEFAULT_CURRENCY.upper()


def record_rate(
    db: Session,
    currency: str,
    rate: float | Decimal | None,
    *,
    source: str = "Bank of Canada",
    as_of: date | None = None,
) -> None:
    """Keep ``rate`` as the latest rate for ``currency``. Caller owns the commit."""
    if rate is None or rate <= 0 or _is_home(currency):
        return
    code = currency.upper()
    row = db.get(FxRate, code)
    value = Decimal(str(rate))
    if row is None:
        db.add(FxRate(currency=code, rate=value, as_of_date=as_of or clock.today(), source=source))
        db.flush()
    else:
        row.rate = value
        row.as_of_date = as_of or clock.today()
        row.source = source
        row.fetched_at = datetime.now(timezone.utc)


def load_rates(db: Session) -> dict[str, Decimal]:
    """The latest stored rate per foreign currency."""
    return {r.currency.upper(): Decimal(r.rate) for r in db.query(FxRate).all()}


def household_amount_cents(amount_cents: int, currency: str | None, rates: Mapping[str, Decimal | float]) -> int:
    """``amount_cents`` in the household currency. An amount in a currency with
    no stored rate counts as zero: totals leave it out, and name the currency
    with ``unconverted`` so the person knows."""
    if not amount_cents or _is_home(currency):
        return amount_cents
    rate = rates.get(currency.upper())
    if rate is None:
        return 0
    converted = (Decimal(amount_cents) * Decimal(str(rate))).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    return int(converted)


def unconverted(currencies: Iterable[str | None], rates: Mapping[str, Decimal | float]) -> list[str]:
    """Foreign currencies in use that have no stored rate, sorted."""
    return sorted({c.upper() for c in currencies if not _is_home(c) and c.upper() not in rates})


def rate_between(source: str, target: str, rates: Mapping[str, Decimal | float]) -> Decimal | None:
    """How many units of ``target`` one unit of ``source`` buys, at the stored
    rates; None when one of them has no stored rate."""
    if source.upper() == target.upper():
        return Decimal(1)

    def to_home(currency: str) -> Decimal | None:
        if _is_home(currency):
            return Decimal(1)
        rate = rates.get(currency.upper())
        return Decimal(str(rate)) if rate else None

    from_rate, to_rate = to_home(source), to_home(target)
    return from_rate / to_rate if from_rate and to_rate else None
