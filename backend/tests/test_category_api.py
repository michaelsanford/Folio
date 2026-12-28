"""The category endpoints behind the Categories section: names, usage, merge."""
from datetime import datetime

import pytest

from app.core.visibility import clear_viewer
from app.models.budget import BudgetItem
from app.models.category import Category, CategoryType
from app.models.rule import CategorizationRule
from app.models.transaction import TransactionSplit
from app.services.categories.merge import HIDDEN_ACCOUNTS_NOTE
from tests.test_mcp_categories_budgets import _category, _close, _private_account, _spend, _used_pair
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture


def _usage(client, category_id):
    return client.get(f"/api/categories/{category_id}/usage")


def _preview(client, source_id, target_id):
    return client.get(f"/api/categories/{source_id}/merge-preview", params={"target_id": target_id})


def _merge(client, source_id, target_id):
    return client.post(f"/api/categories/{source_id}/merge", json={"target_id": target_id})


def test_usage_counts_what_uses_a_category(client, db_session):
    source, _target = _used_pair(db_session)
    resp = _usage(client, source.id)
    assert resp.status_code == 200
    assert resp.json() == {
        "transactions": 0,
        "categorization_rules": 1,
        "budget_lines": 2,
        "goals": 2,
        "bills": 0,
        "blocked_by_closed_year": None,
        "built_in": False,
        "note": HIDDEN_ACCOUNTS_NOTE,
    }
    assert _usage(client, "missing").status_code == 404


def test_built_in_categories_are_flagged(client, db_session):
    groceries = db_session.query(Category).filter(Category.slug == "groceries").one()
    assert _usage(client, groceries.id).json()["built_in"] is True
    other = _category(db_session, "Mine", "mine")
    assert _preview(client, groceries.id, other.id).json()["built_in"] is True
    assert _preview(client, other.id, groceries.id).json()["built_in"] is False


def test_merge_preview_then_merge(client, db_session):
    source, target = _used_pair(db_session)
    source_id, target_id = source.id, target.id
    _spend(db_session, _private_account(db_session), source, datetime(2026, 11, 3))

    preview = _preview(client, source_id, target_id).json()
    assert preview["source"]["name"] == "Old Treats"
    assert preview["target"]["name"] == "Treats"
    assert (preview["budget_lines"], preview["budget_lines_combined"], preview["goals"]) == (2, 1, 2)
    assert preview["note"] == HIDDEN_ACCOUNTS_NOTE
    assert db_session.get(Category, source_id) is not None

    resp = _merge(client, source_id, target_id)
    assert resp.status_code == 200
    assert resp.json()["id"] == target_id
    db_session.expire_all()
    assert db_session.get(Category, source_id) is None
    assert {s.category_id for s in db_session.query(TransactionSplit)} == {target_id}
    assert db_session.query(CategorizationRule).filter(CategorizationRule.category_id == source_id).count() == 0
    assert db_session.query(BudgetItem).filter(BudgetItem.category_id == source_id).count() == 0


@pytest.mark.parametrize("call", [_preview, _merge])
def test_merge_refusals(client, db_session, call):
    source = _category(db_session, "Aa", "aa")
    income = _category(db_session, "Bb", "bb", CategoryType.INCOME)
    assert call(client, source.id, source.id).status_code == 422
    assert call(client, source.id, income.id).status_code == 422
    assert call(client, source.id, "missing").status_code == 404
    assert call(client, "missing", source.id).status_code == 404


def test_merge_is_refused_for_a_closed_year(client, db_session):
    source, target = _used_pair(db_session)
    account = _private_account(db_session)
    _spend(db_session, account, source, datetime(2024, 5, 1))
    _close(db_session, 2024)
    clear_viewer()

    assert _usage(client, source.id).json()["blocked_by_closed_year"] == 2024
    resp = _merge(client, source.id, target.id)
    assert resp.status_code == 409
    assert "can't be merged" in resp.json()["detail"]["message"]
    db_session.expire_all()
    assert db_session.get(Category, source.id) is not None


def test_names_that_differ_only_in_case_or_punctuation_clash(client, db_session):
    made = client.post("/api/categories", json={"name": "  Board Games "})
    assert made.status_code == 201
    assert made.json()["name"] == "Board Games"

    for name in ("board games", "Board-Games", "BOARD  GAMES!"):
        resp = client.post("/api/categories", json={"name": name})
        assert resp.status_code == 409
        assert "Board Games" in resp.json()["detail"]
    assert client.post("/api/categories", json={"name": "  !! "}).status_code == 422

    other = client.post("/api/categories", json={"name": "Puzzles"}).json()
    assert client.put(f"/api/categories/{other['id']}", json={"name": "board games"}).status_code == 409
    assert client.put(f"/api/categories/{other['id']}", json={"name": " ?? "}).status_code == 422
    renamed = client.put(f"/api/categories/{other['id']}", json={"name": " Jigsaws "})
    assert (renamed.status_code, renamed.json()["name"]) == (200, "Jigsaws")


def test_categories_that_already_clash_stay_editable(client, db_session):
    first = _category(db_session, "Treats", "treats-a")
    _category(db_session, "treats", "treats-b")
    url = f"/api/categories/{first.id}"
    assert client.put(url, json={"is_rollover": True}).status_code == 200
    assert client.put(url, json={"name": "Treats", "color": "teal"}).status_code == 200
    assert client.put(url, json={"name": "TREATS"}).status_code == 200


def test_counts_leave_out_others_private_accounts_and_viewers_cannot_merge(as_person, db_session):
    as_person("owner-sub").get("/api/people/me")
    source = _category(db_session, "Aa", "aa")
    target = _category(db_session, "Bb", "bb")
    _spend(db_session, _private_account(db_session), source, datetime(2026, 11, 3))
    invited(db_session, "member-sub")
    invited(db_session, "viewer-sub", role="VIEWER")

    viewer = as_person("viewer-sub")
    res = viewer.post(f"/api/categories/{source.id}/merge", json={"target_id": target.id})
    assert res.status_code == 403 and res.json()["detail"]["code"] == "read_only"

    member = as_person("member-sub")
    for path in ("usage", f"merge-preview?target_id={target.id}"):
        body = member.get(f"/api/categories/{source.id}/{path}").json()
        assert body["transactions"] == 0
        assert body["note"] == HIDDEN_ACCOUNTS_NOTE
