"""Tool results must be complete before the session closes.

The shared fixture keeps one session open for the whole test, which hides
relationships read too late. Here every request gets its own, as in production.
"""
import pytest
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.main import app
from app.models.category import Category
from tests.test_mcp_tool_fixes import _call, _category
from tests.test_mcp_tools import _rpc, mcp_env  # noqa: F401  (fixture)


@pytest.fixture
def closing_env(mcp_env, db_session):  # noqa: F811
    client, token, account = mcp_env
    account_id = account.id
    db_session.commit()

    def own_session():
        db = Session(
            bind=db_session.get_bind(), autoflush=False, join_transaction_mode="create_savepoint"
        )
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = own_session
    return client, token, account_id


def test_rule_create_update_and_list(closing_env, db_session):
    client, token, _ = closing_env
    groceries, restaurants = _category(db_session, "groceries"), _category(db_session, "restaurants")
    db_session.commit()

    created = _call(client, token, "upsert_categorization_rule", {"pattern": "CORNER BAKERY", "category_id": groceries})
    assert created["category"]["id"] == groceries
    updated = _call(client, token, "upsert_categorization_rule", {"rule_id": created["id"], "category_id": restaurants})
    assert updated["category"]["id"] == restaurants
    listed = _call(client, token, "list_categorization_rules", {"search": "corner bakery"})
    assert "CORNER BAKERY" in str(listed)


def test_transaction_category_and_account_tools(closing_env, db_session):
    client, token, account_id = closing_env
    groceries, restaurants = _category(db_session, "groceries"), _category(db_session, "restaurants")
    db_session.commit()

    txn = _call(client, token, "create_transaction", {
        "account_id": account_id, "transaction_date": "2026-03-01", "raw_payee": "CORNER BAKERY",
        "amount": -5, "category_id": groceries,
    })
    assert txn["splits"][0]["category"]["id"] == groceries
    txn = _call(client, token, "update_transaction", {
        "transaction_id": txn["id"], "splits": [{"category_id": restaurants, "amount": -5}],
    })
    assert txn["splits"][0]["category"]["id"] == restaurants
    assert _call(client, token, "get_transaction", {"transaction_id": txn["id"]})["id"] == txn["id"]

    category = _call(client, token, "create_category", {"name": "Closed session"})
    assert _call(client, token, "update_category", {"category_id": category["id"], "name": "Renamed"})["name"] == "Renamed"

    account = _call(client, token, "upsert_account", {"name": "Spare", "type": "SAVINGS"})
    assert _call(client, token, "get_account_details", {"account_id": account["id"]})["id"] == account["id"]
    for tool in ("list_accounts", "list_categories", "list_household_members"):
        result = _rpc(client, token, "tools/call", {"name": tool, "arguments": {}}).json()["result"]
        assert result.get("isError") is not True, result


def test_auto_classify_preview_lists_proposals(closing_env, db_session):
    client, token, account_id = closing_env
    for payee in ("BOULANGERIE DU COIN", "ZZYZX"):
        _call(client, token, "create_transaction", {
            "account_id": account_id, "transaction_date": "2026-03-01", "raw_payee": payee, "amount": -5,
        })

    preview = _call(client, token, "auto_classify_uncategorized", {})
    assert preview["dry_run"] is True and preview["classified_count"] == 1
    [proposal] = preview["proposals"]
    assert proposal["raw_payee"] == "BOULANGERIE DU COIN"
    assert proposal["reason"] and proposal["confidence"] >= 0.75
    assert db_session.get(Category, proposal["category_id"]).slug == "restaurants"

    applied = _call(client, token, "auto_classify_uncategorized", {"dry_run": False})
    assert applied["classified_count"] == 1 and applied["proposals"] == []
