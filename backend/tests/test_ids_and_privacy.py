"""Ids sent in a request must exist and be the sender's to use; delete previews; private uploads and counts."""
import io
from datetime import datetime
from pathlib import Path

import pytest
from sqlalchemy import text

from app.core.config import settings
from app.models.account import Account, AccountType
from app.models.app_user import AppUser
from app.models.budget import BudgetItem
from app.models.category import Category
from app.models.goal import Goal
from app.models.loan_term import LoanPrepayment
from app.models.rule import CategorizationRule
from app.models.statement_file import StatementFile
from app.models.transaction import Transaction, TransactionSplit
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_loans_holdings import TERM, env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture

ALEX = ("alex-sub", "alex@example.com")
BLAIR = ("blair-sub", "blair@example.com")


@pytest.fixture(autouse=True)
def data_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "DATA_DIR", tmp_path)


# -------------------------------------------------------------- ids in requests

def test_a_transaction_cannot_be_assigned_to_nobody(client, db_session, sample_checking_account):
    body = {"account_id": sample_checking_account.id, "transaction_date": "2026-02-01T00:00:00",
            "raw_payee": "Shop", "amount": -5}
    refused = client.post("/api/transactions", json={**body, "assigned_member_id": "nobody"})
    assert refused.status_code == 422
    created = client.post("/api/transactions", json=body)
    assert created.status_code == 201
    txn_id = created.json()["id"]
    refused = client.put(f"/api/transactions/{txn_id}", json={"assigned_member_id": "nobody"})
    assert refused.status_code == 422
    # A link left from someone since removed doesn't block other edits.
    # (The deployed database has no foreign keys; here they are paused to get one.)
    db_session.execute(text("SET LOCAL session_replication_role = replica"))
    db_session.execute(text("UPDATE transactions SET assigned_member_id = 'removed' WHERE id = :id"), {"id": txn_id})
    db_session.commit()
    edited = client.put(f"/api/transactions/{txn_id}", json={"assigned_member_id": "removed", "notes": "ok"})
    db_session.execute(text("SET LOCAL session_replication_role = origin"))
    assert edited.status_code == 200
    cleared = client.put(f"/api/transactions/{txn_id}", json={"assigned_member_id": None})
    assert cleared.status_code == 200 and cleared.json()["assigned_member_id"] is None


@pytest.mark.parametrize("category", ["missing", None])
def test_a_rule_cannot_move_to_a_missing_category(client, db_session, category):
    rule = db_session.query(CategorizationRule).first()
    if rule is None:
        rule = CategorizationRule(pattern="EXAMPLE", category_id=db_session.query(Category).first().id)
        db_session.add(rule)
        db_session.commit()
    before = rule.category_id
    res = client.put(f"/api/rules/{rule.id}", json={"category_id": category})
    assert res.status_code == 404
    db_session.expire_all()
    assert rule.category_id == before


def test_a_budget_cannot_hold_a_missing_category(client, db_session):
    good = db_session.query(Category).first().id
    items = [{"category_id": good, "planned_amount": 5}, {"category_id": "missing", "planned_amount": 5}]
    created = client.post("/api/budgets", json={"year": 2026, "month": 3, "items": items})
    assert created.status_code == 404
    created = client.post("/api/budgets", json={"year": 2026, "month": 3, "items": items[:1]})
    assert created.status_code == 201
    updated = client.put(f"/api/budgets/{created.json()['id']}", json={"items": items})
    assert updated.status_code == 404
    assert db_session.query(BudgetItem).filter(BudgetItem.category_id == "missing").count() == 0


def test_a_goal_links_only_to_what_the_person_sees(as_person, household, db_session):  # noqa: F811
    blair = as_person(*BLAIR)
    goal = {"name": "Trip", "target_amount": 100}
    for link in ({"owner_member_id": "nobody"}, {"linked_account_id": "nothing"},
                 {"linked_account_id": household["Alex Secret"]}, {"linked_account_id": household["Alex Savings"]}):
        refused = blair.post("/api/goals", json={**goal, **link})
        assert refused.status_code == 404, link
    created = blair.post("/api/goals", json={**goal, "linked_account_id": household["Joint"],
                                             "owner_member_id": household["blair"]})
    assert created.status_code == 201
    path = f"/api/goals/{created.json()['id']}"
    refused = blair.put(path, json={"linked_account_id": household["Alex Secret"]})
    assert refused.status_code == 404
    refused = blair.put(path, json={"owner_member_id": "nobody"})
    assert refused.status_code == 404
    renamed = blair.put(path, json={"name": "Big trip", "owner_member_id": household["blair"]})
    assert renamed.status_code == 200


# ------------------------------------------------------------------------- MCP

def test_mcp_checks_the_same_ids(env):  # noqa: F811
    call, db, accounts = env
    assert "error" in call("upsert_goal", name="Trip", target_amount=100, linked_account_id=accounts["tfsa_PRIVATE"].id)
    assert "error" in call("upsert_goal", name="Trip", target_amount=100, owner_member_id="nobody")
    assert "error" in call("create_transaction", account_id=accounts["tfsa"].id, transaction_date="2026-02-01",
                           raw_payee="Shop", amount=-5, assigned_member_id="nobody")
    assert db.query(Goal).count() == 0


def _check_preview(call, db, tool, model, row_id, **arguments):
    """Previewing needs only read access and changes nothing; confirming needs write access."""
    preview = call(tool, who="ro", **arguments)
    assert preview["deleted"] is False and preview["preview"]["id"] == row_id
    assert "error" in call(tool, who="ro", confirm=True, **arguments)
    db.expire_all()
    assert db.get(model, row_id) is not None
    done = call(tool, confirm=True, **arguments)
    assert done["deleted"] is True
    db.expire_all()
    assert db.get(model, row_id) is None
    assert "error" in call(tool, **arguments)


def test_mcp_deletes_preview_first(env):  # noqa: F811
    call, db, accounts = env
    txn = call("create_transaction", account_id=accounts["tfsa"].id, transaction_date="2026-02-01",
               raw_payee="Shop", amount=-5)
    _check_preview(call, db, "delete_transaction", Transaction, txn["id"], transaction_id=txn["id"])
    goal = call("upsert_goal", name="Trip", target_amount=100)
    _check_preview(call, db, "delete_goal", Goal, goal["id"], goal_id=goal["id"])
    rule = call("upsert_categorization_rule", pattern="EXAMPLE SHOP", category_id=db.query(Category).first().id)
    _check_preview(call, db, "delete_categorization_rule", CategorizationRule, rule["id"], rule_id=rule["id"])
    loan = accounts["loan"].id
    call("manage_loan_term", account_id=loan, action="create", **TERM)
    extra = call("manage_loan_prepayment", account_id=loan, action="create", prepayment_type="LUMP_SUM",
                 amount=1000, effective_date="2026-06-01")
    _check_preview(call, db, "manage_loan_prepayment", LoanPrepayment, extra["id"],
                   account_id=loan, action="delete", prepayment_id=extra["id"])
    # Only deleting previews: the rest still needs write access.
    assert "error" in call("manage_loan_prepayment", who="ro", account_id=loan, action="create",
                           prepayment_type="LUMP_SUM", amount=1, effective_date="2026-06-01")


def test_mcp_preview_refuses_what_the_delete_would(env):  # noqa: F811
    from app.models.period_closure import PeriodClosure

    call, db, accounts = env
    hidden = Transaction(account_id=accounts["tfsa_PRIVATE"].id, transaction_date=datetime(2026, 2, 1),
                         raw_payee="Hidden", amount=-5.0)
    locked = Transaction(account_id=accounts["tfsa"].id, transaction_date=datetime(2024, 2, 1),
                         raw_payee="Old", amount=-5.0)
    db.add_all([hidden, locked])
    db.commit()
    db.add(PeriodClosure(year=2024, closed_through=datetime(2024, 12, 31).date(), closed_at=datetime(2025, 1, 2)))
    db.commit()
    assert "not found" in call("delete_transaction", transaction_id=hidden.id)["error"].lower()
    assert "2024" in call("delete_transaction", transaction_id=locked.id)["error"]


def test_tools_that_overwrite_data_say_so():
    import asyncio

    from app.mcp.server import create_mcp_server

    tools = {t.name: t.annotations for t in asyncio.run(create_mcp_server().list_tools())}
    for name in ("upsert_account", "update_transaction", "batch_categorize_transactions", "manage_transfer_link",
                 "upsert_goal", "upsert_categorization_rule", "update_category", "set_budget_item", "upsert_holding"):
        assert tools[name].destructive_hint is True, name
    for name in ("create_transaction", "create_category", "import_transactions", "record_investment_activity"):
        assert tools[name].destructive_hint is False, name


# ------------------------------------------------------------ uploads and counts

CSV = b"Date,Description,Amount\n2026-03-01,EXAMPLE SHOP,-42.50\n"


def _upload(client) -> str:
    res = client.post("/api/ingestion/upload-preview", files={"file": ("pay.csv", io.BytesIO(CSV), "text/csv")})
    assert res.status_code == 200, res.text
    return res.json()["file_id"]


def _files(client) -> set[str]:
    return {f["id"] for f in client.get("/api/ingestion/statement-files").json()}


def test_an_upload_without_an_account_is_only_its_uploaders(as_person, household, db_session):  # noqa: F811
    theirs = _upload(as_person(*ALEX))
    assert theirs in _files(as_person(*ALEX))
    blair = as_person(*BLAIR)
    assert theirs not in _files(blair)
    refused = blair.delete(f"/api/ingestion/statement-files/{theirs}")
    assert refused.status_code == 404
    # The same file from someone else is a record of its own, sharing one stored copy.
    mine = _upload(blair)
    assert mine != theirs and _files(blair) == {mine}
    stored = Path(db_session.get(StatementFile, mine).file_path)
    assert stored.is_file()
    deleted = blair.delete(f"/api/ingestion/statement-files/{mine}")
    assert deleted.status_code == 204
    assert stored.is_file()
    deleted = as_person(*ALEX).delete(f"/api/ingestion/statement-files/{theirs}")
    assert deleted.status_code == 204
    assert not stored.exists()


def test_a_file_tied_to_an_account_follows_that_account(as_person, household, db_session):  # noqa: F811
    for key in ("Joint", "Alex Secret"):
        db_session.add(StatementFile(id=key, account_id=household[key], filename="f", file_path=key, file_hash=key,
                                     mime_type="text/csv", file_size=1, created_by="cognito:alex-sub"))
    db_session.commit()
    assert _files(as_person(*BLAIR)) == {"Joint"}
    assert _files(as_person(*ALEX)) == {"Joint", "Alex Secret"}


def _add_txn(db, account_id: str, when: datetime) -> None:
    txn = Transaction(account_id=account_id, transaction_date=when, raw_payee="x", amount=-1.0)
    txn.splits.append(TransactionSplit(amount=-1.0))
    db.add(txn)


def test_closed_year_counts_cover_only_what_the_person_sees(as_person, household, db_session):  # noqa: F811
    _add_txn(db_session, household["Joint"], datetime(2024, 3, 1))
    _add_txn(db_session, household["Joint"], datetime(2025, 3, 1))
    _add_txn(db_session, household["Alex Secret"], datetime(2024, 12, 31, 23, 0))
    db_session.commit()
    closed = as_person(*ALEX).post("/api/periods/2024/close")
    assert closed.status_code == 200
    assert closed.json()["row_counts"] == {"transactions": 2}
    blair = as_person(*BLAIR).get("/api/periods").json()["closures"][0]
    assert blair["row_counts"] == {"transactions": 1}


def test_a_household_owner_does_not_learn_of_hidden_accounts_by_closing(as_person, household, db_session):  # noqa: F811
    _add_txn(db_session, household["Alex Secret"], datetime(2024, 3, 1))
    db_session.get(AppUser, "cognito:blair-sub").role = "OWNER"
    db_session.commit()
    closed = as_person(*BLAIR).post("/api/periods/2024/close")
    assert closed.status_code == 200
    assert closed.json()["row_counts"] == {"transactions": 0}


def test_a_passphrase_household_keeps_the_full_counts(client, db_session):
    account = Account(name="Main", type=AccountType.CHECKING)
    db_session.add(account)
    db_session.flush()
    _add_txn(db_session, account.id, datetime(2024, 3, 1))
    db_session.commit()
    counts = client.post("/api/periods/2024/close").json()["row_counts"]
    assert counts["transactions"] == 1 and "accounts" in counts


def test_a_viewer_is_not_asked_for_a_welcome_they_cannot_save(as_person):  # noqa: F811
    as_person("owner-sub").get("/api/people/me")
    me = as_person("stranger-sub").get("/api/people/me").json()
    assert me["role"] == "VIEWER" and me["needs_welcome"] is False
