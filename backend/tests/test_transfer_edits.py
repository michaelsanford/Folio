"""Editing or deleting one side of a transfer: the link goes when the two no longer cancel out."""
from datetime import datetime

import pytest

from app.models.account import Account, AccountType
from app.models.period_closure import PeriodClosure
from app.models.transaction import Transaction, TransactionSplit


@pytest.fixture
def pair(db_session):
    """600 moved from chequing to savings: out in January 2026, in the day before."""
    accounts = {
        name: Account(name=name, type=AccountType.CHECKING) for name in ("Chequing", "Savings", "Other")
    }
    db_session.add_all(accounts.values())
    db_session.flush()
    sides = []
    for name, amount, when in (("Chequing", -600, datetime(2026, 1, 1)), ("Savings", 600, datetime(2025, 12, 31))):
        txn = Transaction(account_id=accounts[name].id, transaction_date=when, raw_payee="MOVE", amount=amount)
        txn.splits.append(TransactionSplit(amount=amount))
        db_session.add(txn)
        sides.append(txn)
    db_session.flush()
    out, into = sides
    out.transfer_transaction_id, into.transfer_transaction_id = into.id, out.id
    db_session.commit()
    return out, into, accounts


def _linked(db, *txns):
    for txn in txns:
        db.refresh(txn)
    return [txn.transfer_transaction_id is not None for txn in txns]


@pytest.mark.parametrize("change", [{"amount": -650}, {"account": "Savings"}])
def test_an_edit_that_breaks_the_pair_unlinks_both(client, db_session, pair, change):
    out, into, accounts = pair
    body = {"account_id": accounts[change["account"]].id} if "account" in change else change
    res = client.put(f"/api/transactions/{out.id}", json=body)
    assert res.status_code == 200, res.text
    assert res.json()["transfer_transaction_id"] is None
    assert _linked(db_session, out, into) == [False, False]


def test_an_edit_that_keeps_the_pair_keeps_the_link(client, db_session, pair):
    out, into, accounts = pair
    for body in ({"notes": "rent"}, {"amount": -600}, {"account_id": accounts["Other"].id}):
        assert client.put(f"/api/transactions/{out.id}", json=body).status_code == 200
    assert _linked(db_session, out, into) == [True, True]


def _refused(res, db):
    assert res.status_code == 409, res.text
    assert res.json()["detail"]["code"] == "period_closed"
    assert res.json()["detail"]["message"].startswith("The other side of this transfer is in 2025")
    db.rollback()


def test_refused_while_the_other_side_is_in_a_closed_year(client, db_session, pair):
    out, into, accounts = pair
    db_session.add(PeriodClosure(year=2025, closed_through=datetime(2025, 12, 31).date(), closed_at=datetime(2026, 1, 5)))
    db_session.commit()
    _refused(client.put(f"/api/transactions/{out.id}", json={"amount": -650}), db_session)
    _refused(client.delete(f"/api/transactions/{out.id}"), db_session)
    _refused(client.delete(f"/api/accounts/{accounts['Chequing'].id}"), db_session)
    assert _linked(db_session, out, into) == [True, True]
    assert out.amount_cents == -60000
