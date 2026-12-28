"""Finding the other side of a transfer to link by hand."""
from datetime import date, datetime, timedelta

import pytest

from app.models.account import Account, AccountType
from app.models.period_closure import PeriodClosure
from app.models.transaction import Transaction, TransactionSplit
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture

DAY = datetime(2026, 3, 15)


def _account(db, name):
    account = Account(name=name, type=AccountType.SAVINGS)
    db.add(account)
    db.commit()
    return account.id


def _txn(db, account_id, amount, payee, when=DAY):
    txn = Transaction(account_id=account_id, transaction_date=when, raw_payee=payee, amount=amount)
    txn.splits.append(TransactionSplit(amount=amount))
    db.add(txn)
    db.commit()
    return txn


def _candidates(client, txn_id):
    response = client.get(f"/api/transactions/{txn_id}/transfer-candidates")
    assert response.status_code == 200, response.text
    return [t["raw_payee"] for t in response.json()]


def test_offers_opposite_unlinked_rows_in_other_accounts_closest_first(client, db_session):
    here, there = _account(db_session, "Here"), _account(db_session, "There")
    source = _txn(db_session, here, -50.0, "source")
    _txn(db_session, there, 50.0, "five days on", DAY + timedelta(days=5))
    _txn(db_session, there, 50.0, "next day", DAY + timedelta(days=1))
    _txn(db_session, there, 50.0, "edge before", DAY - timedelta(days=14))
    _txn(db_session, there, 50.0, "edge after", DAY + timedelta(days=14, hours=23))
    _txn(db_session, there, 50.0, "too early", DAY - timedelta(days=15))
    _txn(db_session, there, 50.0, "too late", DAY + timedelta(days=15))
    _txn(db_session, there, -50.0, "same sign")
    _txn(db_session, there, 50.01, "other amount")
    _txn(db_session, here, 50.0, "same account")
    _txn(db_session, there, 50.0, "US dollars").currency = "USD"
    linked, partner = _txn(db_session, there, 50.0, "linked"), _txn(db_session, here, -50.0, "partner")
    linked.transfer_transaction_id, partner.transfer_transaction_id = partner.id, linked.id
    db_session.commit()

    assert _candidates(client, source.id) == ["next day", "five days on", "edge before", "edge after"]


def test_offers_at_most_twenty(client, db_session):
    here, there = _account(db_session, "Here"), _account(db_session, "There")
    source = _txn(db_session, here, -1.0, "source")
    for _ in range(22):
        _txn(db_session, there, 1.0, "match")
    assert len(_candidates(client, source.id)) == 20


def test_leaves_out_closed_years(client, db_session):
    here, there = _account(db_session, "Here"), _account(db_session, "There")
    open_row = _txn(db_session, here, -50.0, "open", datetime(2026, 1, 5))
    closed_row = _txn(db_session, there, 50.0, "closed", datetime(2025, 12, 28))
    _txn(db_session, there, 50.0, "also open", datetime(2026, 1, 6))
    db_session.add(PeriodClosure(year=2025, closed_through=date(2025, 12, 31)))
    db_session.commit()

    assert _candidates(client, open_row.id) == ["also open"]
    assert _candidates(client, closed_row.id) == []


def test_unknown_transaction_is_not_found(client):
    assert client.get("/api/transactions/nope/transfer-candidates").status_code == 404


def test_hidden_accounts_never_show(as_person, household, db_session):  # noqa: F811
    shared = _account(db_session, "Shared")
    source = _txn(db_session, shared, 5.0, "source", datetime(2026, 2, 1))
    secret = db_session.query(Transaction).filter(Transaction.raw_payee == "Alex Secret payee").one().id

    alex = as_person("alex-sub", "alex@example.com")
    assert "Alex Secret payee" in _candidates(alex, source.id)
    blair = as_person("blair-sub", "blair@example.com")
    assert _candidates(blair, source.id) == ["Joint payee"]
    assert blair.get(f"/api/transactions/{secret}/transfer-candidates").status_code == 404
