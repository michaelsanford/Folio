"""What the dashboard's "Needs attention" list holds."""
from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, Field


class Uncategorized(BaseModel):
    kind: Literal["uncategorized"] = "uncategorized"
    count: int


class StaleAccount(BaseModel):
    kind: Literal["stale_account"] = "stale_account"
    account_id: str
    account_name: str
    last_date: date
    days: int


class OverBudget(BaseModel):
    kind: Literal["over_budget"] = "over_budget"
    category_id: str
    category_name: str
    spent: float
    available: float
    over: float


class TermEnding(BaseModel):
    kind: Literal["term_ending"] = "term_ending"
    account_id: str
    account_name: str
    end_date: date
    days: int = Field(..., description="Negative once the term has ended")


class Shortfall(BaseModel):
    kind: Literal["shortfall"] = "shortfall"
    date: str = Field(..., description="The lowest day, YYYY-MM-DD")
    first_date: str = Field(..., description="The first day below zero, YYYY-MM-DD")
    lowest_balance: float


class PriceIncrease(BaseModel):
    kind: Literal["price_increase"] = "price_increase"
    account_id: str
    item_key: str
    name: str
    previous_amount: float
    amount: float
    currency: str
    increased_on: date
    yearly_increase: float


AttentionItem = Annotated[
    Uncategorized | StaleAccount | OverBudget | TermEnding | Shortfall | PriceIncrease,
    Field(discriminator="kind"),
]


class AttentionResponse(BaseModel):
    items: list[AttentionItem] = Field(..., description="Most pressing first")
    currency: str
