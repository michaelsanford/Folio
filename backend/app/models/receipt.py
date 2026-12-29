import uuid
from datetime import datetime, timezone

from sqlalchemy import Column, Date, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import deferred

from app.core.database import Base
from app.models.attribution import AttributedMixin
from app.models.household_unit import HouseholdScopedMixin


class Receipt(HouseholdScopedMixin, AttributedMixin, Base):
    """A photo or PDF kept with a transaction; the file itself is in the receipt store.

    Seen by whoever sees the transaction (core/visibility.py).
    """

    __tablename__ = "receipts"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    transaction_id = Column(
        String(36), ForeignKey("transactions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # receipts/<household_id>/<yyyy>/<id>, with nothing the person typed in it.
    storage_key = Column(String(255), nullable=False)
    filename = Column(String(255), nullable=False)
    content_type = Column(String(50), nullable=False)
    size_bytes = Column(Integer, nullable=False)
    sha256 = Column(String(64), nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)

    # What was read from the file (services/receipt_reader.py). NULL: not tried.
    read_status = Column(String(20), nullable=True)  # "read" or "failed"
    # As printed, card numbers removed. Long, so loaded only when asked for.
    read_text = deferred(Column(Text, nullable=True))
    # The same through receipt_fields.fold, for searching.
    read_search = deferred(Column(Text, nullable=True))
    read_total_cents = Column(Integer, nullable=True)
    read_date = Column(Date, nullable=True)
    read_gst_cents = Column(Integer, nullable=True)
    read_hst_cents = Column(Integer, nullable=True)
    read_provincial_cents = Column(Integer, nullable=True)
    read_provincial_kind = Column(String(3), nullable=True)  # "QST" or "PST"
    # One figure printed for several taxes ("GST/PST").
    read_tax_cents = Column(Integer, nullable=True)
