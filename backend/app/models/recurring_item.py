import enum
import uuid
from datetime import datetime, timezone

from sqlalchemy import Column, Date, DateTime, ForeignKey, Integer, String, UniqueConstraint

from app.core.database import Base
from app.models.attribution import AttributedMixin
from app.models.household_unit import HouseholdScopedMixin
from app.models.money_fields import with_money


class Cadence(str, enum.Enum):
    WEEKLY = "WEEKLY"
    BIWEEKLY = "BIWEEKLY"
    MONTHLY = "MONTHLY"
    BIMONTHLY = "BIMONTHLY"
    QUARTERLY = "QUARTERLY"
    SEMI_ANNUAL = "SEMI_ANNUAL"
    ANNUAL = "ANNUAL"


class RecurringStatus(str, enum.Enum):
    CONFIRMED = "CONFIRMED"  # found in the history and agreed to
    DISMISSED = "DISMISSED"  # found in the history, but not a bill
    MANUAL = "MANUAL"  # entered by hand


@with_money(amount=False)
class RecurringItem(HouseholdScopedMixin, AttributedMixin, Base):
    """What someone said about a bill. Bills only found in the history have no row."""

    __tablename__ = "recurring_items"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    # Served by uq_recurring_account_key (leading column).
    account_id = Column(String(36), ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False)
    # Matches the row to what detection finds; unique text for one entered by hand.
    item_key = Column(String(255), nullable=False)
    name = Column(String(255), nullable=False)
    category_id = Column(String(36), ForeignKey("categories.id", ondelete="SET NULL"), nullable=True, index=True)
    # Ledger sign: a bill is negative.
    amount_cents = Column(Integer, nullable=False)
    cadence = Column(String(16), nullable=False)
    # A day the bill falls on; the others are counted from it.
    anchor_date = Column(Date, nullable=False)
    status = Column(String(16), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    __table_args__ = (UniqueConstraint("account_id", "item_key", name="uq_recurring_account_key"),)
