"""Goal type filter and currency, and MCP budget months."""
import pytest

from app.models.account import Account, AccountType
from app.services.fx import record_rate


def _goal(client, **fields):
    body = {"name": "Trip", "type": "SAVINGS", "target_amount": 1000, **fields}
    response = client.post("/api/goals", json=body)
    assert response.status_code == 201
    return response.json()


def test_goals_can_be_filtered_by_type(client):
    _goal(client)
    _goal(client, name="Card", type="DEBT_PAYOFF")
    assert [g["name"] for g in client.get("/api/goals?type=DEBT_PAYOFF").json()] == ["Card"]
    assert len(client.get("/api/goals").json()) == 2


def _linked(db, type, balance):
    account = Account(name="US", type=type, currency="USD", current_balance=balance)
    db.add(account)
    db.commit()
    return account.id


@pytest.mark.parametrize(
    "goal_type, account_type, current",
    [("SAVINGS", AccountType.SAVINGS, 280.0), ("DEBT_PAYOFF", AccountType.CREDIT_CARD, 720.0)],
)
def test_a_goal_linked_to_a_foreign_account_converts(client, db_session, goal_type, account_type, current):
    record_rate(db_session, "USD", 1.4)
    goal = _goal(client, type=goal_type, linked_account_id=_linked(db_session, account_type, 200))
    assert goal["effective_current_amount"] == current
    assert goal["unconverted_currency"] is None


def test_a_foreign_account_with_no_rate_is_not_counted_and_says_so(client, db_session):
    goal = _goal(client, type="DEBT_PAYOFF", linked_account_id=_linked(db_session, AccountType.CREDIT_CARD, 200))
    assert (goal["effective_current_amount"], goal["progress_percentage"]) == (0.0, 0.0)
    assert goal["unconverted_currency"] == "USD"
