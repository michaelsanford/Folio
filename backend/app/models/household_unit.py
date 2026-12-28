"""The household everything belongs to.

An install holds one household today. Tables added since revision 0014 carry
its id (``HouseholdScopedMixin``), and receipt files are stored under it, so
several households could share a database later without rewriting those rows
or moving those files. Older tables don't carry it yet. Code gets the id from
``app.core.household.current_household_id`` only, never from a request.
"""
import uuid
from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, ForeignKey, String
from sqlalchemy.orm import declared_attr

from app.core.database import Base


class Household(Base):
    __tablename__ = "households"

    # Random, not a constant: ids must stay distinct if installs are ever merged.
    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String(100), nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)


class HouseholdScopedMixin:
    @declared_attr
    def household_id(cls):  # noqa: N805
        return Column(String(36), ForeignKey("households.id", ondelete="CASCADE"), nullable=False, index=True)
