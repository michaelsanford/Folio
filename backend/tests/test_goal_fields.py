"""Goals: excluded categories are stored as text, and debt progress counts what is paid off."""
import pytest

from app.models.account import Account, AccountType
from app.models.category import Category, CategoryType
from app.models.goal import Goal, GoalType, join_category_ids, split_category_ids


def _categories(db, *names):
    cats = [Category(name=n, slug=f"goal-{n}", type=CategoryType.EXPENSE) for n in names]
    db.add_all(cats)
    db.commit()
    return cats


def test_excluded_categories_round_trip(client, db_session):
    dining, travel = _categories(db_session, "dining", "travel")
    created = client.post(
        "/api/goals",
        json={"name": "Buffer", "type": "EMERGENCY_FUND", "target_amount": 9000, "excluded_category_ids": [dining.id, travel.id]},
    )
    assert created.status_code == 201, created.text
    goal_id = created.json()["id"]
    assert created.json()["excluded_category_ids"] == [dining.id, travel.id]
    assert client.get("/api/goals").json()[0]["excluded_category_ids"] == [dining.id, travel.id]

    updated = client.put(f"/api/goals/{goal_id}", json={"excluded_category_ids": [travel.id]})
    assert updated.json()["excluded_category_ids"] == [travel.id]
    assert db_session.get(Goal, goal_id).excluded_category_ids == travel.id
    cleared = client.put(f"/api/goals/{goal_id}", json={"excluded_category_ids": []})
    assert cleared.status_code == 200
    assert db_session.get(Goal, goal_id).excluded_category_ids is None


@pytest.mark.parametrize(
    ("stored", "ids"),
    [(None, []), ("", []), ("{}", []), ("a, b", ["a", "b"]), ("{a,b}", ["a", "b"]), ('{"a","b"}', ["a", "b"])],
)
def test_stored_exclusions_are_read_in_either_format(stored, ids):
    assert split_category_ids(stored) == ids


def test_joining_drops_blanks_and_repeats():
    assert join_category_ids(["a", " ", "b", "a"]) == "a,b"
    assert join_category_ids([]) is None


def test_rows_stored_as_an_array_literal_still_list(client, db_session):
    dining, travel = _categories(db_session, "dining", "travel")
    db_session.add_all([
        Goal(name="Old", target_amount=1, excluded_category_ids=f"{{{dining.id},{travel.id}}}"),
        Goal(name="Empty", target_amount=1, excluded_category_ids="{}"),
    ])
    db_session.commit()
    goals = {g["name"]: g for g in client.get("/api/goals").json()}
    assert goals["Old"]["excluded_category_ids"] == [dining.id, travel.id]
    assert goals["Empty"]["excluded_category_ids"] is None

    # Deleting a category reaches the first id of such a row, brace and all.
    response = client.delete(f"/api/categories/{dining.id}")
    assert response.status_code == 204
    assert db_session.query(Goal).filter(Goal.name == "Old").one().excluded_category_ids == travel.id


def _debt_goal(db, account, target):
    goal = Goal(name="Clear the loan", type=GoalType.DEBT_PAYOFF, target_amount=target, linked_account_id=account.id)
    db.add(goal)
    db.commit()
    return goal


def test_debt_progress_rises_as_the_loan_is_repaid(client, db_session):
    loan = Account(name="Car loan", type=AccountType.VEHICLE_LOAN, current_balance=8000.0)
    db_session.add(loan)
    db_session.commit()
    goal = _debt_goal(db_session, loan, 10_000.0)

    body = client.get(f"/api/goals/{goal.id}").json()
    assert (body["effective_current_amount"], body["progress_percentage"]) == (2000.0, 20.0)

    loan.current_balance = 0
    db_session.commit()
    body = client.get(f"/api/goals/{goal.id}").json()
    assert (body["effective_current_amount"], body["progress_percentage"]) == (10_000.0, 100.0)

    loan.current_balance = 12_000.0
    db_session.commit()
    assert client.get(f"/api/goals/{goal.id}").json()["progress_percentage"] == 0.0
