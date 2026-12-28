import uuid
from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, ForeignKey, Integer, String, UniqueConstraint

from app.core.database import Base
from app.models.attribution import AttributedMixin
from app.models.household_unit import HouseholdScopedMixin
from app.models.money_fields import with_money


@with_money(room=False)
class ContributionRoom(HouseholdScopedMixin, AttributedMixin, Base):
    """What a person's CRA notice says they may contribute to a plan in a year.

    It hints at their income, so only the sign-in linked to ``member_id`` may
    read or change it. Nobody else may be told that a figure exists.
    """

    __tablename__ = "contribution_rooms"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    member_id = Column(String(36), ForeignKey("household_members.id", ondelete="CASCADE"), nullable=False)
    plan = Column(String(10), nullable=False)  # TFSA, FHSA or RRSP
    year = Column(Integer, nullable=False)
    room_cents = Column(Integer, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(
        DateTime,
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )

    __table_args__ = (UniqueConstraint("member_id", "plan", "year", name="uq_room_member_plan_year"),)
