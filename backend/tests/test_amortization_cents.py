"""Amortization schedules add up to the cent.

Every payment row splits exactly into interest and principal, the balance
steps down by exactly the principal (and any extra), interest is the balance
times the periodic rate rounded half-up, the final payment absorbs whatever is
left so the loan ends at exactly 0.00, and the totals are the sum of the rows.
"""
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal

import pytest

from app.core.money import round_half_up_cents, to_cents
from app.models.account import Account, AccountType, LoanCompounding, PaymentFrequency
from app.models.loan_term import LoanPrepayment, LoanTerm, PrepaymentType
from app.services.loans.amortization import (
    PAYMENTS_PER_YEAR,
    calculate_payment,
    generate_amortization_schedule,
    payment_count,
)

F = PaymentFrequency
SEMI = LoanCompounding.SEMI_ANNUAL
MONTHLY = LoanCompounding.MONTHLY


def _rate(annual_pct: str, compounding: LoanCompounding, per_year: int) -> Decimal:
    """The periodic rate, computed independently of the module under test."""
    nominal = Decimal(annual_pct) / 100
    if compounding == SEMI:
        return (1 + nominal / 2) ** (Decimal(2) / per_year) - 1
    if per_year == 12:
        return nominal / 12
    return (1 + nominal / 12) ** (Decimal(12) / per_year) - 1


def _loan(
    *,
    account_type: AccountType,
    principal: float,
    rate: float,
    months: int,
    compounding: LoanCompounding,
    frequency: PaymentFrequency,
) -> Account:
    return Account(
        id=f"loan-{account_type.value}-{frequency.value}",
        name="Loan",
        type=account_type,
        current_balance=principal,
        loan_original_principal=principal,
        interest_rate=rate,
        loan_term_months=months,
        compounding=compounding,
        payment_frequency=frequency,
        loan_origination_date=datetime(2026, 1, 1),
    )


def _assert_exact(sched, *, principal_cents: int, rate: Decimal) -> None:
    payments = [r for r in sched.schedule if r.row_type == "PAYMENT"]
    assert payments, "the schedule has payment rows"
    regular = to_cents(sched.payment)

    balance = principal_cents
    for i, row in enumerate(payments):
        payment = to_cents(row.payment)
        interest = to_cents(row.interest)
        principal = to_cents(row.principal)
        extra = to_cents(row.extra_principal)
        is_last = i == len(payments) - 1

        assert interest == round_half_up_cents(balance * rate), f"period {row.period} interest"
        assert interest + principal == payment, f"period {row.period} split"
        if not is_last:
            assert payment == regular, f"period {row.period} is the regular payment"
        assert balance - principal - extra == to_cents(row.remaining_balance), f"period {row.period} balance"
        balance = to_cents(row.remaining_balance)

    final = payments[-1]
    assert to_cents(final.remaining_balance) == 0
    assert final.remaining_balance == 0.0
    # The final payment absorbs the remainder left by rounding the regular
    # payment to the cent: a few dollars at most over a 25-year amortization.
    assert to_cents(final.payment) <= regular + 500

    assert to_cents(sched.total_interest) == sum(to_cents(r.interest) for r in sched.schedule)
    assert to_cents(sched.total_cost) == principal_cents + to_cents(sched.total_interest)


@pytest.mark.parametrize("frequency", [F.MONTHLY, F.ACCELERATED_BIWEEKLY])
def test_25_year_canadian_mortgage_is_exact_to_the_cent(frequency):
    acc = _loan(
        account_type=AccountType.MORTGAGE,
        principal=487_350.00,
        rate=4.79,
        months=300,
        compounding=SEMI,
        frequency=frequency,
    )
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 1, 1))

    _assert_exact(
        sched,
        principal_cents=to_cents(487_350.00),
        rate=_rate("4.79", SEMI, PAYMENTS_PER_YEAR[frequency]),
    )
    payments = [r for r in sched.schedule if r.row_type == "PAYMENT"]
    if frequency == F.MONTHLY:
        assert len(payments) == 300
    else:
        # Accelerated bi-weekly pays the loan off well before 650 payments.
        assert len(payments) < payment_count(300, frequency)


def test_5_year_monthly_auto_loan_is_exact_to_the_cent():
    acc = _loan(
        account_type=AccountType.VEHICLE_LOAN,
        principal=38_995.00,
        rate=7.49,
        months=60,
        compounding=MONTHLY,
        frequency=F.MONTHLY,
    )
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 1, 1))

    _assert_exact(sched, principal_cents=to_cents(38_995.00), rate=_rate("7.49", MONTHLY, 12))
    assert len([r for r in sched.schedule if r.row_type == "PAYMENT"]) == 60


def test_annuity_payment_is_rounded_half_up_from_the_exact_formula():
    rate = _rate("7.49", MONTHLY, 12)
    growth = (1 + rate) ** 60
    exact = Decimal(to_cents(38_995.00)) * rate * growth / (growth - 1)
    expected = int(exact.quantize(Decimal(1), rounding=ROUND_HALF_UP))
    assert to_cents(calculate_payment(38_995.00, 7.49, 60, MONTHLY, F.MONTHLY)) == expected


def test_recurring_extra_and_lump_sums_keep_the_balance_exact():
    acc = _loan(
        account_type=AccountType.MORTGAGE,
        principal=350_000.00,
        rate=5.19,
        months=300,
        compounding=SEMI,
        frequency=F.MONTHLY,
    )
    acc.prepayments = [
        LoanPrepayment(
            id="p-1",
            account_id=acc.id,
            type=PrepaymentType.RECURRING_EXTRA,
            amount_cents=to_cents(123.45),
            effective_date=date(2026, 3, 1),
        ),
        LoanPrepayment(
            id="p-2",
            account_id=acc.id,
            type=PrepaymentType.ANNUAL_LUMP_SUM,
            amount_cents=to_cents(5_000.01),
            effective_date=date(2026, 6, 15),
        ),
    ]
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 1, 1))

    balance = to_cents(350_000.00)
    for row in sched.schedule:
        if row.row_type == "LUMP_SUM":
            balance -= to_cents(row.extra_principal)
        else:
            assert to_cents(row.interest) + to_cents(row.principal) == to_cents(row.payment)
            balance -= to_cents(row.principal) + to_cents(row.extra_principal)
        assert balance == to_cents(row.remaining_balance)
    assert balance == 0
    assert to_cents(sched.total_interest) == sum(to_cents(r.interest) for r in sched.schedule)


def test_projection_back_from_a_checkpoint_steps_exactly():
    term = LoanTerm(
        id="term-1",
        account_id="mort-1",
        start_date=date(2025, 1, 1),
        balance_as_of_date=date(2026, 6, 1),
        balance_as_of_cents=to_cents(398_742.15),
        interest_rate=4.5,
        compounding=SEMI,
        payment_frequency=F.MONTHLY,
        payment_cents=to_cents(2_200.00),
        term_months=60,
    )
    acc = Account(
        id="mort-1",
        name="Home",
        type=AccountType.MORTGAGE,
        current_balance_cents=to_cents(398_742.15),
        compounding=SEMI,
        payment_frequency=F.MONTHLY,
    )
    acc.terms = [term]
    acc.prepayments = []
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 6, 1))

    rows = sched.schedule
    past = [r for r in rows if r.payment_date <= "2026-06-01"]
    assert len(past) > 12
    assert past[-1].remaining_balance == 398_742.15
    rate = _rate("4.5", SEMI, 12)
    for prev, row in zip(rows, rows[1:]):
        assert to_cents(row.interest) + to_cents(row.principal) == to_cents(row.payment)
        assert to_cents(prev.remaining_balance) - to_cents(row.principal) == to_cents(row.remaining_balance)
        # Interest stays within a cent of the balance times the periodic rate.
        assert abs(to_cents(row.interest) - round_half_up_cents(to_cents(prev.remaining_balance) * rate)) <= 1
    assert rows[-1].remaining_balance == 0.0


def test_payment_estimate_matches_the_schedule(client):
    resp = client.get(
        "/api/accounts/loans/payment-estimate",
        params={
            "principal": 487_350.00,
            "interest_rate": 4.79,
            "compounding": "SEMI_ANNUAL",
            "payment_frequency": "ACCELERATED_BIWEEKLY",
            "amortization_months": 300,
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["payment"] == calculate_payment(487_350.00, 4.79, 300, SEMI, F.ACCELERATED_BIWEEKLY)
    assert body["payments_per_year"] == 26
    expected_interest = round_half_up_cents(to_cents(487_350.00) * _rate("4.79", SEMI, 26))
    assert to_cents(body["first_period_interest"]) == expected_interest

    acc = _loan(
        account_type=AccountType.MORTGAGE,
        principal=487_350.00,
        rate=4.79,
        months=300,
        compounding=SEMI,
        frequency=F.ACCELERATED_BIWEEKLY,
    )
    first = generate_amortization_schedule(acc, as_of_today=date(2026, 1, 1)).schedule[0]
    assert body["payment"] == first.payment
    assert body["first_period_interest"] == first.interest


def test_payment_estimate_without_amortization_gives_only_the_interest(client):
    resp = client.get(
        "/api/accounts/loans/payment-estimate",
        params={"principal": 10_000, "interest_rate": 6, "compounding": "MONTHLY", "payment_frequency": "MONTHLY"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"payment": None, "first_period_interest": 50.0, "payments_per_year": 12}


def test_payment_estimate_rejects_bad_input(client):
    base = {"principal": 10_000, "interest_rate": 6}
    assert client.get("/api/accounts/loans/payment-estimate", params={**base, "principal": -1}).status_code == 422
    assert client.get("/api/accounts/loans/payment-estimate", params={**base, "interest_rate": 101}).status_code == 422
    assert (
        client.get("/api/accounts/loans/payment-estimate", params={**base, "payment_frequency": "DAILY"}).status_code
        == 422
    )
