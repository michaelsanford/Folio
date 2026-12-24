"""Regressions: rule updates, batch categorization learning, and search offsets over MCP."""
from __future__ import annotations

import json
from datetime import datetime

from app.models.category import Category
from app.models.rule import CategorizationRule
from app.models.transaction import Transaction, TransactionSplit
from tests.test_mcp_tools import _rpc, mcp_env  # noqa: F401  (fixture)


def _call(client, token: str, name: str, arguments: dict):
    result = _rpc(client, token, "tools/call", {"name": name, "arguments": arguments}).json()["result"]
    assert result.get("isError") is not True, result
    return json.loads(result["content"][0]["text"])


def _category(db, slug: str) -> str:
    return db.query(Category).filter(Category.slug == slug).one().id


def _txns(db, account_id: str, count: int, when: datetime | None = None) -> list[Transaction]:
    """``count`` expenses, newest first; all on one instant when ``when`` is given."""
    rows = [
        Transaction(
            account_id=account_id,
            transaction_date=when or datetime(2026, 3, 28 - i),
            created_at=when or datetime(2026, 3, 28 - i),
            raw_payee=f"SHOP {i}",
            normalized_payee=f"Shop {i}",
            amount=-(i + 1),
        )
        for i in range(count)
    ]
    db.add_all(rows)
    db.commit()
    return rows


def test_updating_a_rule_keeps_the_fields_left_out(mcp_env, db_session):  # noqa: F811
    client, token, _ = mcp_env
    created = _call(client, token, "upsert_categorization_rule", {
        "pattern": "CORNER BAKERY",
        "category_id": _category(db_session, "groceries"),
        "pattern_type": "STARTS_WITH",
        "priority": 42,
        "is_active": False,
    })

    updated = _call(client, token, "upsert_categorization_rule", {
        "rule_id": created["id"],
        "category_id": _category(db_session, "restaurants"),
    })
    assert updated["category_id"] == _category(db_session, "restaurants")
    assert (updated["pattern_type"], updated["priority"], updated["is_active"]) == ("STARTS_WITH", 42, False)

    updated = _call(client, token, "upsert_categorization_rule", {
        "rule_id": created["id"], "pattern_type": "exact", "priority": 0, "is_active": True,
    })
    assert (updated["pattern_type"], updated["priority"], updated["is_active"]) == ("EXACT", 0, True)


def test_creating_a_rule_applies_the_defaults(mcp_env, db_session):  # noqa: F811
    client, token, _ = mcp_env
    created = _call(client, token, "upsert_categorization_rule", {
        "pattern": "HARBOUR FISH", "category_id": _category(db_session, "groceries"),
    })
    assert (created["pattern_type"], created["priority"], created["is_active"]) == ("CONTAINS", 10, True)


def test_batch_categorize_learns_rules_only_when_asked(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    groceries = _category(db_session, "groceries")
    first, second = _txns(db_session, checking.id, 2)
    before = db_session.query(CategorizationRule).count()

    result = _call(client, token, "batch_categorize_transactions", {
        "transaction_ids": [first.id], "category_id": groceries, "create_rule": False,
    })
    assert result["updated_count"] == 1
    assert db_session.query(CategorizationRule).count() == before

    # The tool's own default is to learn.
    _call(client, token, "batch_categorize_transactions", {
        "transaction_ids": [second.id], "category_id": groceries,
    })
    assert db_session.query(CategorizationRule).count() == before + 1


def test_search_offset_is_exact(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    ids = [t.id for t in _txns(db_session, checking.id, 7)]

    data = _call(client, token, "search_transactions", {"offset": 3, "limit": 2})
    assert [t["id"] for t in data["items"]] == ids[3:5]
    assert (data["offset"], data["page"], data["limit"], data["total_count"]) == (3, 2, 2, 7)
    assert data["has_more"] is True
    assert data["matching_sum"] == -28.0

    last = _call(client, token, "search_transactions", {"offset": 5, "limit": 2})
    assert [t["id"] for t in last["items"]] == ids[5:]
    assert last["has_more"] is False

    past = _call(client, token, "search_transactions", {"offset": 9, "limit": 2})
    assert past["items"] == []
    assert past["has_more"] is False


def test_search_slices_are_stable_when_dates_tie(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    ids = {t.id for t in _txns(db_session, checking.id, 6, when=datetime(2026, 3, 1))}

    seen = [
        t["id"]
        for offset in (0, 1, 4)
        for t in _call(client, token, "search_transactions", {
            "offset": offset, "limit": {0: 1, 1: 3, 4: 2}[offset],
        })["items"]
    ]
    assert len(seen) == 6
    assert set(seen) == ids


def test_search_offset_counts_transactions_not_splits(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    groceries = _category(db_session, "groceries")
    rows = _txns(db_session, checking.id, 3)
    for txn in rows:
        txn.splits = [
            TransactionSplit(category_id=groceries, amount=txn.amount / 2),
            TransactionSplit(category_id=groceries, amount=txn.amount / 2),
        ]
    db_session.commit()

    data = _call(client, token, "search_transactions", {"category_id": groceries, "offset": 1, "limit": 2})
    assert [t["id"] for t in data["items"]] == [rows[1].id, rows[2].id]
    assert data["total_count"] == 3
    assert data["has_more"] is False
