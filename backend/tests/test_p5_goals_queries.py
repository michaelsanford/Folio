"""Listing goals issues the same queries however many are linked to accounts."""
from app.models.account import Account, AccountType
from app.models.goal import Goal, GoalType
from tests.b_query_counter import count_queries


def _goals(db, n):
    for i in range(n):
        acc = Account(name=f"Acc {i}", type=AccountType.SAVINGS, current_balance_cents=100_00 * (i + 1))
        db.add(acc)
        db.flush()
        db.add(Goal(name=f"G{i}", type=GoalType.SAVINGS, target_amount_cents=1000_00, linked_account_id=acc.id))
    db.commit()


def test_goal_list_query_count_is_flat(client, db_session):
    _goals(db_session, 1)
    with count_queries(db_session) as one:
        r1 = client.get("/api/goals")
    assert r1.status_code == 200 and len(r1.json()) == 1

    _goals(db_session, 9)
    with count_queries(db_session) as ten:
        r10 = client.get("/api/goals")
    assert len(r10.json()) == 10
    assert len(ten) == len(one), (one, ten)
    assert all(g["linked_account_id"] for g in r10.json())
    assert sorted(g["effective_current_amount"] for g in r10.json())[:2] == [100.0, 100.0]
