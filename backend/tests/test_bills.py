"""Bills: the merge with what people said, who sees what, writes and the MCP tools."""
from datetime import datetime, time, timedelta

import pytest
from sqlalchemy import select

from app.core import clock
from app.core.household import current_household_id
from app.core.visibility import unrestricted
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.fx_rate import FxRate
from app.models.recurring_item import Cadence, RecurringItem
from app.models.transaction import Transaction, TransactionSplit
from app.services.bills import service
from app.services.bills.schedule import occurrence
from app.services.bills.service import forecast_bills
from tests.b_query_counter import count_queries
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_tool_fixes import _call
from tests.test_mcp_tools import _rpc, mcp_env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

ALEX = ("alex-sub", "alex@example.com")
BLAIR = ("blair-sub", "blair@example.com")


def _day(ago: int):
    return clock.today() - timedelta(days=ago)


def _monthly(count: int, ago: int = 5):
    return [occurrence(_day(ago), Cadence.MONTHLY, -i) for i in range(count)][::-1]


def _txns(db, account_id, payee, days, amounts=-15.99, category_id=None) -> list[str]:
    if not isinstance(amounts, list):
        amounts = [amounts] * len(days)
    made = []
    for day, amount in zip(days, amounts, strict=True):
        txn = Transaction(
            account_id=account_id, transaction_date=datetime.combine(day, time(12)), raw_payee=payee, amount=amount
        )
        txn.splits.append(TransactionSplit(amount=amount, category_id=category_id))
        db.add(txn)
        made.append(txn)
    db.commit()
    return [t.id for t in made]


def _category(db, slug="utilities") -> str:
    return db.scalars(select(Category.id).where(Category.slug == slug)).one()


def _listing(client) -> dict:
    res = client.get("/api/bills")
    assert res.status_code == 200, res.text
    return res.json()


def _only(client) -> dict:
    (item,) = _listing(client)["items"]
    return item


def _manual(client, account_id, **changes):
    body = {
        "account_id": account_id, "name": "Rent", "category_id": None, "amount": 1200,
        "cadence": "MONTHLY", "next_date": (clock.today() + timedelta(days=10)).isoformat(), **changes,
    }
    return client.post("/api/bills", json=body)


def _decide(client, item, status):
    return client.post(
        "/api/bills/decisions",
        json={"account_id": item["account_id"], "item_key": item["item_key"], "status": status},
    )


def _rows(db) -> list[RecurringItem]:
    with unrestricted():
        return list(db.scalars(select(RecurringItem)))


def test_a_found_bill(client, db_session, sample_checking_account):
    category = _category(db_session)
    days = _monthly(4)
    _txns(db_session, sample_checking_account.id, "NETFLIX.COM 800-555", days, category_id=category)
    item = _only(client)
    assert item == {
        "id": None, "account_id": sample_checking_account.id, "account_name": "Main Checking",
        "item_key": "netflix", "name": "Netflix", "category_id": category, "amount": 15.99,
        "currency": "CAD", "cadence": "MONTHLY", "status": "FOUND",
        "next_date": occurrence(days[-1], Cadence.MONTHLY, 1).isoformat(), "last_date": days[-1].isoformat(),
        "yearly_cost": 191.88, "amount_varies": False, "previous_amount": None, "increased_on": None,
        "has_stopped": False, "charge_count": 4,
    }
    body = _listing(client)
    assert (body["monthly_total"], body["yearly_total"], body["currency"]) == (15.99, 191.88, "CAD")


def test_transfers_income_and_loan_charges_are_not_bills(
    client, db_session, sample_checking_account, sample_mortgage_account
):
    days = _monthly(4)
    transfer = db_session.scalars(select(Category.id).where(Category.type == "TRANSFER")).first()
    _txns(db_session, sample_checking_account.id, "TO SAVINGS", days, -500.0, category_id=transfer)
    _txns(db_session, sample_checking_account.id, "PAYROLL", days, 2000.0)
    linked = _txns(db_session, sample_checking_account.id, "CARD PAYMENT", days, -300.0)
    partners = _txns(db_session, sample_checking_account.id, "CARD PAYMENT IN", days, 300.0)
    for one, two in zip(linked, partners, strict=True):
        db_session.get(Transaction, one).transfer_transaction_id = two
    db_session.commit()
    _txns(db_session, sample_mortgage_account.id, "INTEREST", days, -900.0)
    assert _listing(client)["items"] == []


def test_stopped_bills_are_listed_but_not_counted(client, db_session, sample_checking_account):
    _txns(db_session, sample_checking_account.id, "GYM", _monthly(5, ago=90))
    item = _only(client)
    assert item["has_stopped"] is True and item["next_date"] is None
    assert _listing(client)["yearly_total"] == 0
    assert forecast_bills(db_session, clock.today()) == []


def test_confirm_dismiss_and_undo(client, db_session, sample_checking_account):
    ids = _txns(db_session, sample_checking_account.id, "NETFLIX", _monthly(4))
    item = _only(client)
    confirmed = _decide(client, item, "CONFIRMED")
    assert confirmed.status_code == 200, confirmed.text
    bill_id = confirmed.json()["id"]
    assert _decide(client, item, "CONFIRMED").json()["id"] == bill_id
    assert len(_rows(db_session)) == 1
    assert _rows(db_session)[0].amount_cents == -1599

    res = client.put(f"/api/bills/{bill_id}", json={"name": " Films ", "cadence": "ANNUAL", "category_id": None})
    assert res.status_code == 200, res.text
    assert (res.json()["name"], res.json()["cadence"], res.json()["yearly_cost"]) == ("Films", "ANNUAL", 15.99)
    for change in ({"amount": 3}, {"next_date": clock.today().isoformat()}):
        refused = client.put(f"/api/bills/{bill_id}", json=change)
        assert refused.status_code == 422 and "entered by hand" in refused.json()["detail"]
    assert client.put(f"/api/bills/{bill_id}", json={"category_id": "nope"}).status_code == 404

    dismissed = _decide(client, item, "DISMISSED").json()
    assert (dismissed["status"], dismissed["id"], dismissed["name"]) == ("DISMISSED", bill_id, "Films")
    body = _listing(client)
    assert body["items"][0]["status"] == "DISMISSED" and body["yearly_total"] == 0
    assert forecast_bills(db_session, clock.today()) == []
    assert client.put(f"/api/bills/{bill_id}", json={"name": "x"}).status_code == 422

    assert client.delete(f"/api/bills/{bill_id}").status_code == 204
    assert client.delete(f"/api/bills/{bill_id}").status_code == 404
    assert _only(client)["status"] == "FOUND"
    (bill,) = forecast_bills(db_session, clock.today())
    assert bill.amount_cents == -1599 and bill.transaction_ids == set(ids)

    unknown = {"account_id": sample_checking_account.id, "item_key": "nothing", "status": "CONFIRMED"}
    assert client.post("/api/bills/decisions", json=unknown).status_code == 404


def test_two_people_deciding_at_once(client, db_session, sample_checking_account, monkeypatch):
    _txns(db_session, sample_checking_account.id, "NETFLIX", _monthly(4))
    item = _only(client)
    first = _decide(client, item, "CONFIRMED").json()["id"]
    real, calls = service._row_by_key, []

    def late(db, *args):
        calls.append(args)
        return None if len(calls) == 1 else real(db, *args)

    monkeypatch.setattr(service, "_row_by_key", late)
    res = _decide(client, item, "DISMISSED")
    assert res.status_code == 200, res.text
    assert (res.json()["id"], res.json()["status"]) == (first, "DISMISSED")
    assert len(_rows(db_session)) == 1


def test_a_confirmed_bill_outlives_its_history(client, db_session, sample_checking_account):
    ids = _txns(db_session, sample_checking_account.id, "NETFLIX", _monthly(3))
    bill_id = _decide(client, _only(client), "CONFIRMED").json()["id"]
    # Too few charges to be found now: the ones left are still its history.
    db_session.delete(db_session.get(Transaction, ids[0]))
    db_session.commit()
    item = _only(client)
    assert (item["id"], item["charge_count"], item["last_date"]) == (bill_id, 2, _monthly(3)[-1].isoformat())
    for txn_id in ids[1:]:
        db_session.delete(db_session.get(Transaction, txn_id))
    db_session.commit()
    item = _only(client)
    assert (item["charge_count"], item["last_date"], item["amount"]) == (0, None, 15.99)
    assert item["has_stopped"] is False and item["next_date"] is not None


def test_a_decision_stays_with_its_price(client, db_session, sample_checking_account):
    account = sample_checking_account.id
    cheap = _txns(db_session, account, "SHOP STREAMING", _monthly(5), -8.0)
    _txns(db_session, account, "SHOP STREAMING", _monthly(5), -25.0)
    items = sorted(_listing(client)["items"], key=lambda i: i["amount"])
    assert [i["item_key"] for i in items] == ["shop streaming", "shop streaming ~2"]
    assert _decide(client, items[1], "DISMISSED").status_code == 200
    for txn_id in cheap:
        db_session.delete(db_session.get(Transaction, txn_id))
    db_session.commit()
    item = _only(client)
    assert (item["amount"], item["status"], item["item_key"]) == (25.0, "DISMISSED", "shop streaming ~2")


def test_manual_bills_and_their_validation(client, db_session, sample_checking_account):
    res = _manual(client, sample_checking_account.id, name="  Rent  ")
    assert res.status_code == 201, res.text
    bill = res.json()
    assert (bill["status"], bill["name"], bill["amount"], bill["yearly_cost"]) == ("MANUAL", "Rent", 1200, 14400)
    assert bill["has_stopped"] is False and bill["charge_count"] == 0 and bill["last_date"] is None
    assert _rows(db_session)[0].amount_cents == -120000

    later = (clock.today() + timedelta(days=40)).isoformat()
    res = client.put(f"/api/bills/{bill['id']}", json={"amount": 1300.5, "next_date": later})
    assert (res.json()["amount"], res.json()["next_date"]) == (1300.5, later)

    for bad in (
        {"amount": 0}, {"amount": -5}, {"amount": 10_000_001}, {"name": "  "}, {"name": "x" * 256},
        {"next_date": "2000-01-01"}, {"next_date": "2999-01-01"}, {"cadence": "DAILY"},
    ):
        assert _manual(client, sample_checking_account.id, **bad).status_code == 422, bad
    assert _manual(client, "nope").status_code == 404
    assert _manual(client, sample_checking_account.id, category_id="nope").status_code == 404
    key = {"account_id": sample_checking_account.id, "item_key": bill["item_key"], "status": "DISMISSED"}
    assert client.post("/api/bills/decisions", json=key).status_code == 422

    account = db_session.get(Account, sample_checking_account.id)
    account.current_balance = 0
    account.is_active = False
    db_session.commit()
    assert _listing(client)["items"] == []
    refused = _manual(client, sample_checking_account.id)
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "account_closed"


@pytest.mark.parametrize("name,payee", [("Netflix", "NETFLIX.COM"), ("Films", "SOMETHING ELSE")])
def test_a_manual_bill_claims_its_charges(client, db_session, sample_checking_account, name, payee):
    days = _monthly(4, ago=1)
    ids = _txns(db_session, sample_checking_account.id, payee, days)
    due = occurrence(days[-1] + timedelta(days=1), Cadence.MONTHLY, 0)
    res = _manual(
        client, sample_checking_account.id, name=name, amount=15.99, next_date=due.isoformat()
    )
    assert res.status_code == 201, res.text
    item = _only(client)
    assert (item["status"], item["charge_count"], item["last_date"]) == ("MANUAL", 4, days[-1].isoformat())
    # This month's charge already came.
    assert item["next_date"] == occurrence(due, Cadence.MONTHLY, 1).isoformat()
    (bill,) = forecast_bills(db_session, clock.today())
    assert bill.transaction_ids == set(ids) and bill.next_date.isoformat() == item["next_date"]


def test_totals_are_in_the_household_currency(client, db_session, sample_checking_account):
    usd = Account(name="US", type=AccountType.CHECKING, currency="USD")
    eur = Account(name="EU", type=AccountType.CHECKING, currency="EUR")
    db_session.add_all([usd, eur, FxRate(currency="USD", rate=1.5, as_of_date=clock.today(), source="t")])
    db_session.commit()
    for account in (usd, eur):
        assert _manual(client, account.id, amount=10).status_code == 201
    body = _listing(client)
    assert (body["monthly_total"], body["yearly_total"]) == (15.0, 180.0)
    assert body["unconverted_currencies"] == ["EUR"]


def test_people_see_only_bills_of_accounts_they_see_in_detail(as_person, household, db_session):  # noqa: F811
    names = ("Joint", "Alex Savings", "Alex Secret")
    for name in names:
        _txns(db_session, household[name], f"{name} CLUB", _monthly(4))
    alex = as_person(*ALEX)
    items = {i["account_name"]: i for i in _listing(alex)["items"]}
    assert set(items) == set(names)
    secret = _decide(alex, items["Alex Secret"], "CONFIRMED").json()["id"]
    hand = _manual(alex, household["Alex Savings"]).json()["id"]

    blair = as_person(*BLAIR)
    body = _listing(blair)
    assert [i["account_name"] for i in body["items"]] == ["Joint"]
    assert body["yearly_total"] == pytest.approx(191.88)
    for name in ("Alex Savings", "Alex Secret"):
        assert _decide(blair, items[name], "DISMISSED").status_code == 404
        assert _manual(blair, household[name]).status_code == 404
    for bill_id in (secret, hand):
        assert blair.put(f"/api/bills/{bill_id}", json={"name": "x"}).status_code == 404
        assert blair.delete(f"/api/bills/{bill_id}").status_code == 404
    assert len(_rows(db_session)) == 2


def test_viewers_read_bills_but_cannot_change_them(as_person, household, db_session):  # noqa: F811
    _txns(db_session, household["Joint"], "CLUB", _monthly(4))
    alex = as_person(*ALEX)
    bill_id = _manual(alex, household["Joint"]).json()["id"]
    invited(db_session, "val-sub", "val@example.com", role="VIEWER")
    val = as_person("val-sub", "val@example.com")
    items = _listing(val)["items"]
    assert len(items) == 2
    found = next(i for i in items if i["status"] == "FOUND")
    assert _decide(val, found, "CONFIRMED").status_code == 403
    assert _manual(val, household["Joint"]).status_code == 403
    assert val.put(f"/api/bills/{bill_id}", json={"name": "x"}).status_code == 403
    assert val.delete(f"/api/bills/{bill_id}").status_code == 403


def test_queries_do_not_grow_with_rows(client, db_session, sample_checking_account):
    def measure() -> int:
        with count_queries(db_session) as statements:
            _listing(client)
        return len(statements)

    _txns(db_session, sample_checking_account.id, "NETFLIX", _monthly(4))
    _manual(client, sample_checking_account.id)
    few = measure()
    for i in range(8):
        _txns(db_session, sample_checking_account.id, f"PAYEE {chr(65 + i) * 3}", _monthly(6), -20.0 - i)
        _manual(client, sample_checking_account.id, name=f"Manual {i}")
    assert measure() == few


def test_categories_count_and_release_bills(client, db_session, sample_checking_account):
    source = client.post("/api/categories", json={"name": "Streaming", "type": "EXPENSE"}).json()["id"]
    target = client.post("/api/categories", json={"name": "Fun", "type": "EXPENSE"}).json()["id"]
    assert _manual(client, sample_checking_account.id, category_id=source).status_code == 201
    assert client.get(f"/api/categories/{source}/usage").json()["bills"] == 1
    preview = client.get(f"/api/categories/{source}/merge-preview", params={"target_id": target}).json()
    assert preview["bills"] == 1
    assert client.post(f"/api/categories/{source}/merge", json={"target_id": target}).status_code == 200
    assert _only(client)["category_id"] == target
    assert client.delete(f"/api/categories/{target}").status_code == 204
    assert _only(client)["category_id"] is None


def test_payment_due_day(client):
    card = client.post("/api/accounts", json={"name": "Visa", "type": "CREDIT_CARD", "payment_due_day": 21}).json()
    assert card["payment_due_day"] == 21
    url = f"/api/accounts/{card['id']}"
    assert client.put(url, json={"name": "Visa 2"}).json()["payment_due_day"] == 21
    assert client.put(url, json={"payment_due_day": None}).json()["payment_due_day"] is None
    for bad in (0, 32):
        assert client.put(url, json={"payment_due_day": bad}).status_code == 422
    assert client.put(url, json={"payment_due_day": 5}).json()["payment_due_day"] == 5
    assert client.put(url, json={"type": "CHECKING"}).json()["payment_due_day"] is None
    other = client.post("/api/accounts", json={"name": "Chq", "type": "CHECKING", "payment_due_day": 3}).json()
    assert other["payment_due_day"] is None


def test_totals_only_access_hides_the_due_day(as_person, household):  # noqa: F811
    alex = as_person(*ALEX)
    made = alex.post("/api/accounts", json={
        "name": "Alex Visa", "type": "CREDIT_CARD", "visibility": "TOTALS", "payment_due_day": 9,
        "owner_member_ids": [household["alex"]],
    })
    assert made.status_code == 201, made.text
    seen = {a["id"]: a for a in as_person(*BLAIR).get("/api/accounts").json()}
    assert seen[made.json()["id"]]["redacted"] and seen[made.json()["id"]]["payment_due_day"] is None


def test_mcp_tools(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    _txns(db_session, checking.id, "NETFLIX", _monthly(4))
    (found,) = _call(client, token, "list_bills", {})["items"]
    keys = {"account_id": checking.id, "item_key": found["item_key"]}
    confirmed = _call(client, token, "manage_bill", {"action": "confirm", **keys})
    assert confirmed["status"] == "CONFIRMED"
    updated = _call(client, token, "manage_bill", {"action": "update", "bill_id": confirmed["id"], "name": "TV"})
    assert updated["name"] == "TV"
    assert _call(client, token, "manage_bill", {"action": "dismiss", **keys})["status"] == "DISMISSED"
    assert _call(client, token, "manage_bill", {"action": "remove", "bill_id": confirmed["id"]})["removed"]
    added = _call(client, token, "manage_bill", {
        "action": "add", "account_id": checking.id, "name": "Rent", "amount": 900, "cadence": "MONTHLY",
        "next_date": clock.today().isoformat(),
    })
    assert added["amount"] == 900
    failed = _rpc(client, token, "tools/call", {
        "name": "manage_bill", "arguments": {"action": "remove", "bill_id": "nope"}
    }).json()["result"]
    assert failed["isError"] and "Bill not found" in failed["content"][0]["text"]

    account = _call(client, token, "upsert_account", {"name": "Card", "type": "CREDIT_CARD", "payment_due_day": 4})
    assert account["payment_due_day"] == 4
    cleared = _call(client, token, "upsert_account", {"account_id": account["id"], "payment_due_day": 0})
    assert cleared["payment_due_day"] is None
    assert current_household_id(db_session)
