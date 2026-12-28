"""When a bill falls due, and what the cash flow forecast needs to know about one."""
from __future__ import annotations

from calendar import monthrange
from dataclasses import dataclass, field
from datetime import date, timedelta

from app.models.recurring_item import Cadence

# How far apart the dates are: in days, or in months.
_DAYS = {Cadence.WEEKLY: 7, Cadence.BIWEEKLY: 14}
_MONTHS = {
    Cadence.MONTHLY: 1,
    Cadence.BIMONTHLY: 2,
    Cadence.QUARTERLY: 3,
    Cadence.SEMI_ANNUAL: 6,
    Cadence.ANNUAL: 12,
}
# Charges in a year, for yearly costs.
PER_YEAR = {
    Cadence.WEEKLY: 52,
    Cadence.BIWEEKLY: 26,
    Cadence.MONTHLY: 12,
    Cadence.BIMONTHLY: 6,
    Cadence.QUARTERLY: 4,
    Cadence.SEMI_ANNUAL: 2,
    Cadence.ANNUAL: 1,
}


def occurrence(anchor: date, cadence: Cadence, step: int) -> date:
    """The date ``step`` intervals from ``anchor``; ``step`` may be negative.

    Counted from the anchor each time, so a bill on the 31st comes back to the
    31st after a shorter month.
    """
    if cadence in _DAYS:
        return anchor + timedelta(days=_DAYS[cadence] * step)
    index = anchor.year * 12 + anchor.month - 1 + _MONTHS[cadence] * step
    year, month = index // 12, index % 12 + 1
    return date(year, month, min(anchor.day, monthrange(year, month)[1]))


def _step_on_or_after(anchor: date, cadence: Cadence, day: date) -> int:
    if cadence in _DAYS:
        step = (day - anchor).days // _DAYS[cadence]
    else:
        months = (day.year - anchor.year) * 12 + day.month - anchor.month
        step = months // _MONTHS[cadence]
    # Rounded down, so the answer is this step or the one after it.
    while occurrence(anchor, cadence, step) < day:
        step += 1
    return step


def next_on_or_after(anchor: date, cadence: Cadence, day: date) -> date:
    """The first date of the bill that is not before ``day``."""
    return occurrence(anchor, cadence, _step_on_or_after(anchor, cadence, day))


def dates_between(anchor: date, cadence: Cadence, start: date, end: date) -> list[date]:
    """Every date of the bill from ``start`` to ``end``, both included."""
    found = []
    step = _step_on_or_after(anchor, cadence, start)
    while (day := occurrence(anchor, cadence, step)) <= end:
        found.append(day)
        step += 1
    return found


@dataclass(frozen=True)
class ForecastBill:
    """A bill the forecast puts on its dates.

    ``transaction_ids`` are the past charges it stands for. They leave the
    everyday average, or the bill would be counted twice.
    """

    name: str
    account_id: str
    account_name: str
    currency: str
    # Ledger sign: negative.
    amount_cents: int
    cadence: Cadence
    # Not before today; later dates are counted from ``anchor_date``.
    next_date: date
    anchor_date: date
    category_slug: str | None = None
    transaction_ids: frozenset[str] = field(default_factory=frozenset)

    def dates_through(self, end: date) -> list[date]:
        """Its dates from ``next_date`` to ``end``."""
        if self.next_date > end:
            return []
        later = dates_between(self.anchor_date, self.cadence, self.next_date + timedelta(days=1), end)
        return [self.next_date, *later]
