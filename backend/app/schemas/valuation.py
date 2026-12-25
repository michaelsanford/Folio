from datetime import date

from pydantic import BaseModel, Field


class AccountValuationIn(BaseModel):
    as_of_date: date
    # Amounts are stored as 32-bit cents.
    value: float = Field(..., ge=0, le=20_000_000)
    note: str | None = Field(None, max_length=200)


class AccountValuationResponse(BaseModel):
    # None: the account's current value, entered on the account itself.
    id: str | None
    as_of_date: date
    value: float
    note: str | None = None
    is_current: bool
