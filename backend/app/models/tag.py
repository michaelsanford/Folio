import uuid
from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, ForeignKey, String, UniqueConstraint

from app.core.database import Base
from app.models.attribution import AttributedMixin
from app.models.household_unit import HouseholdScopedMixin


class Tag(HouseholdScopedMixin, AttributedMixin, Base):
    """A label for transactions that cuts across categories: a trip, a tax claim."""

    __tablename__ = "tags"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String(50), nullable=False)
    # ``name`` casefolded with spaces collapsed: "Trip" and "trip" are one tag.
    name_key = Column(String(100), nullable=False)
    color = Column(String(20), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)

    __table_args__ = (UniqueConstraint("household_id", "name_key", name="uq_tag_household_name"),)


class TransactionTag(HouseholdScopedMixin, Base):
    """A tag on a transaction. Seen by whoever sees the transaction (core/visibility.py)."""

    __tablename__ = "transaction_tags"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    # Served by uq_transaction_tag (leading column).
    transaction_id = Column(String(36), ForeignKey("transactions.id", ondelete="CASCADE"), nullable=False)
    tag_id = Column(String(36), ForeignKey("tags.id", ondelete="CASCADE"), nullable=False, index=True)

    __table_args__ = (UniqueConstraint("transaction_id", "tag_id", name="uq_transaction_tag"),)
