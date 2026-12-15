"""The latest known exchange rate into the household currency."""
from datetime import datetime, timezone

from sqlalchemy import Column, Date, DateTime, Numeric, String

from app.core.database import Base


class FxRate(Base):
    """One row per foreign currency: how many units of ``settings.DEFAULT_CURRENCY``
    one unit of ``currency`` buys. Written when a quote refresh (or the rate
    lookup) fetches it; household totals read it and never call the network."""

    __tablename__ = "fx_rates"

    currency = Column(String(3), primary_key=True)
    rate = Column(Numeric(14, 6), nullable=False)
    as_of_date = Column(Date, nullable=True)
    source = Column(String(32), nullable=True)
    fetched_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=True)
