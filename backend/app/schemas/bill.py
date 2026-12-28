"""Recurring charges. Amounts are positive dollars: what a bill costs."""
from __future__ import annotations

from datetime import date
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.recurring_item import Cadence

MAX_NAME = 255
# The largest amount the other money inputs take; cents fit a 32-bit column.
MAX_AMOUNT = 10_000_000


def _trimmed(value: object) -> object:
    return value.strip() if isinstance(value, str) else value


class BillResponse(BaseModel):
    id: str | None
    account_id: str
    account_name: str
    item_key: str
    name: str
    category_id: str | None
    amount: float
    currency: str
    cadence: Cadence
    status: Literal["FOUND", "CONFIRMED", "DISMISSED", "MANUAL"]
    next_date: date | None
    last_date: date | None
    yearly_cost: float
    amount_varies: bool
    previous_amount: float | None
    increased_on: date | None
    has_stopped: bool
    charge_count: int


class BillsResponse(BaseModel):
    items: list[BillResponse]
    monthly_total: float
    yearly_total: float
    currency: str
    unconverted_currencies: list[str]


class BillCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    account_id: str
    name: str = Field(..., min_length=1, max_length=MAX_NAME)
    category_id: str | None = None
    amount: float = Field(..., ge=0.01, le=MAX_AMOUNT, allow_inf_nan=False)
    cadence: Cadence
    next_date: date

    _name = field_validator("name", mode="before")(_trimmed)


class BillUpdate(BaseModel):
    """Only the fields sent change. ``category_id: null`` clears the category."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(None, min_length=1, max_length=MAX_NAME)
    category_id: str | None = None
    amount: float | None = Field(None, ge=0.01, le=MAX_AMOUNT, allow_inf_nan=False)
    cadence: Cadence | None = None
    next_date: date | None = None

    _name = field_validator("name", mode="before")(_trimmed)


class BillDecision(BaseModel):
    account_id: str
    item_key: str = Field(..., min_length=1, max_length=MAX_NAME)
    status: Literal["CONFIRMED", "DISMISSED"]
