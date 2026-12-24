"""Deleting accounts, bulk caps, account type changes and archives of deleted accounts."""
from datetime import date, datetime

import pytest
from sqlalchemy import event, text

from app.api.accounts import delete_account_history
from app.core import batching
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.household import HouseholdMember
from app.models.period_closure import PeriodClosure
from app.models.statement_file import StatementFile
from app.models.transaction import Transaction, TransactionSplit


def _account(db, name="Everyday", type=AccountType.CHECKING, **fields):
    account = Account(name=name, type=type, **fields)
    db.add(account)
    db.commit()
    return account


def _txn(db, account, amount=-5.0, when=datetime(2026, 2, 1), payee="Corner shop", **fields):
    txn = Transaction(account_id=account.id, transaction_date=when, raw_payee=payee, amount=amount, **fields)
    txn.splits.append(TransactionSplit(amount=amount))
    db.add(txn)
    db.commit()
    return txn


def test_history_removal_leaves_the_owners_for_the_commit_that_removes_the_account(db_session):
    member = HouseholdMember(name="Robin")
    account = _account(db_session, visibility="PRIVATE", owners=[member])
    _txn(db_session, account)
    delete_account_history(db_session, account)
    # A conflict on the last commit must not leave an ownerless private account.
    db_session.rollback()
    assert account.owner_member_ids == [member.id]


@pytest.mark.parametrize("with_transaction", [False, True])
def test_changing_to_a_liability_keeps_the_entered_balance(client, db_session, with_transaction):
    created = client.post(
        "/api/accounts",
        json={"name": "Card", "type": "CHECKING", "current_balance": 2000, "balance_as_of_date": "2026-01-01"},
    ).json()
    if with_transaction:
        client.post(
            "/api/transactions",
            json={"account_id": created["id"], "transaction_date": "2026-02-01", "raw_payee": "Books", "amount": -100},
        )
    changed = client.put(f"/api/accounts/{created['id']}", json={"type": "CREDIT_CARD"}).json()
    # A purchase adds to what is owed.
    expected = 2100.0 if with_transaction else 2000.0
    assert changed["current_balance"] == expected

    back = client.put(f"/api/accounts/{created['id']}", json={"type": "SAVINGS"}).json()
    assert back["current_balance"] == (1900.0 if with_transaction else 2000.0)


def test_changing_type_without_an_anchor_keeps_the_balance(client, db_session):
    account = _account(db_session, current_balance=300.0)
    changed = client.put(f"/api/accounts/{account.id}", json={"type": "LINE_OF_CREDIT"}).json()
    assert changed["current_balance"] == 300.0


def _close(db, year):
    db.add(PeriodClosure(year=year, closed_through=date(year, 12, 31), closed_at=datetime(year + 1, 1, 5)))
    db.commit()


def test_batch_categorize_commits_in_slices_and_skips_closed_years(client, db_session, monkeypatch):
    account = _account(db_session)
    open_ids = [_txn(db_session, account).id for _ in range(5)]
    closed = _txn(db_session, account, when=datetime(2024, 3, 1))
    _close(db_session, 2024)
    category = db_session.query(Category).first()
    commits = []
    monkeypatch.setattr("app.api.transactions.CATEGORIZE_BATCH", 2)
    event.listen(db_session, "after_commit", lambda _: commits.append(1))

    response = client.post(
        "/api/transactions/batch-categorize",
        json={"transaction_ids": [*open_ids, closed.id, open_ids[0]], "category_id": category.id},
    )

    assert response.json() == {"updated_count": 5}
    assert len(commits) == 3
    db_session.expire_all()
    assert {db_session.get(Transaction, i).splits[0].category_id for i in open_ids} == {category.id}
    assert db_session.get(Transaction, closed.id).splits[0].category_id is None


def test_deleting_a_statement_clears_open_links_in_batches_and_leaves_closed_years(client, db_session, monkeypatch):
    # As on the serverless database, which does not enforce foreign keys.
    db_session.execute(text("ALTER TABLE transactions DROP CONSTRAINT transactions_statement_file_id_fkey"))
    account = _account(db_session)
    statement = StatementFile(
        account_id=account.id, filename="s.csv", file_path="s.csv", file_hash="0" * 64, mime_type="text/csv", file_size=1
    )
    db_session.add(statement)
    db_session.commit()
    file_id = statement.id
    open_ids = [_txn(db_session, account, statement_file_id=file_id).id for _ in range(3)]
    closed_id = _txn(db_session, account, when=datetime(2024, 3, 1), statement_file_id=file_id).id
    _close(db_session, 2024)
    batches = []
    real = batching.update_in_batches
    monkeypatch.setattr("app.api.ingestion.update_in_batches", lambda *a: batches.append(real(*a, batch=2)))

    response = client.delete(f"/api/ingestion/statement-files/{file_id}")

    assert response.status_code == 204
    db_session.expire_all()
    assert batches == [3]
    assert [db_session.get(Transaction, i).statement_file_id for i in open_ids] == [None] * 3
    assert db_session.get(Transaction, closed_id).statement_file_id == file_id
