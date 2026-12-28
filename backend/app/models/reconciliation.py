import uuid
from datetime import datetime, timezone

from sqlalchemy import Column, Date, DateTime, ForeignKey, Index, Integer, String

from app.core.database import Base
from app.models.attribution import AttributedMixin
from app.models.household_unit import HouseholdScopedMixin
from app.models.money_fields import with_money


@with_money(statement_balance=False)
class Reconciliation(HouseholdScopedMixin, AttributedMixin, Base):
    """A statement the ledger was checked against and agreed with, to the cent."""

    __tablename__ = "reconciliations"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    account_id = Column(String(36), ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False)
    statement_date = Column(Date, nullable=False)
    # As the account shows it: what is owed is positive on a card or loan.
    statement_balance_cents = Column(Integer, nullable=False)
    transaction_count = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)

    __table_args__ = (Index("ix_reconciliations_account_date", "account_id", "statement_date"),)
