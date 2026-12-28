"""Detection on its own: which charges make a bill."""
import random
from datetime import date, timedelta

import pytest

from app.models.recurring_item import Cadence
from app.services.bills import detect
from app.services.bills.schedule import occurrence

TODAY = date(2026, 6, 15)


def charges(days, amounts, payee="Shop", prefix="t"):
    if isinstance(amounts, int):
        amounts = [amounts] * len(days)
    return [detect.Charge(id=f"{prefix}{i}", day=d, amount_cents=a, payee=payee)
            for i, (d, a) in enumerate(zip(days, amounts, strict=True))]


def back(cadence, count, last=date(2026, 6, 1)):
    return [occurrence(last, cadence, -i) for i in range(count)][::-1]


def found(items, today=TODAY):
    return detect.find_series(items, today)


@pytest.mark.parametrize("cadence,count", [
    (Cadence.WEEKLY, 3), (Cadence.BIWEEKLY, 3), (Cadence.MONTHLY, 3), (Cadence.BIMONTHLY, 3),
    (Cadence.QUARTERLY, 3), (Cadence.SEMI_ANNUAL, 2), (Cadence.ANNUAL, 2),
])
def test_every_cadence(cadence, count):
    days = back(cadence, count)
    (series,) = found(charges(days, 1500))
    assert series.cadence == cadence
    assert (series.amount_cents, series.varies, series.last_date) == (1500, False, days[-1])
    assert series.ids == {f"t{i}" for i in range(count)}
    assert not found(charges(days[-(count - 1):], 1500))


def test_an_annual_bill_is_still_seen_late_in_its_year():
    days = [date(2024, 9, 3), date(2025, 9, 2)]
    (series,) = found(charges(days, [12000, 12900]))
    assert series.cadence == Cadence.ANNUAL
    assert detect.next_expected(series.anchor, series.last_date, series.cadence, TODAY) == date(2026, 9, 2)


def test_month_ends_return_to_the_31st():
    days = [date(2025, 12, 31), date(2026, 1, 31), date(2026, 2, 28)]
    (series,) = found(charges(days, 900), date(2026, 3, 10))
    assert series.cadence == Cadence.MONTHLY
    assert detect.next_expected(series.anchor, series.last_date, series.cadence, date(2026, 3, 10)) == date(2026, 3, 31)


@pytest.mark.parametrize("cadence,jitter", [
    (Cadence.WEEKLY, [0, 1, -1, 0, 1, 0]),
    (Cadence.BIWEEKLY, [0, 2, 0, 1, 0, 0]),
    (Cadence.MONTHLY, [0, 2, -2, 3, 0, 1]),
])
def test_weekends_and_holidays_move_charges_a_little(cadence, jitter):
    days = [d + timedelta(days=j) for d, j in zip(back(cadence, 6), jitter, strict=True)]
    (series,) = found(charges(days, 2000))
    assert series.cadence == cadence


def test_one_missed_or_late_charge_is_tolerated():
    days = back(Cadence.MONTHLY, 8)
    for items in (days[:3] + days[4:], days[:3] + [days[3] + timedelta(days=12)] + days[4:]):
        (series,) = found(charges(items, 2000))
        assert series.cadence == Cadence.MONTHLY


def test_a_price_rise_is_one_bill_not_two():
    days = back(Cadence.MONTHLY, 8)
    (series,) = found(charges(days, [1599] * 6 + [1899] * 2))
    assert (series.amount_cents, series.previous_cents, series.increased_on) == (1899, 1599, days[6])
    assert series.ids == {f"t{i}" for i in range(8)}
    # Too small, or too long ago, to mention.
    (series,) = found(charges(days, [1599] * 6 + [1620] * 2))
    assert series.previous_cents is None
    (series,) = found(charges(back(Cadence.MONTHLY, 12), [1000] * 3 + [1200] * 9))
    assert series.previous_cents is None


def test_amounts_that_vary_moderately_are_one_monthly_bill():
    days = back(Cadence.MONTHLY, 6)
    amounts = [9000, 14000, 13000, 8000, 7000, 11000]
    (series,) = found(charges(days, amounts))
    assert series.varies and series.amount_cents == 10000 and series.previous_cents is None
    assert not found(charges(back(Cadence.WEEKLY, 6), amounts))


@pytest.mark.parametrize("same_day", [True, False])
def test_two_bills_at_one_payee(same_day):
    days = back(Cadence.MONTHLY, 6)
    other = days if same_day else [d + timedelta(days=12) for d in back(Cadence.MONTHLY, 6, date(2026, 5, 1))]
    items = charges(days, 1599) + charges(other, 2299, prefix="u")
    first, second = found(items)
    assert (first.amount_cents, second.amount_cents) == (1599, 2299)
    assert first.cadence == second.cadence == Cadence.MONTHLY
    assert not first.ids & second.ids


def test_a_price_rise_beside_a_second_bill():
    days = back(Cadence.MONTHLY, 8)
    items = charges(days, [1599] * 6 + [1899] * 2) + charges(days, 6500, prefix="u")
    first, second = found(items)
    assert (first.amount_cents, first.previous_cents, len(first.ids)) == (1899, 1599, 8)
    assert second.amount_cents == 6500


def test_a_charge_twice_in_a_day_breaks_nothing():
    days = back(Cadence.MONTHLY, 4)
    items = charges(days, 1000) + charges(days[-1:], 1000, prefix="u")
    (series,) = found(items)
    assert series.cadence == Cadence.MONTHLY and len(series.ids) == 5


@pytest.mark.parametrize("seed", range(40))
def test_groceries_and_coffee_are_not_bills(seed):
    pick = random.Random(seed)  # noqa: S311
    day, days, amounts = date(2025, 3, 1), [], []
    while day < TODAY:
        day += timedelta(days=pick.randint(1, 11))
        days.append(day)
        amounts.append(pick.randint(400, 18000))
    assert not found(charges(days, amounts))
    # The same coffee, at whatever time of the week suits.
    assert not found(charges(days, 475))


def test_weekly_shopping_with_different_totals_is_not_a_bill():
    pick = random.Random(1)  # noqa: S311
    days = back(Cadence.WEEKLY, 30)
    assert not found(charges(days, [pick.randint(6000, 20000) for _ in days]))


def test_stopped_and_next_dates():
    assert not detect.is_stopped(date(2026, 5, 1), Cadence.MONTHLY, TODAY)
    assert detect.is_stopped(date(2026, 4, 1), Cadence.MONTHLY, TODAY)
    # A few days late: today. Long overdue: the following date.
    anchor = date(2026, 5, 12)
    assert detect.next_expected(anchor, anchor, Cadence.MONTHLY, TODAY) == TODAY
    anchor = date(2026, 5, 1)
    assert detect.next_expected(anchor, anchor, Cadence.MONTHLY, TODAY) == date(2026, 7, 1)
