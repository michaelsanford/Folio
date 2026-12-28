"""Tags: names, who sees what, closed years, bulk edits and the MCP tools."""
from datetime import date, datetime

import pytest
from sqlalchemy import select

from app.core.period_lock import PeriodClosedError
from app.core.visibility import unrestricted
from app.models.account import Account
from app.models.category import Category
from app.models.period_closure import PeriodClosure
from app.models.tag import Tag, TransactionTag
from app.models.transaction import Transaction, TransactionSplit
from app.services import tags as tag_service
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_tool_fixes import _call
from tests.test_mcp_tools import _rpc, mcp_env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

ALEX = ("alex-sub", "alex@example.com")
BLAIR = ("blair-sub", "blair@example.com")


def _txn(db, account_id, when=datetime(2026, 3, 1), payee="Shop", amount=-10.0) -> str:
    txn = Transaction(account_id=account_id, transaction_date=when, raw_payee=payee, amount=amount)
    txn.splits.append(TransactionSplit(amount=amount))
    db.add(txn)
    db.commit()
    return txn.id


def _tag(client, name="Trip", color=None) -> str:
    res = client.post("/api/tags", json={"name": name, "color": color})
    assert res.status_code == 201, res.text
    return res.json()["id"]


def _close(db, year=2024):
    db.add(PeriodClosure(year=year, closed_through=date(year, 12, 31), closed_at=datetime(year + 1, 1, 2)))
    db.commit()


def _links(db) -> int:
    with unrestricted():
        return len(db.scalars(select(TransactionTag.id)).all())


def test_names_are_one_tag_whatever_their_case_and_spacing(client):
    res = client.post("/api/tags", json={"name": "  Tax   Claim ", "color": "teal"})
    assert res.status_code == 201
    first = res.json()
    assert first == {"id": first["id"], "name": "Tax Claim", "color": "teal", "transaction_count": 0}
    clash = client.post("/api/tags", json={"name": "tax CLAIM"})
    assert clash.status_code == 409
    assert clash.json()["detail"]["code"] == "tag_exists"
    assert clash.json()["detail"]["tag_id"] == first["id"]
    assert "Tax Claim" in clash.json()["detail"]["message"]

    other = _tag(client, "Trip")
    assert client.put(f"/api/tags/{other}", json={"name": "TAX claim"}).status_code == 409
    # Its own name in another case is not a clash, and leaving colour out keeps it.
    renamed = client.put(f"/api/tags/{first['id']}", json={"name": "tax claim"}).json()
    assert (renamed["name"], renamed["color"]) == ("tax claim", "teal")
    assert client.put(f"/api/tags/{first['id']}", json={"color": None}).json()["color"] is None
    assert [t["name"] for t in client.get("/api/tags").json()] == ["tax claim", "Trip"]
    for bad in ("   ", "x" * 51):
        assert client.post("/api/tags", json={"name": bad}).status_code == 422
    assert client.post("/api/tags", json={"name": "Red", "color": "red"}).status_code == 422


def test_transactions_carry_tags_and_filter_by_them(client, db_session, sample_checking_account):
    trip, claim = _tag(client, "Trip", "sky"), _tag(client, "Claim")
    created = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": "2026-03-02T00:00:00",
        "raw_payee": "HOTEL", "amount": -80, "tag_ids": [trip, trip, claim],
    }).json()
    assert [t["name"] for t in created["tags"]] == ["Claim", "Trip"]
    assert created["receipt_count"] == 0
    plain = _txn(db_session, sample_checking_account.id, payee="HOTEL TWO")

    url = f"/api/transactions/{created['id']}"
    assert len(client.put(url, json={"notes": "n"}).json()["tags"]) == 2  # absent: unchanged
    assert [t["id"] for t in client.put(url, json={"tag_ids": [trip]}).json()["tags"]] == [trip]
    assert client.get(url).json()["tags"] == [{"id": trip, "name": "Trip", "color": "sky"}]
    assert client.put(url, json={"tag_ids": ["nope"]}).status_code == 422
    assert client.put(url, json={"tag_ids": [str(i) for i in range(21)]}).status_code == 422

    found = client.get("/api/transactions", params={"tag_id": trip, "search": "hotel", "page_size": 1}).json()
    assert found["total"] == 1 and found["items"][0]["id"] == created["id"]
    assert client.get("/api/transactions", params={"tag_id": trip, "min_size": 500}).json()["total"] == 0
    assert client.get("/api/transactions", params={"search": "hotel"}).json()["total"] == 2
    assert [t["id"] for t in client.get("/api/transactions", params={"search": "two"}).json()["items"]] == [plain]
    assert client.put(url, json={"tag_ids": []}).json()["tags"] == []
    assert _links(db_session) == 0


def test_bulk_add_and_remove_are_idempotent_and_skip_closed_years(client, db_session, sample_checking_account):
    trip, claim = _tag(client, "Trip"), _tag(client, "Claim")
    one = _txn(db_session, sample_checking_account.id)
    old = _txn(db_session, sample_checking_account.id, when=datetime(2024, 5, 1))
    _close(db_session)
    body = {"transaction_ids": [one, old], "add_tag_ids": [trip, claim]}
    for _ in range(2):
        res = client.post("/api/transactions/batch-categorize", json=body)
        assert res.json() == {"updated_count": 1}, res.text
    assert _links(db_session) == 2
    # Tags alone leave the category as it was.
    assert client.get(f"/api/transactions/{one}").json()["splits"][0]["category_id"] is None

    groceries = db_session.scalars(select(Category.id).where(Category.slug == "groceries")).one()
    body = {"transaction_ids": [one], "category_id": groceries, "remove_tag_ids": [claim]}
    for _ in range(2):
        assert client.post("/api/transactions/batch-categorize", json=body).status_code == 200
    after = client.get(f"/api/transactions/{one}").json()
    assert [t["id"] for t in after["tags"]] == [trip]
    assert after["splits"][0]["category_id"] == groceries

    for bad in (
        {"transaction_ids": [one]},
        {"transaction_ids": [one], "add_tag_ids": ["nope"]},
        {"transaction_ids": [one], "add_tag_ids": [trip], "remove_tag_ids": [trip]},
    ):
        assert client.post("/api/transactions/batch-categorize", json=bad).status_code == 422


def test_bulk_add_never_overfills_a_transaction(client, db_session, sample_checking_account):
    ids = [_tag(client, f"t{i}") for i in range(21)]
    one = _txn(db_session, sample_checking_account.id)
    two = _txn(db_session, sample_checking_account.id)
    assert client.put(f"/api/transactions/{two}", json={"tag_ids": ids[:20]}).status_code == 200
    res = client.post("/api/transactions/batch-categorize", json={"transaction_ids": [one, two], "add_tag_ids": [ids[20]]})
    assert res.status_code == 422
    assert _links(db_session) == 20


def test_closed_years_lock_tags_but_closed_accounts_do_not(client, db_session, sample_checking_account):
    trip = _tag(client)
    old = _txn(db_session, sample_checking_account.id, when=datetime(2024, 5, 1))
    new = _txn(db_session, sample_checking_account.id)
    account = db_session.get(Account, sample_checking_account.id)
    account.is_active = False
    db_session.commit()
    _close(db_session)

    res = client.put(f"/api/transactions/{old}", json={"tag_ids": [trip]})
    assert res.status_code == 409 and res.json()["detail"]["code"] == "period_closed"
    # The app closes the session after a refusal; the test's one is shared.
    db_session.rollback()
    assert client.put(f"/api/transactions/{new}", json={"tag_ids": [trip]}).status_code == 200
    # Renaming the tag is not a change to the transaction.
    assert client.put(f"/api/tags/{trip}", json={"name": "Journey"}).status_code == 200

    # The lock itself, not only the routes.
    household_id = db_session.scalars(select(Tag.household_id)).first()
    db_session.add(TransactionTag(household_id=household_id, transaction_id=old, tag_id=trip))
    with pytest.raises(PeriodClosedError):
        db_session.flush()


def test_a_tag_used_in_a_closed_year_cannot_be_deleted(client, db_session, sample_checking_account):
    trip = _tag(client)
    old = _txn(db_session, sample_checking_account.id, when=datetime(2024, 5, 1))
    assert client.put(f"/api/transactions/{old}", json={"tag_ids": [trip]}).status_code == 200
    _close(db_session)
    res = client.delete(f"/api/tags/{trip}")
    assert res.status_code == 409 and res.json()["detail"]["code"] == "period_closed"
    assert res.json()["detail"]["year"] == 2024
    assert client.put(f"/api/transactions/{old}", json={"tag_ids": []}).status_code == 409
    db_session.rollback()
    assert _links(db_session) == 1


def test_others_see_no_tagged_rows_or_counts_of_hidden_accounts(
    as_person, household, db_session, monkeypatch  # noqa: F811
):
    def txn_of(name):
        return db_session.scalars(select(Transaction.id).where(Transaction.account_id == household[name])).one()

    secret_txn, totals_txn, joint_txn = txn_of("Alex Secret"), txn_of("Alex Savings"), txn_of("Joint")
    alex = as_person(*ALEX)
    trip = _tag(alex)
    for txn in (secret_txn, totals_txn, joint_txn):
        assert alex.put(f"/api/transactions/{txn}", json={"tag_ids": [trip]}).status_code == 200
    assert alex.get("/api/tags").json()[0]["transaction_count"] == 3

    blair = as_person(*BLAIR)
    assert blair.get("/api/tags").json()[0]["transaction_count"] == 1
    listed = blair.get("/api/transactions", params={"tag_id": trip}).json()
    assert listed["total"] == 1 and listed["items"][0]["id"] == joint_txn
    assert blair.put(f"/api/transactions/{secret_txn}", json={"tag_ids": []}).status_code == 404
    assert blair.post(
        "/api/transactions/batch-categorize", json={"transaction_ids": [secret_txn], "remove_tag_ids": [trip]}
    ).json() == {"updated_count": 0}
    assert _links(db_session) == 3

    # Deleting reaches the hidden ones, a batch at a time.
    from app.core import batching

    monkeypatch.setattr(
        tag_service, "delete_in_batches",
        lambda db, model, *where: batching.delete_in_batches(db, model, *where, batch=1),
    )
    assert blair.delete(f"/api/tags/{trip}").status_code == 204
    assert _links(db_session) == 0
    assert db_session.scalars(select(Tag)).all() == []


def test_viewers_read_tags_but_cannot_change_them(as_person, household, db_session):  # noqa: F811
    trip = _tag(as_person(*ALEX))
    invited(db_session, "val-sub", "val@example.com", role="VIEWER")
    val = as_person("val-sub", "val@example.com")
    assert val.get("/api/tags").status_code == 200
    assert val.post("/api/tags", json={"name": "x"}).status_code == 403
    assert val.put(f"/api/tags/{trip}", json={"name": "x"}).status_code == 403
    assert val.delete(f"/api/tags/{trip}").status_code == 403


def _mcp_error(client, token, name, arguments) -> str:
    result = _rpc(client, token, "tools/call", {"name": name, "arguments": arguments}).json()["result"]
    assert result.get("isError") is True, result
    return result["content"][0]["text"]


def test_mcp_tools_name_tags(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    args = {"account_id": checking.id, "transaction_date": "2026-03-02", "raw_payee": "HOTEL", "amount": -80.0}
    assert "Trip" in _mcp_error(client, token, "create_transaction", {**args, "tags": ["Trip"]})
    assert db_session.query(Transaction).count() == 0

    made = _call(client, token, "create_transaction", {**args, "tags": ["Trip", "trip"], "create_missing_tags": True})
    assert [t["name"] for t in made["tags"]] == ["Trip"]
    trip = made["tags"][0]["id"]
    _txn(db_session, checking.id, payee="OTHER")

    listed = _call(client, token, "list_tags", {})["tags"]
    assert [(t["name"], t["transaction_count"]) for t in listed] == [("Trip", 1)]
    for tag in ("TRIP", trip):
        found = _call(client, token, "search_transactions", {"tag": tag})
        assert found["total_count"] == 1 and found["matching_sum"] == -80.0
        assert found["items"][0]["tags"][0]["id"] == trip
    assert "No tag called" in _mcp_error(client, token, "search_transactions", {"tag": "nope"})

    one = _call(client, token, "get_transaction", {"transaction_id": made["id"]})
    assert one["receipts"] == [] and one["tags"][0]["name"] == "Trip"
    updated = _call(client, token, "update_transaction", {"transaction_id": made["id"], "tags": []})
    assert updated["tags"] == []
