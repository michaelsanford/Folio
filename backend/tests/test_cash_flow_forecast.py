from app.core.clock import now_local_naive as household_now
from datetime import timedelta
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session
from app.models.account import Account, AccountType, LoanCompounding


def test_cash_flow_forecast_endpoint(client: TestClient, db_session: Session):
    # Setup checking account with $5,000 balance
    checking = Account(
        name="Operating Chequing",
        type=AccountType.CHECKING,
        currency="CAD",
        current_balance_cents=500000,
    )
    # Setup mortgage with monthly payment of $1,800
    mortgage = Account(
        name="Fixed Mortgage",
        type=AccountType.MORTGAGE,
        currency="CAD",
        current_balance_cents=40000000,
        loan_original_principal_cents=45000000,
        interest_rate=4.5,
        monthly_payment_cents=180000,
        loan_term_months=300,
        compounding=LoanCompounding.SEMI_ANNUAL,
        loan_origination_date=household_now() - timedelta(days=60),
    )
    db_session.add_all([checking, mortgage])
    db_session.commit()

    resp = client.get("/api/budgets/forecast/cash-flow?days=30&pay_cycle=BI_WEEKLY&pay_amount=2500.0")
    assert resp.status_code == 200
    data = resp.json()

    assert data["days"] == 30
    assert data["starting_balance"] == 5000.0
    assert len(data["points"]) == 31  # day 0 to day 30 inclusive
    assert "lowest_projected_balance" in data
    assert "is_overdraft_risk" in data
    assert not data["is_overdraft_risk"]  # should not be overdraft with $5k and bi-weekly pay

    events = data["events"]
    assert any(e["event_type"] == "INCOME" and e["amount"] == 2500.0 for e in events)
    mortgage_events = [e for e in events if e["event_type"] == "MORTGAGE"]
    assert mortgage_events and mortgage_events[0]["account_name"] == "Fixed Mortgage"
    assert [e["date"] for e in events] == sorted(e["date"] for e in events)


def test_cash_flow_forecast_without_a_paycheque(client: TestClient, db_session: Session):
    db_session.add(
        Account(name="Chequing", type=AccountType.CHECKING, currency="CAD", current_balance_cents=100000)
    )
    db_session.commit()

    resp = client.get("/api/budgets/forecast/cash-flow?days=30&pay_cycle=NONE")
    assert resp.status_code == 200
    data = resp.json()
    assert not any(e["event_type"] == "INCOME" for e in data["events"])
    assert not any(n.startswith("Payroll") for p in data["points"] for n in p["notes"])


def test_cash_flow_forecast_includes_line_of_credit_minimum(client: TestClient, db_session: Session):
    checking = Account(
        name="Chequing",
        type=AccountType.CHECKING,
        currency="CAD",
        current_balance_cents=500000,
    )
    heloc = Account(
        name="HELOC",
        type=AccountType.LINE_OF_CREDIT,
        currency="CAD",
        current_balance_cents=-2400000,
        interest_rate=6.0,
    )
    db_session.add_all([checking, heloc])
    db_session.commit()

    resp = client.get("/api/budgets/forecast/cash-flow?days=45&pay_cycle=MONTHLY&pay_amount=0")
    assert resp.status_code == 200
    notes = [n for p in resp.json()["points"] for n in p.get("notes", [])]
    assert any(n.startswith("HELOC Payment: -$120.00") for n in notes)
