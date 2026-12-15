"""Term loans paid at every customary Canadian cadence.

Monthly, semi-monthly, bi-weekly and weekly payments amortize the same loan
over the same term. Accelerated bi-weekly and weekly payments are the monthly
payment halved or quartered, which adds one monthly payment a year and pays
the loan off years early.
"""
from datetime import date, datetime

import pytest

from app.models.account import Account, AccountType, LoanCompounding, PaymentFrequency
from app.services.loans.amortization import (
    PAYMENTS_PER_YEAR,
    calculate_monthly_payment,
    calculate_payment,
    generate_amortization_schedule,
    monthly_periodic_rate,
    payment_count,
    payment_date,
    periodic_rate,
    step_payment_date,
    suggest_loan_split,
)

F = PaymentFrequency
SEMI = LoanCompounding.SEMI_ANNUAL


def _mortgage(frequency: PaymentFrequency | None, **extra) -> Account:
    fields = dict(
        id=f"m-{frequency.value if frequency else 'none'}",
        name="Home",
        type=AccountType.MORTGAGE,
        current_balance=500_000.0,
        loan_original_principal=500_000.0,
        interest_rate=5.0,
        loan_term_months=300,
        compounding=SEMI,
        payment_frequency=frequency,
        loan_origination_date=datetime(2026, 1, 1),
    )
    fields.update(extra)
    return Account(**fields)


def test_every_frequency_has_a_payment_count():
    assert set(PAYMENTS_PER_YEAR) == set(PaymentFrequency)


@pytest.mark.parametrize(
    ("frequency", "expected"),
    [(F.MONTHLY, 300), (F.SEMI_MONTHLY, 600), (F.BIWEEKLY, 650), (F.WEEKLY, 1300)],
)
def test_payment_count_over_25_years(frequency, expected):
    assert payment_count(300, frequency) == expected


def test_periodic_rates_compound_to_the_same_effective_annual_rate():
    effective = (1 + monthly_periodic_rate(5.0, SEMI)) ** 12
    for per_year in (24, 26, 52):
        assert (1 + periodic_rate(5.0, SEMI, per_year)) ** per_year == pytest.approx(effective)
    us_effective = (1 + monthly_periodic_rate(6.0, LoanCompounding.MONTHLY)) ** 12
    assert (1 + periodic_rate(6.0, LoanCompounding.MONTHLY, 26)) ** 26 == pytest.approx(us_effective)


def test_monthly_frequency_matches_the_monthly_formula():
    assert calculate_payment(500_000.0, 5.0, 300, SEMI, F.MONTHLY) == calculate_monthly_payment(
        500_000.0, 5.0, 300, SEMI
    )


def test_accelerated_payments_split_the_monthly_payment():
    monthly = calculate_monthly_payment(500_000.0, 5.0, 300, SEMI)
    assert monthly == 2908.02
    # Split half-up to the cent: 2908.02 / 4 = 727.005 -> 727.01. Float round()
    # gave 727.00 because 727.005 has no exact binary representation.
    assert calculate_payment(500_000.0, 5.0, 300, SEMI, F.ACCELERATED_BIWEEKLY) == 1454.01
    assert calculate_payment(500_000.0, 5.0, 300, SEMI, F.ACCELERATED_WEEKLY) == 727.01


def test_regular_biweekly_costs_about_the_same_per_year_as_monthly():
    monthly = calculate_payment(500_000.0, 5.0, 300, SEMI, F.MONTHLY)
    biweekly = calculate_payment(500_000.0, 5.0, 300, SEMI, F.BIWEEKLY)
    # Slightly less a year: each payment reaches principal sooner.
    assert biweekly * 26 < monthly * 12
    assert biweekly * 26 == pytest.approx(monthly * 12, rel=0.01)


@pytest.mark.parametrize("frequency", [F.MONTHLY, F.SEMI_MONTHLY, F.BIWEEKLY, F.WEEKLY])
def test_regular_frequencies_pay_off_over_the_full_term(frequency):
    schedule = generate_amortization_schedule(_mortgage(frequency))
    assert len(schedule.schedule) == payment_count(300, frequency)
    assert schedule.schedule[-1].remaining_balance == 0
    # The last payment only mops up rounding.
    assert schedule.schedule[-1].payment == pytest.approx(schedule.payment, abs=5.0)
    assert schedule.payment_frequency == frequency.value
    assert schedule.payments_per_year == PAYMENTS_PER_YEAR[frequency]


@pytest.mark.parametrize("frequency", [F.ACCELERATED_BIWEEKLY, F.ACCELERATED_WEEKLY])
def test_accelerated_frequencies_pay_off_years_early_and_save_interest(frequency):
    monthly = generate_amortization_schedule(_mortgage(F.MONTHLY))
    fast = generate_amortization_schedule(_mortgage(frequency))
    assert fast.schedule[-1].remaining_balance == 0
    payoff = datetime.strptime(fast.payoff_date, "%Y-%m-%d")
    monthly_payoff = datetime.strptime(monthly.payoff_date, "%Y-%m-%d")
    assert (monthly_payoff - payoff).days > 3 * 365
    assert monthly.total_interest - fast.total_interest > 50_000


def test_unset_frequency_is_monthly():
    unset = generate_amortization_schedule(_mortgage(None))
    monthly = generate_amortization_schedule(_mortgage(F.MONTHLY))
    assert unset.payment_frequency == "MONTHLY"
    assert unset.total_interest == monthly.total_interest
    assert len(unset.schedule) == 300


def test_stored_payment_is_per_payment():
    schedule = generate_amortization_schedule(_mortgage(F.BIWEEKLY, monthly_payment=1400.0, escrow_payment=200.0))
    assert schedule.payment == 1400.0
    assert schedule.schedule[0].payment == 1400.0
    assert schedule.schedule[0].total_payment == 1600.0
    assert schedule.monthly_payment == round(1400.0 * 26 / 12, 2)


@pytest.mark.parametrize(
    ("frequency", "first", "second", "third"),
    [
        (F.MONTHLY, "2026-02-01", "2026-03-01", "2026-04-01"),
        (F.SEMI_MONTHLY, "2026-01-16", "2026-02-01", "2026-02-16"),
        (F.BIWEEKLY, "2026-01-15", "2026-01-29", "2026-02-12"),
        (F.ACCELERATED_BIWEEKLY, "2026-01-15", "2026-01-29", "2026-02-12"),
        (F.WEEKLY, "2026-01-08", "2026-01-15", "2026-01-22"),
        (F.ACCELERATED_WEEKLY, "2026-01-08", "2026-01-15", "2026-01-22"),
    ],
)
def test_payment_dates(frequency, first, second, third):
    start = datetime(2026, 1, 1)
    assert [payment_date(start, p, frequency).strftime("%Y-%m-%d") for p in (1, 2, 3)] == [first, second, third]


@pytest.mark.parametrize("frequency", list(PaymentFrequency))
@pytest.mark.parametrize("anchor", [date(2026, 1, 1), date(2026, 1, 15), date(2026, 3, 20), date(2026, 5, 31)])
def test_step_payment_date_is_symmetric_for_non_month_end_and_semi_monthly(frequency, anchor):
    if anchor.day > 28 and frequency in (F.MONTHLY, F.SEMI_MONTHLY):
        return
    forward = step_payment_date(anchor, 1, frequency)
    assert step_payment_date(forward, -1, frequency) == anchor
    backward = step_payment_date(anchor, -1, frequency)
    assert step_payment_date(backward, 1, frequency) == anchor


def test_semi_monthly_late_month_anchor_handles_february():
    # 31st clamps to Feb 28 and still steps to 16th of March cleanly.
    assert step_payment_date(date(2026, 1, 31), 1, F.SEMI_MONTHLY) == date(2026, 2, 16)
    assert step_payment_date(date(2026, 1, 31), 2, F.SEMI_MONTHLY) == date(2026, 2, 28)
    assert step_payment_date(date(2026, 1, 31), 3, F.SEMI_MONTHLY) == date(2026, 3, 16)


def test_split_uses_the_interest_for_one_payment_period():
    account = _mortgage(F.WEEKLY, current_balance=520_000.0, monthly_payment=700.0)
    split = suggest_loan_split(account)
    assert split.interest_amount == round(520_000.0 * periodic_rate(5.0, SEMI, 52), 2)
    assert split.principal_amount == round(700.0 - split.interest_amount, 2)


def test_split_default_payment_includes_escrow():
    account = _mortgage(F.MONTHLY, current_balance=400_000.0, monthly_payment=2500.0, escrow_payment=300.0)
    split = suggest_loan_split(account)
    assert split.escrow_amount == 300.0
    assert split.principal_amount == round(2500.0 - split.interest_amount, 2)


def test_api_round_trips_the_frequency(client):
    resp = client.post("/api/accounts", json={
        "name": "Maison",
        "type": "MORTGAGE",
        "current_balance": 400000.0,
        "loan_original_principal": 400000.0,
        "interest_rate": 4.5,
        "loan_term_months": 300,
        "payment_frequency": "ACCELERATED_BIWEEKLY",
    })
    assert resp.status_code == 201, resp.text
    account = resp.json()
    assert account["payment_frequency"] == "ACCELERATED_BIWEEKLY"

    schedule = client.get(f"/api/accounts/{account['id']}/amortization").json()
    assert schedule["payment_frequency"] == "ACCELERATED_BIWEEKLY"
    assert schedule["payments_per_year"] == 26
    assert len(schedule["schedule"]) < 650

    resp = client.put(f"/api/accounts/{account['id']}", json={"payment_frequency": "WEEKLY"})
    assert resp.status_code == 200
    assert resp.json()["payment_frequency"] == "WEEKLY"


def test_api_defaults_to_monthly_and_rejects_unknown_frequencies(client):
    resp = client.post("/api/accounts", json={"name": "Car", "type": "VEHICLE_LOAN"})
    assert resp.status_code == 201
    assert resp.json()["payment_frequency"] == "MONTHLY"

    bad = client.post("/api/accounts", json={"name": "Car", "type": "VEHICLE_LOAN", "payment_frequency": "DAILY"})
    assert bad.status_code == 422
