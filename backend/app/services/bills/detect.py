"""Finding recurring charges in a list of charges. Pure: no database, no clock.

A payee is a bill when its charges keep regular dates and either a steady price
or, for monthly and longer, one charge a period that varies only moderately.
Missing a bill is better than inventing one.

Amounts here are positive cents: what a charge cost.
"""
from __future__ import annotations

from collections import Counter
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from itertools import pairwise
from statistics import median

from app.models.recurring_item import Cadence
from app.services.bills.schedule import next_on_or_after

# How far back to read. Everything but an annual bill is judged on the recent
# part; two charges of an annual bill need the longer one.
RECENT_DAYS = 13 * 31 + 21
HISTORY_DAYS = 26 * 31 + 21

PERIOD_DAYS = {
    Cadence.WEEKLY: 7.0,
    Cadence.BIWEEKLY: 14.0,
    Cadence.MONTHLY: 30.44,
    Cadence.BIMONTHLY: 60.9,
    Cadence.QUARTERLY: 91.3,
    Cadence.SEMI_ANNUAL: 182.6,
    Cadence.ANNUAL: 365.25,
}
# Days a charge may move for weekends, holidays and month lengths.
TOLERANCE = {
    Cadence.WEEKLY: 2,
    Cadence.BIWEEKLY: 2,
    Cadence.MONTHLY: 5,
    Cadence.BIMONTHLY: 7,
    Cadence.QUARTERLY: 10,
    Cadence.SEMI_ANNUAL: 14,
    Cadence.ANNUAL: 20,
}
_MIN_CHARGES = {Cadence.SEMI_ANNUAL: 2, Cadence.ANNUAL: 2}
# With only two charges, how far apart their amounts may be.
_PAIR_SPREAD = {Cadence.SEMI_ANNUAL: 0.05, Cadence.ANNUAL: 0.10}
# Charges whose amounts may belong to one bill, when a payee has several.
_CLUSTER_GAP = 0.08
_CLUSTER_GAP_CENTS = 100
# A later price may continue an earlier one up to this ratio.
_SAME_BILL_RATIO = 1.5
# How much of a payee's charges its bills must explain before it is split up.
_MIN_COVERAGE = 0.75
_INCREASE_WINDOW_DAYS = 183


@dataclass(frozen=True)
class Charge:
    id: str
    day: date
    amount_cents: int
    payee: str
    category_id: str | None = None
    category_slug: str | None = None


@dataclass(frozen=True)
class Series:
    """The charges of one bill, and what they say about it."""

    cadence: Cadence
    name: str
    amount_cents: int
    varies: bool
    previous_cents: int | None
    increased_on: date | None
    last_date: date
    # A date the schedule is counted from.
    anchor: date
    category_id: str | None
    category_slug: str | None
    ids: frozenset[str]


def is_stopped(last: date, cadence: Cadence, today: date) -> bool:
    """No charge for about one and a half intervals and a week of grace."""
    return (today - last).days > PERIOD_DAYS[cadence] * 1.5 + 7


def next_expected(anchor: date, last: date, cadence: Cadence, today: date) -> date:
    """The date after the last charge, never before today: a charge a few days
    late is expected today, one long overdue on the following date."""
    expected = next_on_or_after(anchor, cadence, last + timedelta(days=int(PERIOD_DAYS[cadence] // 2)))
    if expected >= today:
        return expected
    if (today - expected).days <= TOLERANCE[cadence] + 2:
        return today
    return next_on_or_after(anchor, cadence, today)


def _near(a: int, b: int, share: float, cents: int = 50) -> bool:
    return abs(a - b) <= max(cents, share * max(a, b))


def _by_day(charges: Sequence[Charge]) -> list[tuple[date, int]] | None:
    """One ``(day, amount)`` a day, in order. None when a day holds different
    amounts: that is more than one bill, or not a bill."""
    days: dict[date, int] = {}
    for charge in sorted(charges, key=lambda c: (c.day, c.amount_cents, c.id)):
        first = days.setdefault(charge.day, charge.amount_cents)
        if not _near(first, charge.amount_cents, 0.05):
            return None
    return list(days.items())


def _regularity(gaps: Sequence[int], cadence: Cadence) -> tuple[int, int] | None:
    """``(on time, missed or late)``, or None when the dates aren't regular."""
    period, slack = PERIOD_DAYS[cadence], TOLERANCE[cadence]
    on = odd = i = 0
    while i < len(gaps):
        gap = gaps[i]
        if abs(gap - period) <= slack:
            on += 1
        elif abs(gap - 2 * period) <= slack * 1.5:
            odd += 1
        elif (
            i + 1 < len(gaps)
            and abs(gap + gaps[i + 1] - 2 * period) <= slack * 1.5
            and all(0.5 * period <= g <= 1.5 * period for g in (gap, gaps[i + 1]))
        ):
            odd += 1
            i += 1
        else:
            return None
        i += 1
    if odd and (odd > 1 + len(gaps) // 12 or on < 2):
        return None
    return on, odd


def _steady(amounts: Sequence[int]) -> bool:
    """One price, or a few that each held: a price that changed now and then."""
    runs: list[list[int]] = []
    for amount in amounts:
        if runs and _near(runs[-1][0], amount, 0.05):
            runs[-1].append(amount)
        else:
            runs.append([amount])
    if len(runs) == 1:
        return True
    return len(runs) <= 3 and all(len(r) >= 2 for r in runs[1:-1]) and max(map(len, runs)) >= 2


def _moderate(amounts: Sequence[int]) -> bool:
    middle = median(amounts)
    return all(0.5 * middle <= a <= 2 * middle for a in amounts)


def _fit(charges: Sequence[Charge], cadences: Iterable[Cadence]) -> tuple[Cadence, bool] | None:
    """``(cadence, amount varies)`` when these charges are one regular bill."""
    days = _by_day(charges)
    if days is None or len(days) < 2:
        return None
    gaps = [(b[0] - a[0]).days for a, b in pairwise(days)]
    amounts = [amount for _, amount in days]
    best: tuple[tuple[int, int], Cadence, bool] | None = None
    for cadence in cadences:
        if len(days) < _MIN_CHARGES.get(cadence, 3):
            continue
        counted = _regularity(gaps, cadence)
        if counted is None:
            continue
        on, odd = counted
        if cadence in _PAIR_SPREAD and len(days) == 2:
            if odd or not _near(amounts[0], amounts[1], _PAIR_SPREAD[cadence], 0):
                continue
            varies = False
        elif _steady(amounts):
            varies = False
        elif (
            PERIOD_DAYS[cadence] > 28
            and cadence not in _PAIR_SPREAD
            and _moderate(amounts)
            and (not odd or len(days) >= 6)
        ):
            varies = True
        else:
            continue
        score = (on, -odd)
        if best is None or score > best[0]:
            best = (score, cadence, varies)
    return (best[1], best[2]) if best else None


def _price_change(days: Sequence[tuple[date, int]], today: date) -> tuple[int, date] | None:
    """``(previous price, first charge at the new one)`` after a recent rise."""
    latest = days[-1][1]
    start = len(days) - 1
    while start and _near(days[start - 1][1], latest, 0.02, 49):
        start -= 1
    if start < 2:
        return None
    previous = days[start - 1][1]
    if not _near(days[start - 2][1], previous, 0.02, 49):
        return None
    since = days[start][0]
    if latest - previous < max(50, 0.02 * previous) or (today - since).days > _INCREASE_WINDOW_DAYS:
        return None
    return previous, since


def _anchor(days: Sequence[tuple[date, int]], cadence: Cadence) -> date:
    """The last charge, or for monthly and longer the recent one on the usual
    day of the month, so one late charge (or February) doesn't move the bill."""
    last = days[-1][0]
    if PERIOD_DAYS[cadence] < 28 or cadence in _PAIR_SPREAD:
        return last
    recent = [day for day, _ in days[-6:]]
    day_of_month, count = max(Counter(d.day for d in recent).items(), key=lambda item: (item[1], item[0]))
    if count < 2:
        return last
    return next(d for d in reversed(recent) if d.day == day_of_month)


def describe(charges: Sequence[Charge], cadence: Cadence, varies: bool, today: date) -> Series:
    ordered = sorted(charges, key=lambda c: (c.day, c.amount_cents, c.id))
    days = list({c.day: c.amount_cents for c in ordered}.items())
    change = None if varies else _price_change(days, today)
    categories = Counter(c.category_id for c in ordered[-6:] if c.category_id)
    category_id = max(categories.items(), key=lambda item: (item[1], item[0]))[0] if categories else None
    return Series(
        cadence=cadence,
        name=ordered[-1].payee,
        amount_cents=round(median(a for _, a in days[-6:])) if varies else days[-1][1],
        varies=varies,
        previous_cents=change[0] if change else None,
        increased_on=change[1] if change else None,
        last_date=days[-1][0],
        anchor=_anchor(days, cadence),
        category_id=category_id,
        category_slug=next((c.category_slug for c in ordered if category_id and c.category_id == category_id), None),
        ids=frozenset(c.id for c in ordered),
    )


def _evaluate(charges: Sequence[Charge], today: date) -> Series | None:
    since = today - timedelta(days=RECENT_DAYS)
    recent = [c for c in charges if c.day >= since]
    found = _fit(recent, [c for c in Cadence if c != Cadence.ANNUAL])
    if found:
        return describe(recent, *found, today)
    found = _fit(charges, [Cadence.ANNUAL])
    return describe(charges, *found, today) if found else None


def _lanes(charges: Sequence[Charge]) -> list[list[Charge]]:
    """Charges split by amount. Clusters that follow one another in time are
    the same bill at a new price, so they are joined again."""
    clusters: list[list[Charge]] = []
    previous = None
    for charge in sorted(charges, key=lambda c: (c.amount_cents, c.day, c.id)):
        if previous is None or not _near(previous, charge.amount_cents, _CLUSTER_GAP, _CLUSTER_GAP_CENTS):
            clusters.append([])
        clusters[-1].append(charge)
        previous = charge.amount_cents

    lanes: list[list[Charge]] = []
    for cluster in sorted(clusters, key=lambda c: (min(x.day for x in c), c[0].amount_cents)):
        cluster = sorted(cluster, key=lambda c: (c.day, c.id))
        price = cluster[0].amount_cents
        continued = [
            lane for lane in lanes
            if lane[-1].day < cluster[0].day
            and (cluster[0].day - lane[-1].day).days <= 100
            and max(price, lane[-1].amount_cents) <= _SAME_BILL_RATIO * min(price, lane[-1].amount_cents)
        ]
        if continued:
            min(continued, key=lambda lane: abs(lane[-1].amount_cents - price)).extend(cluster)
        else:
            lanes.append(cluster)
    return lanes


def find_series(charges: Sequence[Charge], today: date) -> list[Series]:
    """The bills among one payee's charges on one account, cheapest first."""
    if len(charges) < 2:
        return []
    whole = _evaluate(charges, today)
    if whole is not None:
        return [whole]
    lanes = _lanes(charges)
    if len(lanes) < 2:
        return []
    accepted = [(series, len(lane)) for lane in lanes if (series := _evaluate(lane, today)) is not None]
    if sum(size for _, size in accepted) < _MIN_COVERAGE * len(charges):
        return []
    return sorted((series for series, _ in accepted), key=lambda s: (s.amount_cents, s.anchor, min(s.ids)))
