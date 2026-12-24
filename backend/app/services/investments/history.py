"""What an account held on past dates, rebuilt from its records.

Folio stores positions as they are today (lots, uninvested cash) and a list of
activities, not a history. A return needs the account's value on the first day
of its period and just before every contribution or withdrawal, so those are
rebuilt from:

* **Securities**: the lots bought by that date, less the sales by then.
* **Cash**: money in and out, sale proceeds, dividends and fees, less what the
  lots cost. That is what a contribution is between arriving and being invested.

The records must add up for this to be true. Purchases nobody funded, money
that was never spent, a position from a holdings import (dated the export day,
whenever it was bought), a sale without its date or a missing price all mean
the value on some date is unknown, and then the return is None, never a guess.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import TYPE_CHECKING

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

if TYPE_CHECKING:
    from app.services.investments.performance import PositionValuer

# How far the records may disagree, as a share of the money involved: rounding.
_ROUNDING = Decimal("0.001")
# Contributed money no purchase used and no cash position shows is taken as
# still in the account up to this share; more means a record is missing.
_SPARE_CASH = Decimal("0.02")
# A lot whose cost is further than this from that day's price was not bought then.
_COST_VS_PRICE = Decimal("0.05")


class AccountHistory:
    """The value of one account on past dates, up to ``end``."""

    def __init__(
        self,
        holdings: list[Holding],
        activities: list[InvestmentActivity],
        end: date,
        end_value_cents: int,
        valuer: PositionValuer,
    ) -> None:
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
        self._sales: dict[str, list[tuple[date, Decimal]]] = defaultdict(list)
        self._known_from = date.min
        self._read(activities)

        involved = max(abs(end_value_cents), sum(abs(c) for c in self._flows.values()))
        self._rounding = max(100, int(involved * _ROUNDING))
        self._spare = max(self._rounding, int(involved * _SPARE_CASH))
        self._first = min(self._cash_moves, default=None)
        self._from_the_start = self._cash_history(None)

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
                self._sales[a.security_id].append((a.trade_date, quantity))
            if a.type == InvestmentActivityType.BUY and a.security_id in held:
                bought[a.security_id].append((a.trade_date, quantity))
                continue  # its lot says what it cost
            self._cash_moves[a.trade_date] += a.amount_cents - a.fee_cents

        for h in self._holdings:
            lots = self._lots[h.id]
            for lot in lots:
                self._cash_moves[lot.trade_date] -= lot.cost_basis_cents + lot.fee_cents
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
        closed = sum((Decimal(lot.closed_quantity) for lot in lots), Decimal(0))
        if closed == sum((q for _, q in sales), Decimal(0)):
            return
        if closed:
            self._complete = False  # sold, but not when or for how much
        else:
            # The lots were rewritten to what was left after the sale.
            self._known_only_from(max(day for day, _ in sales))
        self._sales.pop(holding.security_id, None)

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

    def _cash_history(self, start: date | None) -> dict[date, tuple[int, int]] | None:
        """Cash before and after each day that moved it, or None if the records
        don't add up to the cash there is.

        From the first record (``start`` None) the account begins empty. From a
        later day it begins with the recorded cash, if that was already there.
        """
        if start is None:
            cash = 0
        elif any(lot.trade_date > start for lot in self._cash_lots):
            return None
        else:
            cash = self._recorded_cash
        days: dict[date, tuple[int, int]] = {}
        for day in sorted(d for d in self._cash_moves if start is None or d > start):
            before, cash = cash, cash + self._cash_moves[day]
            if cash < -self._rounding:
                return None  # bought with money from nowhere
            days[day] = (before, cash)
        if self._cash_lots:
            return days if abs(cash - self._recorded_cash) <= self._rounding else None
        return days if cash <= self._spare else None

    # --------------------------------------------------------------- past values

    def _cash_before(self, days: dict[date, tuple[int, int]], day: date, opening: int) -> int:
        earlier = [d for d in days if d < day]
        return days[max(earlier)][1] if earlier else opening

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
                (q for d, q in self._sales.get(h.security_id, ()) if d < day or (not before and d == day)),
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

    def _opening(self, start: date) -> tuple[int, dict[date, tuple[int, int]], int] | None:
        """(value at the end of ``start``, cash history after it, cash then), or None if unknown."""
        if not self._complete or self._end < self._known_from:
            return None
        days, opening_cash = self._from_the_start, 0
        if days is None:
            days, opening_cash = self._cash_history(start), self._recorded_cash
            if days is None:
                return None
        if self._first is None or start < self._first:
            # Nothing yet (or, with no records at all, only the recorded cash).
            return opening_cash, days, opening_cash
        securities = self._securities(start, before=False)
        if securities is None:
            return None
        cash = max((d for d in days if d <= start), default=None)
        return securities + (days[cash][1] if cash else opening_cash), days, opening_cash

    def _closing(self, days: dict[date, tuple[int, int]], opening_cash: int) -> int:
        """The account's value, plus spare cash it has but doesn't list."""
        if self._cash_lots:
            return self._end_value
        cash = days[max(days)][1] if days else opening_cash
        return self._end_value + max(cash, 0)

    # ------------------------------------------------------------------ returns

    def cash_flows(self, start: date) -> list[tuple[date, float]] | None:
        """The investor's side of the period for XIRR: the opening value and
        contributions paid in, withdrawals and the closing value received."""
        opened = self._opening(start)
        if opened is None:
            return None
        opening, days, opening_cash = opened
        flows = [(start, -opening / 100.0)] if opening else []
        flows += [(d, -self._flows[d] / 100.0) for d in sorted(self._flows) if d > start]
        closing = self._closing(days, opening_cash)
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
        base, days, opening_cash = opened
        growth = 1.0
        invested = base > 0
        for day in sorted(d for d in self._flows if d > start):
            if day == self._first:
                value = 0
            else:
                securities = self._securities(day, before=True)
                if securities is None:
                    return None
                value = securities + self._cash_before(days, day, opening_cash)
            if base > 0:
                growth *= value / base
            base = value + self._flows[day]
            invested = invested or base > 0
        if base > 0:
            growth *= self._closing(days, opening_cash) / base
        return growth - 1.0 if invested else None


def _is_cash(holding: Holding) -> bool:
    return holding.security is not None and holding.security.asset_class == AssetClass.CASH


def _open(lot: Lot) -> Decimal:
    return Decimal(lot.quantity) - Decimal(lot.closed_quantity)
