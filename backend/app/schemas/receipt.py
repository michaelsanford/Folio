from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict


class ReceiptResponse(BaseModel):
    id: str
    transaction_id: str
    filename: str
    content_type: str
    size_bytes: int
    created_at: datetime
    # None: reading hasn't been tried. The figures are None when in doubt.
    read_status: Literal["read", "failed"] | None = None
    read_total_cents: int | None = None
    read_date: date | None = None
    read_gst_cents: int | None = None
    read_hst_cents: int | None = None
    read_provincial_cents: int | None = None
    read_provincial_kind: Literal["QST", "PST"] | None = None
    read_tax_cents: int | None = None

    model_config = ConfigDict(from_attributes=True)


class ReceiptSuggestion(BaseModel):
    receipt_id: str
    category_id: str
    category_name: str
