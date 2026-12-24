"""Deleting accounts, bulk caps, account type changes and archives of deleted accounts."""
from datetime import date, datetime

import pytest

from app.api.accounts import delete_account_history
from app.models.account import Account, AccountType
from app.models.household import HouseholdMember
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
