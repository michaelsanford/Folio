"""Tests for mid-life loan terms (balance checkpoints), renewals, and prepayments."""
from app.core.clock import today as household_today
from datetime import date, timedelta

import pytest

from app.core.money import to_cents
from app.models.account import Account, AccountType, LoanCompounding, PaymentFrequency
from app.models.loan_term import LoanPrepayment, LoanTerm, PrepaymentType
from app.services.loans.amortization import (
    calculate_payment,
    generate_amortization_schedule,
    periodic_rate,
)

F = PaymentFrequency
SEMI = LoanCompounding.SEMI_ANNUAL


def _midlife_mortgage(
    *,
    start_date: date = date(2025, 12, 1),
    checkpoint_date: date = date(2026, 6, 1),
    checkpoint_balance: float = 398_742.15,
    next_payment_date: date | None = None,
    rate: float = 4.5,
    frequency: PaymentFrequency = F.ACCELERATED_BIWEEKLY,
    payment: float | None = 1380.0,
    escrow: float = 0.0,
    term_months: int = 60,
    amortization_months: int | None = None,
    prepayments: list[LoanPrepayment] | None = None,
) -> Account:
    term = LoanTerm(
        id="term-2",
        account_id="mort-1",
        start_date=start_date,
        balance_as_of_date=checkpoint_date,
        balance_as_of_cents=to_cents(checkpoint_balance),
        next_payment_date=next_payment_date,
        interest_rate=rate,
        compounding=SEMI,
        payment_frequency=frequency,
        payment_cents=to_cents(payment) if payment is not None else None,
        escrow_cents=to_cents(escrow) if escrow else None,
        term_months=term_months,
        amortization_months=amortization_months,
    )
    acc = Account(
        id="mort-1",
        name="Home Mortgage",
        type=AccountType.MORTGAGE,
        current_balance_cents=to_cents(checkpoint_balance),
        compounding=SEMI,
        payment_frequency=frequency,
    )
    acc.terms = [term]
    acc.prepayments = prepayments or []
    return acc


def test_checkpoint_reverse_and_forward_round_trip():
    acc = _midlife_mortgage(
        start_date=date(2025, 12, 1),
        checkpoint_date=date(2026, 6, 1),
        checkpoint_balance=398_742.15,
        rate=4.5,
        frequency=F.MONTHLY,
        payment=2200.0,
    )
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 6, 1))
    assert sched.today_balance == pytest.approx(398_742.15, abs=0.01)
    assert sched.balance_as_of_date == "2026-06-01"
    assert sched.term_start_date == "2025-12-01"
    assert sched.term_maturity_date == "2030-12-01"

    # Past rows up to checkpoint exist and end at exact checkpoint balance.
    past = [r for r in sched.schedule if r.payment_date <= "2026-06-01"]
    assert len(past) == 6
    assert past[-1].remaining_balance == pytest.approx(398_742.15, abs=0.01)

    # Re-projecting from the back-calculated start balance reproduces the checkpoint within cents.
    r = periodic_rate(4.5, SEMI, 12)
    bal = round((past[0].remaining_balance + 2200.0) / (1 + r), 2)
    for _ in range(6):
        interest = round(bal * r, 2)
        bal = round(bal - (2200.0 - interest), 2)
    assert bal == pytest.approx(398_742.15, abs=0.05)


def test_remaining_amortization_calculates_payment_when_payment_blank():
    expected_pmt = calculate_payment(400_000.0, 5.0, 264, SEMI, F.BIWEEKLY)
    acc = _midlife_mortgage(
        checkpoint_date=date(2026, 1, 1),
        start_date=date(2026, 1, 1),
        checkpoint_balance=400_000.0,
        rate=5.0,
        frequency=F.BIWEEKLY,
        payment=None,
        amortization_months=264,
    )
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 1, 1))
    assert sched.payment == expected_pmt
    assert sched.schedule[-1].remaining_balance == 0.0


def test_next_payment_date_aligns_debit_weekday():
    # Checkpoint is Wednesday 2026-06-03; real debit day is Friday 2026-06-05.
    acc = _midlife_mortgage(
        start_date=date(2026, 1, 1),
        checkpoint_date=date(2026, 6, 3),
        next_payment_date=date(2026, 6, 5),
        frequency=F.BIWEEKLY,
        payment=1400.0,
    )
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 6, 3))
    future_payments = [r for r in sched.schedule if r.payment_date > "2026-06-03"]
    assert future_payments[0].payment_date == "2026-06-05"
    assert future_payments[1].payment_date == "2026-06-19"
    # Every regular payment falls on a Friday (weekday == 4).
    assert all(date.fromisoformat(r.payment_date).weekday() == 4 for r in sched.schedule)


def test_prepayments_do_not_double_count_before_checkpoint():
    past_lump = LoanPrepayment(
        id="p1",
        account_id="mort-1",
        type=PrepaymentType.LUMP_SUM,
        amount_cents=to_cents(10_000.0),
        effective_date=date(2026, 3, 1),
        note="Past bonus",
    )
    future_lump = LoanPrepayment(
        id="p2",
        account_id="mort-1",
        type=PrepaymentType.LUMP_SUM,
        amount_cents=to_cents(10_000.0),
        effective_date=date(2026, 9, 1),
        note="Autumn bonus",
    )
    base_acc = _midlife_mortgage(
        start_date=date(2025, 12, 1),
        checkpoint_date=date(2026, 6, 1),
        checkpoint_balance=400_000.0,
        frequency=F.MONTHLY,
        payment=2400.0,
        prepayments=[],
    )
    with_past = _midlife_mortgage(
        start_date=date(2025, 12, 1),
        checkpoint_date=date(2026, 6, 1),
        checkpoint_balance=400_000.0,
        frequency=F.MONTHLY,
        payment=2400.0,
        prepayments=[past_lump],
    )
    with_future = _midlife_mortgage(
        start_date=date(2025, 12, 1),
        checkpoint_date=date(2026, 6, 1),
        checkpoint_balance=400_000.0,
        frequency=F.MONTHLY,
        payment=2400.0,
        prepayments=[future_lump],
    )

    s_base = generate_amortization_schedule(base_acc, as_of_today=date(2026, 6, 1))
    s_past = generate_amortization_schedule(with_past, as_of_today=date(2026, 6, 1))
    s_future = generate_amortization_schedule(with_future, as_of_today=date(2026, 6, 1))

    # Forward rows identical when lump sum happened before checkpoint!
    assert [r.remaining_balance for r in s_past.schedule if r.payment_date > "2026-06-01"] == [
        r.remaining_balance for r in s_base.schedule if r.payment_date > "2026-06-01"
    ]
    assert s_past.today_balance == 400_000.0
    assert s_past.total_prepayments == 0.0

    # Future lump sum lowers payoff and saves interest.
    assert s_future.total_prepayments == pytest.approx(10_000.0)
    assert s_future.interest_saved_by_prepayments > 5_000.0
    assert s_future.months_saved_by_prepayments >= 1
    assert s_future.payoff_date < s_base.payoff_date
    lump_rows = [r for r in s_future.schedule if r.row_type == "LUMP_SUM"]
    assert len(lump_rows) == 1
    assert lump_rows[0].payment_date == "2026-09-01"
    assert lump_rows[0].note == "Autumn bonus"


def test_annual_lump_sum_leap_year_and_recurring_extra():
    annual_leap = LoanPrepayment(
        id="p-ann",
        account_id="mort-1",
        type=PrepaymentType.ANNUAL_LUMP_SUM,
        amount_cents=to_cents(5_000.0),
        effective_date=date(2024, 2, 29),
        end_date=date(2027, 12, 31),
        note="Annual Feb 29",
    )
    recurring = LoanPrepayment(
        id="p-rec",
        account_id="mort-1",
        type=PrepaymentType.RECURRING_EXTRA,
        amount_cents=to_cents(150.0),
        effective_date=date(2026, 1, 1),
        end_date=date(2026, 12, 31),
        note="Top-up",
    )
    acc = _midlife_mortgage(
        start_date=date(2026, 1, 1),
        checkpoint_date=date(2026, 1, 1),
        checkpoint_balance=350_000.0,
        frequency=F.MONTHLY,
        payment=2200.0,
        prepayments=[annual_leap, recurring],
    )
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 1, 1))
    lump_dates = [r.payment_date for r in sched.schedule if r.row_type == "LUMP_SUM"]
    assert lump_dates == ["2026-02-28", "2027-02-28"]

    # Recurring extra only applies through end_date 2026-12-31.
    payments_2026 = [r for r in sched.schedule if r.row_type == "PAYMENT" and r.payment_date.startswith("2026-")]
    payments_2027 = [r for r in sched.schedule if r.row_type == "PAYMENT" and r.payment_date.startswith("2027-")]
    assert all(r.extra_principal == 150.0 for r in payments_2026)
    assert all(r.extra_principal == 0.0 for r in payments_2027)
    assert sched.interest_saved_by_prepayments > 0


def test_negative_amortization_guard_flags_and_bounds_schedule():
    acc = _midlife_mortgage(
        start_date=date(2026, 1, 1),
        checkpoint_date=date(2026, 1, 1),
        checkpoint_balance=500_000.0,
        rate=6.0,
        frequency=F.MONTHLY,
        payment=1000.0,  # Less than ~$2,500 monthly interest
    )
    sched = generate_amortization_schedule(acc, as_of_today=date(2026, 1, 1))
    assert sched.negative_amortization is True
    assert len(sched.schedule) == 50 * 12


def test_two_term_mortgage_and_renewal_draft(client):
    resp = client.post(
        "/api/accounts",
        json={
            "name": "Desjardins Mortgage",
            "type": "MORTGAGE",
            "current_balance": 400_000.0,
            "current_term": {
                "start_date": "2023-01-01",
                "balance_as_of_date": "2026-01-01",
                "balance_as_of": 370_000.0,
                "interest_rate": 4.9,
                "compounding": "SEMI_ANNUAL",
                "payment_frequency": "ACCELERATED_BIWEEKLY",
                "payment": 1450.0,
                "term_months": 60,
            },
        },
    )
    assert resp.status_code == 201, resp.text
    acc = resp.json()
    assert acc["payment_frequency"] == "ACCELERATED_BIWEEKLY"
    assert acc["current_term"]["balance_as_of"] == 370_000.0
    assert len(acc["terms"]) == 1

    # Renewal draft pre-fills at maturity (2028-01-01)
    draft_resp = client.get(f"/api/accounts/{acc['id']}/terms/renewal-draft")
    assert draft_resp.status_code == 200, draft_resp.text
    draft = draft_resp.json()
    assert draft["start_date"] == "2028-01-01"
    assert draft["balance_as_of_date"] == "2028-01-01"
    assert draft["balance_as_of"] < 370_000.0
    assert draft["payment_frequency"] == "ACCELERATED_BIWEEKLY"

    # Renew into Term 3 at a lower rate
    renew_resp = client.post(
        f"/api/accounts/{acc['id']}/terms",
        json={
            "start_date": draft["start_date"],
            "balance_as_of_date": draft["balance_as_of_date"],
            "balance_as_of": draft["balance_as_of"],
            "next_payment_date": draft["next_payment_date"],
            "interest_rate": 3.85,
            "compounding": "SEMI_ANNUAL",
            "payment_frequency": "WEEKLY",
            "payment": 700.0,
            "term_months": 60,
        },
    )
    assert renew_resp.status_code == 201, renew_resp.text

    sched_resp = client.get(f"/api/accounts/{acc['id']}/amortization")
    assert sched_resp.status_code == 200
    sched = sched_resp.json()
    assert len(sched["terms"]) == 2
    assert sched["payment_frequency"] == "WEEKLY"
    assert sched["interest_rate"] == 3.85


def test_prepayment_crud_and_forecast_integration(client, db_session):
    checking = Account(
        name="Joint Chequing",
        type=AccountType.CHECKING,
        currency="CAD",
        current_balance_cents=to_cents(30_000.0),
    )
    db_session.add(checking)
    db_session.commit()

    today = household_today()
    lump_date = today + timedelta(days=5)
    next_friday = today + timedelta(days=(4 - today.weekday()) % 7 or 7)

    acc_resp = client.post(
        "/api/accounts",
        json={
            "name": "Vehicle Loan",
            "type": "VEHICLE_LOAN",
            "current_balance": 25_000.0,
            "current_term": {
                "start_date": (today - timedelta(days=60)).isoformat(),
                "balance_as_of_date": today.isoformat(),
                "balance_as_of": 25_000.0,
                "next_payment_date": next_friday.isoformat(),
                "interest_rate": 5.9,
                "payment_frequency": "BIWEEKLY",
                "payment": 260.0,
                "term_months": 60,
            },
        },
    )
    assert acc_resp.status_code == 201, acc_resp.text
    acc_id = acc_resp.json()["id"]

    # Add a one-time lump sum 5 days from today
    p_resp = client.post(
        f"/api/accounts/{acc_id}/prepayments",
        json={
            "type": "LUMP_SUM",
            "amount": 2000.0,
            "effective_date": lump_date.isoformat(),
            "note": "Tax refund",
        },
    )
    assert p_resp.status_code == 201, p_resp.text
    prep_id = p_resp.json()["id"]

    # Forecast includes both the lump sum and the aligned Friday bi-weekly payment
    fc = client.get("/api/budgets/forecast/cash-flow?days=20").json()
    lump_events = [e for e in fc["events"] if "Lump Sum" in e["description"]]
    assert len(lump_events) == 1
    assert lump_events[0]["date"] == lump_date.isoformat()
    assert lump_events[0]["amount"] == 2000.0

    # Update & delete prepayment
    upd = client.put(f"/api/accounts/{acc_id}/prepayments/{prep_id}", json={"amount": 2500.0})
    assert upd.status_code == 200
    assert upd.json()["amount"] == 2500.0

    del_resp = client.delete(f"/api/accounts/{acc_id}/prepayments/{prep_id}")
    assert del_resp.status_code == 204
    assert client.get(f"/api/accounts/{acc_id}/prepayments").json() == []


def test_validation_non_term_accounts_and_visibility(client, db_session):
    # Non-term accounts reject /terms and /prepayments with 400
    loc = client.post(
        "/api/accounts",
        json={"name": "HELOC", "type": "LINE_OF_CREDIT", "current_balance": 10000.0},
    ).json()
    assert client.get(f"/api/accounts/{loc['id']}/terms").status_code == 400
    assert client.get(f"/api/accounts/{loc['id']}/prepayments").status_code == 400

    # Missing payment & amortization_months -> 422
    bad = client.post(
        "/api/accounts",
        json={
            "name": "Bad Mortgage",
            "type": "MORTGAGE",
            "current_term": {
                "balance_as_of_date": "2026-01-01",
                "balance_as_of": 300000.0,
                "interest_rate": 5.0,
                "term_months": 60,
            },
        },
    )
    assert bad.status_code == 422

    # Account deletion removes terms & prepayments cleanly
    mort = client.post(
        "/api/accounts",
        json={
            "name": "Disposable Mortgage",
            "type": "MORTGAGE",
            "current_term": {
                "balance_as_of_date": "2026-01-01",
                "balance_as_of": 200000.0,
                "interest_rate": 5.0,
                "term_months": 60,
                "payment": 1200.0,
            },
        },
    ).json()
    client.post(
        f"/api/accounts/{mort['id']}/prepayments",
        json={"type": "RECURRING_EXTRA", "amount": 100.0, "effective_date": "2026-02-01"},
    )
    del_mort = client.delete(f"/api/accounts/{mort['id']}")
    assert del_mort.status_code == 204
    assert db_session.query(LoanTerm).filter(LoanTerm.account_id == mort["id"]).count() == 0
    assert db_session.query(LoanPrepayment).filter(LoanPrepayment.account_id == mort["id"]).count() == 0
