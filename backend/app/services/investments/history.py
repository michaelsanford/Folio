"""What an account held on past dates, rebuilt from its records.

Folio stores positions as they are today (lots, uninvested cash) and a list of
activities, not a history. A return needs the account's value on the first day
of its period and just before every contribution or withdrawal, so those are
rebuilt from:

* **Securities**: the lots bought by that date, less the sales by then.
* **Cash**: money in and out, sale proceeds, dividends and fees, less what the
  lots cost. That is what a contribution is between arriving and being invested.

A purchase the recorded cash doesn't cover was paid for with money nobody
recorded, so the shortfall counts as a contribution made that day (*implied*).
Everything on one day nets first, and only the part missing is added.

Otherwise the records must add up. Money that was never spent, a contribution
dated just after the purchase it probably paid for (counting both would count
it twice), a position from a holdings import (dated the export day, whenever it
was bought), a sale without its date or a missing price all mean the value on
some date is unknown, and then the return is None, never a guess. Proceeds of a
sale are never taken as withdrawn: they may as well be waiting to be reinvested.
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal
from typing import Protocol

from app.core import clock
from app.core.money import round_half_up_cents
from app.models.investment import (
    AssetClass,
    Holding,
    InvestmentActivity,
    InvestmentActivityType,
    Lot,
    QuoteSource,
)

# How far the records may disagree, as a share of the money involved: rounding.
_ROUNDING = Decimal("0.001")
# Contributed money no purchase used and no cash position shows is taken as
# still in the account up to this share; more means a record is missing.
_SPARE_CASH = Decimal("0.02")
# A lot whose cost is further than this from that day's price was not bought then.
_COST_VS_PRICE = Decimal("0.05")
# A contribution left unspent this soon after an unfunded purchase may be the
# money that paid for it, recorded late.
_LATE_CONTRIBUTION = timedelta(days=10)


class DatedPrice(Protocol):
    @property
    def price(self) -> Decimal:
        """Per unit, in its own currency."""

    @property
    def source(self) -> str:
        """A ``QuoteSource`` value."""

    @property
    def foreign(self) -> bool:
        """Not in the account's currency."""


class Valuer(Protocol):
    """What the history needs to price a position (``performance.PositionValuer``)."""

    def quote_dated(self, security_id: str, day: date) -> DatedPrice | None:
        """The price recorded for that very day, if there is one."""

    def units_value_cents(self, security_id: str, quantity: Decimal, as_of: date) -> int | None:
        """What the units were worth; None without a price or a rate."""


@dataclass
class _Cash:
    """The account's cash over a stretch of time, as the records tell it."""

    opening: int
    # Cash before and after each day that moved it.
    days: dict[date, tuple[int, int]] = field(default_factory=dict)
    # Contributions nobody recorded: what purchases were short of, per day.
    implied: dict[date, int] = field(default_factory=dict)
    # Whether all this agrees with the cash there is.
    adds_up: bool = True
    # The last contribution that may have paid for an earlier purchase.
    unclear_until: date = date.min

    def before(self, day: date) -> int:
        """Cash just before anything that happened on ``day``."""
        if day in self.days:
            return self.days[day][0]
        return self.at_end_of(day)

    def at_end_of(self, day: date) -> int:
        earlier = [d for d in self.days if d <= day]
        return self.days[max(earlier)][1] if earlier else self.opening

    @property
    def closing(self) -> int:
        return self.at_end_of(date.max)


class AccountHistory:
    """The value of one account on past dates, up to ``end``."""

    def __init__(
        self,
        holdings: list[Holding],
        activities: list[InvestmentActivity],
        end: date,
        end_value_cents: int,
        valuer: Valuer,
        closed: Mapping[str, Decimal] | None = None,
    ) -> None:
        """``closed``: for a past ``end``, what sales had taken from each lot by then."""
        self._closed = closed or {}
        self._end = end
        self._end_value = end_value_cents
        self._valuer = valuer
        self._holdings = [h for h in holdings if not _is_cash(h)]
        cash = [h for h in holdings if _is_cash(h)]
        self._cash_ids = {h.security_id for h in cash}
        self._cash_lots = [lot for h in cash for lot in h.lots if lot.trade_date <= end]
        self._recorded_cash = round_half_up_cents(
            sum((_open(lot) for lot in self._cash_lots), Decimal(0)) * 100
        )
        # A lot dated later is already in today's value, but not in the past.
        self._complete = end < clock.today() or all(lot.trade_date <= end for h in self._holdings for lot in h.lots)
        self._lots = {h.id: [lot for lot in h.lots if lot.trade_date <= end] for h in self._holdings}

        self._flows: dict[date, int] = defaultdict(int)
        # Everything that moved cash, external flows included.
        self._cash_moves: dict[date, int] = defaultdict(int)
        # The purchases among them, as positive amounts.
        self._purchases: dict[date, int] = defaultdict(int)
        # (day, units, taken out of the lots)
        self._sales: dict[str, list[tuple[date, Decimal, bool]]] = defaultdict(list)
        self._known_from = date.min
        self._read(activities)

        involved = max(abs(end_value_cents), sum(abs(c) for c in self._flows.values()))
        self._rounding = max(100, int(involved * _ROUNDING))
        self._spare = max(self._rounding, int(involved * _SPARE_CASH))
        self._first = min(self._cash_moves, default=None)
        self._from_the_start = self._cash_history(None)
        self._runs: dict[date, _Cash] = {}

    # ------------------------------------------------------------ reading records

    def _read(self, activities: list[InvestmentActivity]) -> None:
        held = {h.security_id for h in self._holdings}
        bought: dict[str, list[tuple[date, Decimal]]] = defaultdict(list)
        for a in activities:
            if a.security_id in self._cash_ids and a.type in (InvestmentActivityType.BUY, InvestmentActivityType.SELL):
                continue  # cash for cash
            if a.type.is_external_flow:
                self._flows[a.trade_date] += a.amount_cents
            elif a.security_id is not None and a.security_id not in held and a.security_id not in self._cash_ids:
                # Held then and gone now: nothing says how much there was.
                self._known_only_from(a.trade_date)
            quantity = abs(Decimal(a.quantity or 0))
            if a.type == InvestmentActivityType.SELL:
                self._sales[a.security_id].append((a.trade_date, quantity, bool(a.reduces_holding)))
            if a.type == InvestmentActivityType.BUY and a.security_id in held:
                bought[a.security_id].append((a.trade_date, quantity))
                continue  # its lot says what it cost
            self._cash_moves[a.trade_date] += a.amount_cents - a.fee_cents
            if a.type == InvestmentActivityType.BUY:
                self._purchases[a.trade_date] += a.fee_cents - a.amount_cents

        for h in self._holdings:
            lots = self._lots[h.id]
            for lot in lots:
                cost = lot.cost_basis_cents + lot.fee_cents
                self._cash_moves[lot.trade_date] -= cost
                self._purchases[lot.trade_date] += cost
                if self._is_snapshot(h, lot):
                    self._known_only_from(lot.trade_date)
            self._check_sales(h, lots)
            total = Decimal(0)
            for day, quantity in bought[h.security_id]:
                total += quantity
                if total > sum(Decimal(lot.quantity) for lot in lots if lot.trade_date <= day):
                    # The purchase is older than the lots, so they were replaced since.
                    self._known_only_from(max((lot.trade_date for lot in lots), default=self._end))

    def _known_only_from(self, day: date) -> None:
        self._known_from = max(self._known_from, day)

    def _check_sales(self, holding: Holding, lots: list[Lot]) -> None:
        sales = self._sales.get(holding.security_id, [])
        closed = sum((Decimal(self._closed.get(lot.id, lot.closed_quantity)) for lot in lots), Decimal(0))
        applied = [s for s in sales if s[2]]
        recorded = [s for s in sales if not s[2]]
        # Sales taken out of the lots are exact; the rest must explain what else is closed.
        unexplained = closed - sum((q for _, q, _ in applied), Decimal(0))
        if unexplained == sum((q for _, q, _ in recorded), Decimal(0)):
            return
        if unexplained:
            self._complete = False  # sold, but not when or for how much
        else:
            # The lots were rewritten to what was left after the sale.
            self._known_only_from(max(day for day, _, _ in recorded))
        self._sales[holding.security_id] = applied

    def _is_snapshot(self, holding: Holding, lot: Lot) -> bool:
        if lot.is_snapshot is not None:
            return lot.is_snapshot
        # Lots from before that was recorded: an import also stored its price
        # for the day, and book cost is rarely that day's price.
        quote = self._valuer.quote_dated(holding.security_id, lot.trade_date)
        if quote is None or quote.foreign:
            return False
        if quote.source == QuoteSource.IMPORT.value:
            return True
        value = quote.price * Decimal(lot.quantity) * 100
        return abs(value - lot.cost_basis_cents) > lot.cost_basis_cents * _COST_VS_PRICE

    def _cash_history(self, start: date | None) -> _Cash:
        """Follow the cash day by day.

        From the first record (``start`` None) the account begins empty. From a
        later day it begins with the recorded cash, if that was already there:
        that balance is all we know, so a purchase it can't cover leaves it as
        it was.
        """
        # Cash moved by an activity after ``start`` wasn't there yet.
        moved_since = [lot for lot in self._cash_lots if lot.activity_id and start and lot.trade_date > start]
        opening = 0
        if start is not None:
            opening = self._recorded_cash - round_half_up_cents(
                sum((_open(lot) for lot in moved_since), Decimal(0)) * 100
            )
        run = _Cash(opening)
        # Before then some purchases are missing or misdated, so what looks
        # like a shortfall may not be one.
        may_imply = self._known_from <= (start or date.min)
        if start is not None:
            earlier = self._from_the_start
            run.adds_up = start >= earlier.unclear_until and all(
                lot.activity_id or lot.trade_date <= start for lot in self._cash_lots
            )
            # Money recorded earlier and not spent yet could pay for a purchase.
            may_imply = may_imply and earlier.at_end_of(start) - opening <= self._spare
        # Recorded contributions may be off by rounding; without any, every
        # purchase is short of exactly what it cost.
        slack = self._rounding if self._flows else 0

        cash = opening
        for day in sorted(d for d in self._cash_moves if start is None or d > start):
            before, cash = cash, cash + self._cash_moves[day]
            if cash < -slack:
                if not may_imply or -cash > self._purchases[day] + self._rounding:
                    run.adds_up = False
                run.implied[day] = opening - cash
                cash = opening
            elif self._may_be_late(day, cash - opening, run.implied):
                run.adds_up = False
                run.unclear_until = day
            run.days[day] = (before, cash)

        if self._cash_lots:
            run.adds_up = run.adds_up and abs(cash - self._recorded_cash) <= self._rounding
        else:
            run.adds_up = run.adds_up and cash <= self._spare
        return run

    def _may_be_late(self, day: date, unspent: int, implied: dict[date, int]) -> bool:
        """Whether a contribution on ``day`` may have paid for a purchase just
        before it, already counted as funded."""
        recent = sum(cents for d, cents in implied.items() if day - d <= _LATE_CONTRIBUTION)
        left = min(self._flows.get(day, 0), unspent)
        return recent > 0 and left > max(self._rounding, int(recent * _SPARE_CASH))

    def _cash_from(self, start: date) -> _Cash:
        """The cash history that covers a period from ``start``."""
        if self._from_the_start.adds_up:
            return self._from_the_start
        if start not in self._runs:
            self._runs[start] = self._cash_history(start)
        return self._runs[start]

    # --------------------------------------------------------------- past values

    def _securities(self, day: date, *, before: bool) -> int | None:
        """Securities at the prices of ``day``, held before anything that
        happened that day, or at its end."""
        if day < self._known_from or (before and day == self._known_from):
            return None
        total = 0
        for h in self._holdings:
            lots = [lot for lot in self._lots[h.id] if lot.trade_date < day or (not before and lot.trade_date == day)]
            units = sum((Decimal(lot.quantity) for lot in lots), Decimal(0))
            quantity = units - sum(
                (q for d, q, _ in self._sales.get(h.security_id, ()) if d < day or (not before and d == day)),
                Decimal(0),
            )
            if quantity < 0:
                return None
            if quantity == 0:
                continue
            value = self._valuer.units_value_cents(h.security_id, quantity, day)
            if value is None:
                priced_later = self._valuer.units_value_cents(h.security_id, quantity, self._end) is not None
                if priced_later and any(lot.trade_date != day for lot in lots):
                    return None
                # Never priced (so at cost on every date), or bought that very day.
                cost = sum(lot.cost_basis_cents + lot.fee_cents for lot in lots)
                value = round_half_up_cents(cost * quantity / units)
            total += value
        return total

    def _opening(self, start: date) -> tuple[int, _Cash] | None:
        """(value at the end of ``start``, the cash history around it), or None if unknown."""
        if not self._complete or self._end < self._known_from:
            return None
        cash = self._cash_from(start)
        if not cash.adds_up:
            return None
        if self._first is None or start < self._first:
            # Nothing yet (or, with no records at all, only the recorded cash).
            return cash.opening, cash
        securities = self._securities(start, before=False)
        return None if securities is None else (securities + cash.at_end_of(start), cash)

    def value_on(self, day: date) -> int | None:
        """What the account was worth at the end of ``day``, or None if the records don't say."""
        opened = self._opening(day)
        return None if opened is None else opened[0]

    def begins_after(self, day: date) -> bool:
        """Whether every record of the account is later than ``day``."""
        return self._first is not None and day < self._first

    def _closing(self, cash: _Cash) -> int:
        """The account's value, plus spare cash it has but doesn't list."""
        return self._end_value if self._cash_lots else self._end_value + max(cash.closing, 0)

    def _flows_after(self, start: date, cash: _Cash) -> list[tuple[date, int]]:
        """Money in (positive) and out, recorded or implied, by day."""
        days = sorted(d for d in self._flows.keys() | cash.implied.keys() if d > start)
        return [(d, self._flows.get(d, 0) + cash.implied.get(d, 0)) for d in days]

    # ------------------------------------------------------------------ returns

    def implied_contributions_cents(self, start: date) -> int:
        """Purchases after ``start`` counted as money put in, since no recorded money covers them."""
        return sum(cents for day, cents in self._cash_from(start).implied.items() if day > start)

    def cash_flows(self, start: date) -> list[tuple[date, float]] | None:
        """The investor's side of the period for XIRR: the opening value and
        contributions paid in, withdrawals and the closing value received."""
        opened = self._opening(start)
        if opened is None:
            return None
        opening, cash = opened
        flows = [(start, -opening / 100.0)] if opening else []
        flows += [(day, -cents / 100.0) for day, cents in self._flows_after(start, cash)]
        closing = self._closing(cash)
        if closing:
            flows.append((self._end, closing / 100.0))
        return flows

    def time_weighted_return(self, start: date) -> float | None:
        """Chain sub-period returns across every external cash flow.

        Each contribution or withdrawal ends a sub-period, measured on the
        value just *before* the money moved; the next one starts from that
        value plus the flow. Deposit timing cancels out, which is exactly what
        distinguishes this from XIRR.
        """
        opened = self._opening(start)
        if opened is None:
            return None
        base, cash = opened
        growth = 1.0
        invested = base > 0
        for day, flow in self._flows_after(start, cash):
            if day == self._first:
                value = 0
            else:
                securities = self._securities(day, before=True)
                if securities is None:
                    return None
                value = securities + cash.before(day)
            if base > 0:
                growth *= value / base
            base = value + flow
            invested = invested or base > 0
        if base > 0:
            growth *= self._closing(cash) / base
        return growth - 1.0 if invested else None


def _is_cash(holding: Holding) -> bool:
    return holding.security is not None and holding.security.asset_class == AssetClass.CASH


def _open(lot: Lot) -> Decimal:
    return Decimal(lot.quantity) - Decimal(lot.closed_quantity)
