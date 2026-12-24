"""Deleting a household member: the sign-in, goals and transactions that point at them."""
from datetime import datetime

import pytest
from sqlalchemy import text

from app.core import batching
from app.models.app_user import AppUser
from app.models.goal import Goal
from app.models.household import HouseholdMember
from app.models.period_closure import PeriodClosure
from app.models.transaction import Transaction
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture


def _assign(db, member_id):
    db.query(Transaction).update({Transaction.assigned_member_id: member_id})
    db.commit()


def test_everything_that_pointed_at_the_member_is_cleared(as_person, household, db_session, monkeypatch):  # noqa: F811
    """Including transactions in accounts the person deleting can't see."""
    blair = household["blair"]
    _assign(db_session, blair)
    db_session.add(Goal(name="Trip", target_amount=10, owner_member_id=blair))
    # Someone else's private account, hidden from Alex, who deletes Blair.
    from app.models.account import Account

    account = db_session.get(Account, household["Alex Secret"])
    account.owners = [db_session.get(HouseholdMember, household["kid"])]
    db_session.commit()

    batches = []
    real = batching.update_in_batches
    monkeypatch.setattr(
        "app.api.household.update_in_batches", lambda *a: batches.append(real(*a, batch=2))
    )
    alex = as_person("alex-sub", "alex@example.com")
    response = alex.delete(f"/api/household/members/{blair}")
    assert response.status_code == 204
    db_session.expire_all()
    assert batches == [3]
    assert db_session.query(Transaction).filter(Transaction.assigned_member_id.isnot(None)).count() == 0
    assert db_session.get(AppUser, "cognito:blair-sub").member_id is None
    assert db_session.query(Goal).one().owner_member_id is None
    assert db_session.get(HouseholdMember, blair) is None


@pytest.fixture
def no_member_foreign_key(db_session):
    """As on the serverless database, which does not enforce foreign keys."""
    db_session.execute(text("ALTER TABLE transactions DROP CONSTRAINT transactions_assigned_member_id_fkey"))
    db_session.commit()


def test_closed_years_keep_the_id_and_read_as_unassigned(as_person, household, db_session, no_member_foreign_key):  # noqa: F811
    kid = household["kid"]
    _assign(db_session, kid)
    old = db_session.query(Transaction).filter(Transaction.account_id == household["Joint"]).one()
    old.transaction_date = datetime(2025, 5, 1)
    db_session.commit()
    db_session.add(PeriodClosure(year=2025, closed_through=datetime(2025, 12, 31).date(), closed_at=datetime(2026, 1, 5)))
    db_session.commit()

    alex = as_person("alex-sub", "alex@example.com")
    response = alex.delete(f"/api/household/members/{kid}")
    assert response.status_code == 204
    db_session.expire_all()
    assert db_session.get(Transaction, old.id).assigned_member_id == kid
    listed = alex.get("/api/transactions?assigned_member_id=unassigned").json()
    assert listed["total"] == 3

    from app.services.analytics.spending import analyze_spending

    result = analyze_spending(db_session, datetime(2025, 1, 1).date(), datetime(2026, 12, 31).date(), "member")
    assert [(g["id"], g["transaction_count"]) for g in result["groups"]] == [("unassigned", 3)]
    only = analyze_spending(
        db_session, datetime(2025, 1, 1).date(), datetime(2026, 12, 31).date(), "month", member_id="unassigned"
    )
    assert only["transaction_count"] == 3
