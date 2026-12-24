"""Budgets: foreign spending is converted, and only real months are accepted."""
from datetime import datetime

import pytest

from app.models.account import Account, AccountType
from app.models.budget import Budget, BudgetItem
from app.models.category import Category, CategoryType
from app.models.transaction import Transaction, TransactionSplit
from app.services.fx import record_rate


@pytest.fixture
def travel(db_session):
    category = Category(name="Trips", slug="trips-x", type=CategoryType.EXPENSE, is_budgeted=True, is_rollover=True)
    account = Account(name="US card", type=AccountType.CREDIT_CARD, currency="USD")
    db_session.add_all([category, account])
    db_session.commit()
    for month in (3, 4):
        txn = Transaction(account_id=account.id, transaction_date=datetime(2026, month, 9), raw_payee="HOTEL", amount=-100)
        txn.splits.append(TransactionSplit(amount=-100, category_id=category.id))
        db_session.add(txn)
        budget = Budget(year=2026, month=month)
        budget.items.append(BudgetItem(category_id=category.id, planned_amount=300))
        db_session.add(budget)
    db_session.commit()
    return category


def _april(client, category):
    body = client.get("/api/budgets/2026/4").json()
    return body, next(i for i in body["items"] if i["category_id"] == category.id)


def test_foreign_spending_and_its_rollover_are_converted(client, db_session, travel):
    record_rate(db_session, "USD", 1.5)
    db_session.commit()
    body, item = _april(client, travel)
    assert (item["actual_amount"], item["rollover_amount"], item["remaining_amount"]) == (150.0, 150.0, 300.0)
    assert body["total_actual_expense"] == 150.0
    assert body["unconverted_currencies"] == []


def test_spending_with_no_rate_is_left_out_and_named(client, travel):
    body, item = _april(client, travel)
    assert (item["actual_amount"], item["rollover_amount"]) == (0.0, 300.0)
    assert body["unconverted_currencies"] == ["USD"]


@pytest.mark.parametrize("path", ["1999/5", "2101/5", "2026/0", "2026/13"])
def test_impossible_months_are_refused(client, db_session, travel, path):
    assert client.get(f"/api/budgets/{path}").status_code == 422
    res = client.post(f"/api/budgets/{path}/items", json={"category_id": travel.id, "planned_amount": 5})
    assert res.status_code == 422
    assert db_session.query(Budget).count() == 2


def test_a_stored_impossible_month_does_not_break_the_others(client, db_session, travel):
    bad = Budget(year=2026, month=0)
    bad.items.append(BudgetItem(category_id=travel.id, planned_amount=5))
    db_session.add(bad)
    db_session.commit()
    assert client.get("/api/budgets/2026/4").status_code == 200
    assert client.put(f"/api/budgets/{bad.id}", json={"notes": "x"}).status_code == 422
    response = client.delete(f"/api/budgets/{bad.id}/items/{travel.id}")
    assert response.status_code == 422
