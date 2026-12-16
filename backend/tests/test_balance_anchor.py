"""An account's entered balance is pinned to a day; transactions after it move it."""
from app.core.clock import today as household_today
from datetime import date, timedelta

import pytest

TODAY = household_today()
YESTERDAY = TODAY - timedelta(days=1)
TOMORROW = TODAY + timedelta(days=1)


def approx(value):
    return pytest.approx(value, abs=0.001)


def _stamp(day: date) -> str:
    return f"{day.isoformat()}T12:00:00"


def _account(client, **fields):
    body = {"name": "Test account", "type": "CHECKING", **fields}
    res = client.post("/api/accounts", json=body)
    assert res.status_code == 201, res.text
    return res.json()


def _txn(client, account_id, day: date, amount: float, payee="Payee"):
    res = client.post("/api/transactions", json={
        "account_id": account_id, "transaction_date": _stamp(day), "raw_payee": payee,
        "amount": amount,
    })
    assert res.status_code == 201, res.text
    return res.json()


def _get(client, account_id):
    res = client.get(f"/api/accounts/{account_id}")
    assert res.status_code == 200, res.text
    return res.json()


def _mortgage_term(**overrides):
    return {
        "balance_as_of_date": (TODAY - timedelta(days=30)).isoformat(),
        "balance_as_of": 300000.0,
        "interest_rate": 5.0,
        "term_months": 60,
        "amortization_months": 300,
        **overrides,
    }


def test_reanchoring_replaces_an_imported_partial_history_total(client):
    account = _account(client)
    acc_id = account["id"]
    _txn(client, acc_id, TODAY - timedelta(days=40), -4000.0)
    _txn(client, acc_id, TODAY - timedelta(days=20), -3000.0)
    assert _get(client, acc_id)["current_balance"] == approx(-7000.0)
    assert _get(client, acc_id)["balance_anchor_date"] is None

    res = client.put(
        f"/api/accounts/{acc_id}",
        json={"current_balance": 1234.56, "balance_as_of_date": TODAY.isoformat()},
    )
    assert res.status_code == 200, res.text
    assert res.json()["current_balance"] == approx(1234.56)
    assert res.json()["balance_anchor_date"] == TODAY.isoformat()

    _txn(client, acc_id, TOMORROW, -100.0)
    assert _get(client, acc_id)["current_balance"] == approx(1134.56)

    # Dated before the anchor day: already part of the entered balance.
    _txn(client, acc_id, YESTERDAY, -999.0)
    _txn(client, acc_id, TODAY - timedelta(days=90), 250.0)
    assert _get(client, acc_id)["current_balance"] == approx(1134.56)


def test_balance_entered_at_creation_survives_later_transactions(client):
    account = _account(client, current_balance=2500.0)
    acc_id = account["id"]
    assert account["current_balance"] == approx(2500.0)
    assert account["balance_anchor_date"] == TODAY.isoformat()

    _txn(client, acc_id, YESTERDAY, -300.0)
    assert _get(client, acc_id)["current_balance"] == approx(2500.0)

    _txn(client, acc_id, TOMORROW, -50.0)
    assert _get(client, acc_id)["current_balance"] == approx(2450.0)


def test_creation_with_explicit_as_of_date_counts_only_later_transactions(client):
    as_of = TODAY - timedelta(days=10)
    account = _account(client, current_balance=1000.0, balance_as_of_date=as_of.isoformat())
    acc_id = account["id"]
    assert account["balance_anchor_date"] == as_of.isoformat()

    _txn(client, acc_id, as_of, -100.0)  # on the anchor day: included already
    _txn(client, acc_id, as_of + timedelta(days=1), -40.0)
    assert _get(client, acc_id)["current_balance"] == approx(960.0)


def test_editing_other_fields_does_not_anchor(client):
    account = _account(client)
    acc_id = account["id"]
    _txn(client, acc_id, TODAY - timedelta(days=30), -200.0)
    _txn(client, acc_id, TODAY - timedelta(days=10), 500.0)
    reported = _get(client, acc_id)["current_balance"]
    assert reported == approx(300.0)

    res = client.put(f"/api/accounts/{acc_id}", json={"name": "Renamed", "current_balance": reported})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["name"] == "Renamed"
    assert body["balance_anchor_date"] is None
    assert body["current_balance"] == approx(300.0)

    _txn(client, acc_id, TODAY - timedelta(days=60), -25.0)
    after = _get(client, acc_id)
    assert after["balance_anchor_date"] is None
    assert after["current_balance"] == approx(275.0)


def test_credit_card_anchor_is_amount_owed(client):
    account = _account(client, name="Visa", type="CREDIT_CARD", current_balance=500.0)
    acc_id = account["id"]
    assert account["current_balance"] == approx(500.0)
    assert account["balance_anchor_date"] == TODAY.isoformat()

    _txn(client, acc_id, TOMORROW, -50.0, "Purchase")
    assert _get(client, acc_id)["current_balance"] == approx(550.0)

    _txn(client, acc_id, TOMORROW, 100.0, "Payment")
    assert _get(client, acc_id)["current_balance"] == approx(450.0)

    # A purchase from before the anchor day is already in the 500 owed.
    _txn(client, acc_id, YESTERDAY, -80.0, "Old purchase")
    assert _get(client, acc_id)["current_balance"] == approx(450.0)


def test_mortgage_anchors_from_its_term_checkpoint(client):
    checkpoint = TODAY - timedelta(days=30)
    account = _account(
        client, name="Home", type="MORTGAGE", current_term=_mortgage_term(payment=2000.0),
    )
    acc_id = account["id"]
    assert account["current_balance"] == approx(300000.0)
    assert account["balance_anchor_date"] == checkpoint.isoformat()

    _txn(client, acc_id, checkpoint + timedelta(days=5), 1000.0, "Principal payment")
    assert _get(client, acc_id)["current_balance"] == approx(299000.0)

    _txn(client, acc_id, checkpoint - timedelta(days=5), 5000.0, "Earlier payment")
    assert _get(client, acc_id)["current_balance"] == approx(299000.0)


def test_loan_term_with_update_account_balance_anchors_the_account(client):
    checkpoint = TODAY - timedelta(days=15)
    account = _account(
        client, name="Home", type="MORTGAGE", current_term=_mortgage_term(payment=2000.0),
    )
    acc_id = account["id"]
    _txn(client, acc_id, TODAY - timedelta(days=3), 1000.0)
    assert _get(client, acc_id)["current_balance"] == approx(299000.0)

    renewal = _mortgage_term(
        start_date=(TODAY - timedelta(days=15)).isoformat(),
        balance_as_of_date=checkpoint.isoformat(),
        balance_as_of=290000.0,
        payment=2100.0,
        update_account_balance=True,
    )
    res = client.post(f"/api/accounts/{acc_id}/terms", json=renewal)
    assert res.status_code == 201, res.text
    term_id = res.json()["id"]

    account = _get(client, acc_id)
    assert account["balance_anchor_date"] == checkpoint.isoformat()
    # The 1,000 payment 3 days ago is after the new checkpoint.
    assert account["current_balance"] == approx(289000.0)

    res = client.put(
        f"/api/accounts/{acc_id}/terms/{term_id}",
        json={"balance_as_of": 280000.0, "update_account_balance": True},
    )
    assert res.status_code == 200, res.text
    assert _get(client, acc_id)["current_balance"] == approx(279000.0)


def test_sending_an_as_of_date_with_the_same_balance_redates_the_anchor(client):
    account = _account(client, current_balance=2500.0)
    acc_id = account["id"]
    new_date = TODAY - timedelta(days=12)
    _txn(client, acc_id, TODAY - timedelta(days=5), -100.0)
    assert _get(client, acc_id)["current_balance"] == approx(2500.0)

    res = client.put(
        f"/api/accounts/{acc_id}",
        json={"current_balance": 2500.0, "balance_as_of_date": new_date.isoformat()},
    )
    assert res.status_code == 200, res.text
    assert res.json()["balance_anchor_date"] == new_date.isoformat()
    # The earlier -100 is now after the anchor day, so it counts.
    assert res.json()["current_balance"] == approx(2400.0)


def test_unchanged_balance_alone_on_an_anchored_account_keeps_the_anchor(client):
    account = _account(client, current_balance=2500.0, balance_as_of_date=YESTERDAY.isoformat())
    acc_id = account["id"]
    res = client.put(f"/api/accounts/{acc_id}", json={"current_balance": 2500.0})
    assert res.status_code == 200, res.text
    assert res.json()["balance_anchor_date"] == YESTERDAY.isoformat()
    assert res.json()["current_balance"] == approx(2500.0)


def test_setting_an_anchor_does_not_change_cash_flow_totals(client):
    account = _account(client)
    acc_id = account["id"]
    _txn(client, acc_id, TODAY, 3000.0, "EMPLOYER PAYROLL")
    _txn(client, acc_id, TODAY, -200.0, "METRO GROCERY")

    before = client.get("/api/analytics/dashboard").json()["monthly_cash_flow"]

    res = client.put(
        f"/api/accounts/{acc_id}",
        json={"current_balance": 9999.0, "balance_as_of_date": TODAY.isoformat()},
    )
    assert res.status_code == 200, res.text
    assert res.json()["current_balance"] == approx(9999.0)

    after = client.get("/api/analytics/dashboard").json()["monthly_cash_flow"]
    assert after["total_income"] == before["total_income"]
    assert after["total_expenses"] == before["total_expenses"]
    assert after["total_income"] > 0 or after["total_expenses"] > 0
