from datetime import date
from decimal import Decimal

from pydantic import BaseModel, Field


class ContributionRoomUpdate(BaseModel):
    # Zero is a real answer: no room left.
    room: Decimal = Field(..., ge=0, le=10_000_000, decimal_places=2, description="Room in dollars")


class RoomPlanResponse(BaseModel):
    plan: str
    year: int
    window_start: date
    window_end: date
    room: float | None = None
    contributed: float
    # Negative when more went in than the room.
    remaining: float | None = None


class MyContributionRoomResponse(BaseModel):
    # False when the sign-in isn't linked to a household member yet.
    linked: bool
    year: int
    plans: list[RoomPlanResponse] = []
    # Currencies with no stored exchange rate: those contributions are left out.
    unconverted_currencies: list[str] = []
