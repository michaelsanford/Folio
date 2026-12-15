"""The household's date and time.

Use these instead of ``date.today()`` / ``datetime.now()`` for anything a
person sees as a calendar day: today's balance snapshot, the current month,
budgets, forecasts, closed years. The server's own clock is UTC on the
serverless deployment, so an evening in Canada would otherwise land on
tomorrow. Timestamps meant as instants (``created_at`` and the like) stay UTC.
"""
from __future__ import annotations

from datetime import date, datetime
from functools import lru_cache
from zoneinfo import ZoneInfo

from app.core.config import settings


@lru_cache(maxsize=4)
def _zone(name: str) -> ZoneInfo:
    return ZoneInfo(name)


def household_zone() -> ZoneInfo:
    """The household's time zone (``FOLIO_TIMEZONE``, default America/Toronto)."""
    return _zone(settings.TIMEZONE)


def now_local() -> datetime:
    """The current time in the household's zone (aware)."""
    return datetime.now(household_zone())


def now_local_naive() -> datetime:
    """The current local wall-clock time without a zone, comparable with the
    naive local datetimes stored on transactions."""
    return now_local().replace(tzinfo=None)


def today() -> date:
    """Today's date in the household's zone."""
    return now_local().date()
