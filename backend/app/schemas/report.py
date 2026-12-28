from datetime import date
from typing import Literal

from pydantic import BaseModel

ReportGroupBy = Literal["category", "payee", "member", "account", "tag"]


class ReportGroup(BaseModel):
    # An id, a payee's name, or "uncategorized", "unassigned" or "untagged".
    id: str
    label: str
    # Categories and tags only; tags have no icon.
    color: str | None
    icon: str | None
    total: float
    previous_total: float | None
    transaction_count: int
    share_percent: float | None


class ReportOther(BaseModel):
    group_count: int
    total: float
    previous_total: float | None


class ReportMonth(BaseModel):
    month: str
    total: float
    previous_month: str | None
    previous_total: float | None


class ReportResponse(BaseModel):
    start: date
    end: date
    kind: Literal["expense", "income"]
    group_by: ReportGroupBy
    previous_start: date | None
    previous_end: date | None
    total: float
    previous_total: float | None
    transaction_count: int
    groups: list[ReportGroup]
    other: ReportOther | None
    # A transaction with two tags counts in both, so tag groups add up to more than the total.
    groups_overlap: bool
    months: list[ReportMonth]
    previous_has_records: bool | None
    currency: str
    unconverted_currencies: list[str]
