"""Targets carry into unsaved months, which are saved whole on their first edit."""
from datetime import datetime

import pytest

from app.models.account import Account, AccountType
from app.models.budget import Budget, BudgetItem
from app.models.category import Category, CategoryType
from app.models.transaction import Transaction, TransactionSplit
from app.services.budgeting import months

from tests.b_query_counter import count_queries


def _category(db, slug, **kwargs):
    category = Category(name=slug.title(), slug=slug, type=CategoryType.EXPENSE, is_budgeted=True, **kwargs)
    db.add(category)
    db.commit()
    return category


def _budget(db, year, month, items=(), **kwargs):
    budget = Budget(year=year, month=month, **kwargs)
    budget.items = [BudgetItem(category_id=c.id, planned_amount=amount) for c, amount in items]
    db.add(budget)
    db.commit()
    return budget


def _spend(db, category, when, amount):
    account = Account(name="Chq", type=AccountType.CHECKING, currency="CAD")
    txn = Transaction(account=account, transaction_date=when, raw_payee="SHOP", amount=-amount)
    txn.splits.append(TransactionSplit(category_id=category.id, amount=-amount))
    db.add(txn)
    db.commit()


def _get(client, year, month):
    return client.get(f"/api/budgets/{year}/{month}").json()


def _lines(body):
    """category id -> planned, for the lines with a target."""
    return {i["category_id"]: i["planned_amount"] for i in body["items"] if i["planned_amount"]}


def _stored(db, year, month):
    db.expire_all()
    budget = db.query(Budget).filter(Budget.year == year, Budget.month == month).one()
    return {i.category_id: i.planned_amount_cents for i in budget.items}


@pytest.fixture
def pair(db_session):
    return _category(db_session, "aa-carry"), _category(db_session, "bb-carry")


@pytest.fixture
def november(db_session, pair):
    a, b = pair
    _budget(db_session, 2026, 11, [(a, 10.10), (b, 20.20)],
            total_income_target=5000, total_expense_target=9999, notes="November only")
    return a, b


def test_planned_total_is_the_sum_of_the_lines(client, november):
    assert _get(client, 2026, 11)["total_expense_target"] == 30.30


def test_targets_carry_across_years_and_many_months(client, db_session, november):
    a, b = november
    for year, month in ((2026, 12), (2027, 1), (2031, 7)):
        body = _get(client, year, month)
        assert _lines(body) == {a.id: 10.10, b.id: 20.20}
        assert (body["total_income_target"], body["total_expense_target"], body["notes"]) == (5000, 30.30, None)
        assert (body["carried_from_year"], body["carried_from_month"]) == (2026, 11)
        assert body["id"] == months.budget_id_for(year, month)
    for saved_or_earlier in ((2026, 11), (2026, 10)):
        body = _get(client, *saved_or_earlier)
        assert body["carried_from_year"] is None and body["carried_from_month"] is None
    assert _lines(_get(client, 2026, 10)) == {}


def test_impossible_stored_months_are_never_carried(client, db_session, november):
    _budget(db_session, 2026, 13, [(november[0], 777)])
    assert _get(client, 2027, 2)["carried_from_month"] == 11


@pytest.mark.parametrize("items", [1, 0])
def test_a_saved_month_is_shown_as_saved(client, db_session, november, items):
    a, _ = november
    _budget(db_session, 2026, 12, [(a, 5)][:items])
    for month in ((2026, 12), (2027, 1)):
        body = _get(client, *month)
        assert _lines(body) == ({a.id: 5.0} if items else {})
        assert body["total_income_target"] == 0
    assert _get(client, 2026, 12)["carried_from_month"] is None


def test_reading_a_carried_month_writes_nothing(client, db_session, november):
    with count_queries(db_session) as statements:
        _get(client, 2027, 3)
    assert [s for s in statements if s.lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))] == []
    assert db_session.query(Budget).count() == 1


def test_setting_a_target_saves_the_whole_month(client, db_session, november):
    a, b = november
    res = client.post("/api/budgets/2027/1/items", json={"category_id": a.id, "planned_amount": 50})
    assert res.json()["carried_from_month"] is None
    assert (res.json()["total_income_target"], res.json()["notes"]) == (5000, None)
    assert _stored(db_session, 2027, 1) == {a.id: 5000, b.id: 2020}
    assert _stored(db_session, 2026, 11) == {a.id: 1010, b.id: 2020}


def test_updating_by_the_virtual_id_saves_the_whole_month(client, db_session, november):
    a, b = november
    virtual = _get(client, 2027, 1)["id"]
    res = client.put(f"/api/budgets/{virtual}", json={"notes": "New year", "items": [{"category_id": b.id, "planned_amount": 1}]})
    assert res.status_code == 200
    assert (res.json()["id"], res.json()["notes"], res.json()["total_income_target"]) == (virtual, "New year", 5000)
    assert _stored(db_session, 2027, 1) == {a.id: 1010, b.id: 100}


def test_removing_a_carried_line_saves_the_month_without_it(client, db_session, november):
    a, b = november
    virtual = _get(client, 2027, 1)["id"]
    res = client.delete(f"/api/budgets/{virtual}/items/{a.id}")
    assert _lines(res.json()) == {b.id: 20.20}
    assert _stored(db_session, 2027, 1) == {b.id: 2020}
    assert _lines(_get(client, 2027, 2)) == {b.id: 20.20}


def test_removing_what_is_not_carried_writes_nothing(client, db_session, november):
    other = _category(db_session, "cc-carry")
    virtual = _get(client, 2027, 1)["id"]
    assert client.delete(f"/api/budgets/{virtual}/items/{other.id}").status_code == 200
    assert db_session.query(Budget).count() == 1


@pytest.mark.parametrize("edit", ["post", "put"])
def test_a_refused_edit_leaves_the_month_unsaved(client, db_session, november, edit):
    item = {"category_id": "missing", "planned_amount": 1}
    if edit == "post":
        res = client.post("/api/budgets/2027/1/items", json=item)
    else:
        res = client.put(f"/api/budgets/{months.budget_id_for(2027, 1)}", json={"items": [item]})
    assert res.status_code == 404
    assert db_session.query(Budget).count() == 1


def test_a_month_saved_meanwhile_is_edited_not_an_error(client, db_session, november, monkeypatch):
    a, b = november
    _budget(db_session, 2027, 1, [(b, 7)])
    real, stale = months.targets_source, []

    def first_look_misses_it(db, year, month, saved=None):
        if not stale:
            stale.append(True)
            return real(db, 2026, 12, saved)
        return real(db, year, month, saved)

    monkeypatch.setattr(months, "targets_source", first_look_misses_it)
    res = client.post("/api/budgets/2027/1/items", json={"category_id": a.id, "planned_amount": 3})
    assert res.status_code == 200
    assert _stored(db_session, 2027, 1) == {a.id: 300, b.id: 700}


def test_rollover_runs_through_unsaved_months(client, db_session):
    cat = _category(db_session, "roll-carry", is_rollover=True)
    _budget(db_session, 2026, 11, [(cat, 100)])
    _spend(db_session, cat, datetime(2026, 11, 3), 60)  # +40
    _spend(db_session, cat, datetime(2026, 12, 3), 150)  # unsaved: 100 + 40 - 150 = -10
    _budget(db_session, 2027, 2, [(cat, 30)])  # January unsaved: -10 + 100 = 90

    def rollover(year, month):
        return next(i for i in _get(client, year, month)["items"] if i["category_id"] == cat.id)["rollover_amount"]

    assert [rollover(2026, 12), rollover(2027, 1), rollover(2027, 2)] == [40, -10, 90]
    assert rollover(2027, 4) == 150  # March unsaved, carrying February's 30


@pytest.mark.parametrize("month", [10, 11])
def test_rollover_stops_at_a_saved_month_without_the_category(client, db_session, month):
    cat = _category(db_session, "stop-carry", is_rollover=True)
    _budget(db_session, 2026, 9, [(cat, 100)])
    _budget(db_session, 2026, month)
    item = next(i for i in _get(client, 2027, 1)["items"] if i["category_id"] == cat.id)
    assert (item["planned_amount"], item["rollover_amount"]) == (0, 0)
