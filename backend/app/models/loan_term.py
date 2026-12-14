"""Term-loan terms (renewals/checkpoints) and scheduled prepayments."""
from datetime import datetime, timezone
import enum
import uuid

from sqlalchemy import Column, Date, DateTime, Enum, Float, ForeignKey, Integer, String
from sqlalchemy.orm import relationship

from app.core.database import Base
from app.models.account import LoanCompounding, PaymentFrequency
from app.models.attribution import AttributedMixin
from app.models.money_fields import with_money


class PrepaymentType(str, enum.Enum):
    """How extra principal is paid on a term loan."""

    LUMP_SUM = "LUMP_SUM"  # One-time extra principal on effective_date
    ANNUAL_LUMP_SUM = "ANNUAL_LUMP_SUM"  # Yearly extra principal on effective_date's month/day
    RECURRING_EXTRA = "RECURRING_EXTRA"  # Extra principal added to every regular payment from effective_date


@with_money(balance_as_of=False, payment=True, escrow=True)
class LoanTerm(AttributedMixin, Base):
    """A single rate/payment term on a mortgage or other term loan.

    Anchored to an arbitrary balance checkpoint (``balance_as_of_date`` and
    ``balance_as_of_cents``) so a loan entered mid-life or mid-term can be
    projected forward without reconstructing past terms.
    """

    __tablename__ = "loan_terms"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    account_id = Column(
        String(36), ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    start_date = Column(Date, nullable=False)
    balance_as_of_date = Column(Date, nullable=False)
    balance_as_of_cents = Column(Integer, nullable=False)
    next_payment_date = Column(Date, nullable=True)
    interest_rate = Column(Float, nullable=False)
    compounding = Column(Enum(LoanCompounding, native_enum=False), nullable=True)
    payment_frequency = Column(Enum(PaymentFrequency, native_enum=False), nullable=True)
    payment_cents = Column(Integer, nullable=True)
    escrow_cents = Column(Integer, nullable=True)
    term_months = Column(Integer, nullable=False)
    amortization_months = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    account = relationship("Account", back_populates="terms")


@with_money(amount=False)
class LoanPrepayment(AttributedMixin, Base):
    """Extra principal payment or recurring prepayment rule on a term loan."""

    __tablename__ = "loan_prepayments"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    account_id = Column(
        String(36), ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False, index=True
    )
    type = Column(Enum(PrepaymentType, native_enum=False), nullable=False)
    amount_cents = Column(Integer, nullable=False)
    effective_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=True)
    note = Column(String(200), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    account = relationship("Account", back_populates="prepayments")
