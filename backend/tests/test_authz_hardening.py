"""Regression tests for authorization gaps between household members."""
from datetime import datetime

import pytest

from app.models.account import Account, AccountType
from app.models.app_user import AppUser
from app.models.household import HouseholdMember
from app.models.transaction import Transaction, TransactionSplit
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture


@pytest.fixture
def home(as_person, db_session):
    """Alex (owner) and Blair (member), each linked to a member. Alex owns a
    joint HOUSEHOLD account, and a TOTALS-only and a PRIVATE one."""
    as_person("alex-sub", "alex@example.com").get("/api/people/me")
    as_person("blair-sub", "blair@example.com").get("/api/people/me")
    alex_m, blair_m = HouseholdMember(name="Alex"), HouseholdMember(name="Blair")
    db_session.add_all([alex_m, blair_m])
    db_session.flush()
    db_session.get(AppUser, "cognito:alex-sub").member_id = alex_m.id
    db_session.get(AppUser, "cognito:blair-sub").member_id = blair_m.id
    ids = {"alex": alex_m.id, "blair": blair_m.id}
    for key, visibility, payee in (
        ("joint", None, "Joint"),
        ("totals", "TOTALS", "Totals"),
        ("secret", "PRIVATE", "Secret"),
        ("blair_acc", None, "Blair"),
    ):
        acc = Account(name=key, type=AccountType.CHECKING, visibility=visibility, current_balance=100.0)
        acc.owners = [blair_m] if key == "blair_acc" else [alex_m]
        db_session.add(acc)
        db_session.flush()
        txn = Transaction(account_id=acc.id, transaction_date=datetime(2026, 2, 1), raw_payee=payee, amount=-5.0)
        txn.splits.append(TransactionSplit(amount=-5.0))
        db_session.add(txn)
        db_session.flush()
        ids[key] = acc.id
        ids[f"{key}_txn"] = txn.id
    db_session.commit()
    return ids


def test_non_owner_cannot_take_over_a_household_account_then_hide_it(as_person, home):
    blair = as_person("blair-sub", "blair@example.com")
    res = blair.put(f"/api/accounts/{home['joint']}", json={"owner_member_ids": [home["blair"]]})
    assert res.status_code == 403
    assert res.json()["detail"]["code"] == "not_account_owner"
    res = blair.put(f"/api/accounts/{home['joint']}", json={"visibility": "PRIVATE"})
    assert res.status_code == 403
    alex = as_person("alex-sub", "alex@example.com")
    assert home["joint"] in {a["id"] for a in alex.get("/api/accounts").json()}


def test_an_owner_can_still_add_a_co_owner(as_person, home):
    alex = as_person("alex-sub", "alex@example.com")
    res = alex.put(f"/api/accounts/{home['joint']}", json={"owner_member_ids": [home["alex"], home["blair"]]})
    assert res.status_code == 200


def test_transaction_cannot_be_moved_into_an_account_the_viewer_cannot_see(as_person, home):
    blair = as_person("blair-sub", "blair@example.com")
    for hidden in ("totals", "secret"):
        res = blair.put(f"/api/transactions/{home['blair_acc_txn']}", json={"account_id": home[hidden]})
        assert res.status_code == 404
    res = blair.post(
        "/api/transactions",
        json={"account_id": home["totals"], "transaction_date": "2026-02-02T00:00:00", "raw_payee": "x", "amount": -1},
    )
    assert res.status_code == 404


def test_transfer_link_must_point_at_a_visible_transaction(as_person, db_session, home):
    # Linking goes through /link-transfer only; the halves must offset exactly.
    for key in ("secret_txn", "joint_txn"):
        other = db_session.get(Transaction, home[key])
        other.amount = 5.0
        other.splits[0].amount = 5.0
    db_session.commit()
    blair = as_person("blair-sub", "blair@example.com")
    res = blair.post(
        "/api/transactions/link-transfer",
        json={"source_transaction_id": home["blair_acc_txn"], "target_transaction_id": home["secret_txn"]},
    )
    assert res.status_code == 404
    res = blair.post(
        "/api/transactions/link-transfer",
        json={"source_transaction_id": home["blair_acc_txn"], "target_transaction_id": home["joint_txn"]},
    )
    assert res.status_code == 200
    assert res.json()["transfer_transaction_id"] == home["joint_txn"]


def test_moving_a_transaction_recalculates_both_accounts(as_person, db_session, home):
    blair = as_person("blair-sub", "blair@example.com")
    res = blair.put(f"/api/transactions/{home['blair_acc_txn']}", json={"account_id": home["joint"]})
    assert res.status_code == 200
    db_session.expire_all()
    assert db_session.get(Account, home["blair_acc"]).current_balance == 0
    assert db_session.get(Account, home["joint"]).current_balance == -10.0


def test_goal_hides_a_linked_account_the_viewer_cannot_see(as_person, home):
    alex = as_person("alex-sub", "alex@example.com")
    goal = alex.post(
        "/api/goals",
        json={"name": "Save", "type": "SAVINGS", "target_amount": 1000, "linked_account_id": home["totals"]},
    )
    assert goal.status_code == 201, goal.text
    assert goal.json()["linked_account_id"] == home["totals"]
    blair = as_person("blair-sub", "blair@example.com")
    (seen,) = blair.get("/api/goals").json()
    assert seen["linked_account_id"] is None


def test_only_owners_manage_household_members(as_person, home):
    blair = as_person("blair-sub", "blair@example.com")
    add_member = blair.post("/api/household/members", json={"name": "Eve"})
    assert add_member.status_code == 403
    delete_other = blair.delete(f"/api/household/members/{home['alex']}")
    assert delete_other.status_code == 403
    rename_other = blair.put(f"/api/household/members/{home['alex']}", json={"name": "Hacked"})
    assert rename_other.status_code == 403
    rename_self = blair.put(f"/api/household/members/{home['blair']}", json={"name": "Blair B"})
    assert rename_self.status_code == 200

    alex = as_person("alex-sub", "alex@example.com")
    created = alex.post("/api/household/members", json={"name": "Kid"})
    assert created.status_code == 201
    renamed = alex.put(f"/api/household/members/{created.json()['id']}", json={"name": "Kid 2"})
    assert renamed.status_code == 200
    removed = alex.delete(f"/api/household/members/{created.json()['id']}")
    assert removed.status_code == 204


def test_sole_owner_conflict_does_not_disclose_a_count(as_person, home):
    alex = as_person("alex-sub", "alex@example.com")
    res = alex.delete(f"/api/household/members/{home['alex']}")
    assert res.status_code == 409
    assert res.json()["detail"]["message"] == "This person still owns accounts. Give those accounts another owner first."


def test_dashboard_ignores_exclusions_of_totals_only_accounts(as_person, home):
    blair = as_person("blair-sub", "blair@example.com")
    everything = blair.get("/api/analytics/dashboard").json()
    # Excluding every account Blair sees in detail must not isolate Alex's totals-only one.
    q = "&".join(f"exclude_account_id={home[k]}" for k in ("joint", "blair_acc", "totals", "secret"))
    isolated = blair.get(f"/api/analytics/dashboard?{q}").json()
    assert isolated["current_net_worth"] == pytest.approx(
        everything["current_net_worth"] - 200.0
    )
    only_visible = blair.get(f"/api/analytics/dashboard?exclude_account_id={home['totals']}").json()
    assert only_visible["current_net_worth"] == pytest.approx(everything["current_net_worth"])
