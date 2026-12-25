import uuid
from datetime import datetime, timezone

from sqlalchemy import Column, Date, DateTime, ForeignKey, Integer, String, UniqueConstraint

from app.core.database import Base
from app.models.attribution import AttributedMixin
from app.models.money_fields import with_money


@with_money(value=False)
class AccountValuation(AttributedMixin, Base):
    """What a home, a vehicle or another asset was worth on a past day.

    Such an account has no transactions to replay, so its history is what the
    person enters: the price paid, an appraisal. The current value stays on the
    account (``balance_anchor_date``); net worth history draws a straight line
    between the entries and ends on it.
    """

    __tablename__ = "account_valuations"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    # Served by uq_valuation_account_date (leading column).
    account_id = Column(String(36), ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False)
    as_of_date = Column(Date, nullable=False)
    value_cents = Column(Integer, nullable=False)
    note = Column(String(200), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    __table_args__ = (UniqueConstraint("account_id", "as_of_date", name="uq_valuation_account_date"),)
