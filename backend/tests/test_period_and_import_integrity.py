"""Rollover refunds, reopening closed years in order, and partial imports."""
from app.core.clock import today as household_today
import io
from datetime import datetime

import pytest

from app.core.config import settings
from app.models.account import Account, AccountType
from app.models.category import Category, CategoryType
from app.models.period_closure import PeriodClosure
from app.models.statement_file import StatementFile
from app.models.transaction import Transaction, TransactionSplit

THIS_YEAR = household_today().year


@pytest.fixture(autouse=True)
def archive_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "DATA_DIR", tmp_path)


def _txn(db, account, when, cents, category_id=None):
    txn = Transaction(account_id=account.id, transaction_date=when, raw_payee="X", normalized_payee="X", amount_cents=cents, currency="CAD")
    txn.splits.append(TransactionSplit(category_id=category_id, amount_cents=cents))
    db.add(txn)
    db.commit()


# --- rollover: refunds are not spending ---------------------------------

def test_refund_net_of_spending_carries_over(client, db_session):
    acc = Account(name="Chq", type=AccountType.CHECKING, currency="CAD", current_balance_cents=0)
    cat = Category(name="Gear", slug="gear-rollover-test", type=CategoryType.EXPENSE, is_budgeted=True, is_rollover=True)
    db_session.add_all([acc, cat])
    db_session.commit()
    for month in (4, 5):
        client.post(f"/api/budgets/2026/{month}/items", json={"category_id": cat.id, "planned_amount": 100.0})
    _txn(db_session, acc, datetime(2026, 4, 5, 12), -5000, cat.id)
    _txn(db_session, acc, datetime(2026, 4, 20, 12), 8000, cat.id)  # refund

    m1 = {i["category_id"]: i for i in client.get("/api/budgets/2026/4").json()["items"]}[cat.id]
    m2 = {i["category_id"]: i for i in client.get("/api/budgets/2026/5").json()["items"]}[cat.id]
    assert m1["actual_amount"] == -30.0
    # carry = planned - spent, using the same spent the budget view shows
    assert m2["rollover_amount"] == 100.0 - m1["actual_amount"] == 130.0
    assert m2["available_amount"] == 230.0


# --- reopening closed years ---------------------------------------------

def _close_two(client, db_session, acc):
    a, b = THIS_YEAR - 2, THIS_YEAR - 1
    _txn(db_session, acc, datetime(a, 3, 1), -1000)
    _txn(db_session, acc, datetime(b, 3, 1), -2000)
    assert client.post(f"/api/periods/{a}/close").status_code == 200
    assert client.post(f"/api/periods/{b}/close").status_code == 200
    return a, b


def test_only_latest_closed_year_can_be_reopened(client, db_session, sample_checking_account):
    a, b = _close_two(client, db_session, sample_checking_account)
    res = client.post(f"/api/periods/{a}/reopen")
    assert res.status_code == 409
    assert str(b) in res.json()["detail"]["message"]
    assert db_session.get(PeriodClosure, a).reopened_at is None

    assert client.post(f"/api/periods/{b}/reopen").status_code == 200
    assert client.post(f"/api/periods/{a}/reopen").status_code == 200


def test_close_makes_archive_and_failed_archive_leaves_year_open(client, db_session, sample_checking_account, monkeypatch):
    year = THIS_YEAR - 1
    _txn(db_session, sample_checking_account, datetime(year, 3, 1), -1000)

    import app.api.periods as periods

    def boom(*a, **k):
        raise RuntimeError("disk full")

    real = periods.create_year_archive
    monkeypatch.setattr(periods, "create_year_archive", boom)
    res = client.post(f"/api/periods/{year}/close")
    assert res.status_code == 503
    assert res.json()["detail"]["code"] == "archive_failed"
    db_session.expire_all()
    # still editable: nothing is locked
    assert client.get("/api/periods").json()["closed_through_year"] is None
    row = db_session.get(PeriodClosure, year)
    assert row is None or row.reopened_at is not None

    monkeypatch.setattr(periods, "create_year_archive", real)
    ok = client.post(f"/api/periods/{year}/close")
    assert ok.status_code == 200, ok.text
    assert ok.json()["archive_available"] is True
    assert client.get("/api/periods").json()["closed_through_year"] == year


# --- partial imports ----------------------------------------------------

def test_failed_later_batch_keeps_balance_and_file_count_true(client, db_session, sample_checking_account, monkeypatch):
    import app.api.ingestion as ingestion

    monkeypatch.setattr(ingestion, "IMPORT_BATCH_ROWS", 2)

    def explode(db, learned):
        raise RuntimeError("simulated failure on the last batch")

    monkeypatch.setattr(ingestion, "auto_learn_rules_bulk", explode)

    csv = b"Date,Description,Amount\n" + b"".join(
        f"2026-03-0{i + 1},SHOP {i},-{10 + i}.00\n".encode() for i in range(5)
    )
    preview = client.post(
        "/api/ingestion/upload-preview",
        data={"account_id": sample_checking_account.id},
        files={"file": ("s.csv", io.BytesIO(csv), "text/csv")},
    ).json()
    file_id = preview["file_id"]
    items = [
        {k: it[k] for k in ("transaction_date", "raw_payee", "normalized_payee", "amount", "import_hash")}
        for it in preview["items"]
    ]
    assert len(items) == 5

    res = client.post("/api/ingestion/commit", json={
        "account_id": sample_checking_account.id, "statement_file_id": file_id, "items": items,
    })
    assert res.status_code == 500
    assert "already saved" in res.json()["detail"]

    db_session.expire_all()
    saved = db_session.query(Transaction).filter(Transaction.account_id == sample_checking_account.id).all()
    assert len(saved) == 4
    account = db_session.get(Account, sample_checking_account.id)
    assert account.current_balance_cents == sum(t.amount_cents for t in saved)
    assert db_session.get(StatementFile, file_id).transaction_count == 4
