"""Ledger writes keep their invariants: the closed-year lock, splits that add
up to the amount, one commit per request, and consistent transfer pairs."""
from app.core.clock import today as household_today
from datetime import date, datetime

import pytest

from app.models.account import Account, AccountType
from app.models.period_closure import PeriodClosure
from app.models.transaction import Transaction, TransactionSplit

PAST = household_today().year - 1
CURRENT = household_today().year
WHEN = f"{CURRENT}-01-15T12:00:00"


def _txn(db, account, amount: float, *, when: datetime | None = None, payee="SHOP", splits=None) -> Transaction:
    txn = Transaction(
        account_id=account.id,
        transaction_date=when or datetime(CURRENT, 1, 10),
        raw_payee=payee,
        normalized_payee=payee,
        amount=amount,
    )
    for category_id, part in splits or [(None, amount)]:
        txn.splits.append(TransactionSplit(category_id=category_id, amount=part))
    db.add(txn)
    db.commit()
    return txn


def _close(db, year: int) -> None:
    db.add(PeriodClosure(year=year, closed_through=date(year, 12, 31)))
    db.commit()


@pytest.fixture
def categories(client):
    by_slug = {c["slug"]: c["id"] for c in client.get("/api/categories").json()}
    return by_slug["groceries"], by_slug["restaurants"]


@pytest.fixture
def savings(db_session):
    account = Account(name="Savings", type=AccountType.SAVINGS, current_balance=0.0)
    db_session.add(account)
    db_session.commit()
    return account


@pytest.fixture
def commits(db_session, monkeypatch):
    """Counts the request's ``Session.commit()`` calls.

    Counted at the call rather than with ``after_commit``: learning a rule
    may use a savepoint, and releasing one fires ``after_commit`` on this
    test session (itself joined to an outer transaction).
    """
    count = {"n": 0}
    real_commit = db_session.commit

    def counting_commit():
        count["n"] += 1
        return real_commit()

    monkeypatch.setattr(db_session, "commit", counting_commit)
    return count


def _split_amounts(db, txn_id: str) -> list[float]:
    db.expire_all()
    return sorted(float(s.amount) for s in db.get(Transaction, txn_id).splits)


# --------------------------------------------------------------------------- closed years


def test_clearing_splits_of_a_locked_transaction_is_refused(client, db_session, sample_checking_account, categories):
    groceries, _ = categories
    old = _txn(db_session, sample_checking_account, -42.0, when=datetime(PAST, 6, 15), splits=[(groceries, -42.0)])
    _close(db_session, PAST)

    other_edit = client.put(f"/api/transactions/{old.id}", json={"notes": "late fix"})
    assert other_edit.status_code == 409
    db_session.rollback()

    res = client.put(f"/api/transactions/{old.id}", json={"splits": []})
    assert res.status_code == 409
    assert res.json() == other_edit.json()
    assert res.json()["detail"]["code"] == "period_closed"
    db_session.rollback()

    db_session.expire_all()
    splits = db_session.get(Transaction, old.id).splits
    assert [(s.category_id, float(s.amount)) for s in splits] == [(groceries, -42.0)]


def test_resizing_a_locked_transaction_is_refused(client, db_session, sample_checking_account):
    old = _txn(db_session, sample_checking_account, -42.0, when=datetime(PAST, 6, 15))
    _close(db_session, PAST)
    res = client.put(f"/api/transactions/{old.id}", json={"splits": [{"amount": -42.0, "memo": "x"}]})
    assert res.status_code == 409 and res.json()["detail"]["code"] == "period_closed"
    db_session.rollback()
    assert _split_amounts(db_session, old.id) == [-42.0]


# --------------------------------------------------------------------------- splits add up


def test_create_refuses_splits_that_do_not_add_up(client, sample_checking_account, categories):
    groceries, dining = categories
    res = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": WHEN, "raw_payee": "Costco",
        "amount": -100.0,
        "splits": [{"category_id": groceries, "amount": -60.0}, {"category_id": dining, "amount": -30.0}],
    })
    assert res.status_code == 422
    assert "must match" in res.json()["detail"]


def test_create_accepts_splits_that_add_up_to_the_cent(client, sample_checking_account, categories):
    groceries, dining = categories
    res = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": WHEN, "raw_payee": "Costco",
        "amount": -100.03,
        "splits": [{"category_id": groceries, "amount": -60.01}, {"category_id": dining, "amount": -40.02}],
    })
    assert res.status_code == 201, res.text
    assert sorted(s["amount"] for s in res.json()["splits"]) == [-60.01, -40.02]


def test_empty_splits_on_create_mean_one_uncategorized_split(client, sample_checking_account):
    res = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": WHEN, "raw_payee": "Corner store",
        "amount": -12.5, "splits": [],
    })
    assert res.status_code == 201
    assert [(s["category_id"], s["amount"]) for s in res.json()["splits"]] == [(None, -12.5)]


def test_update_refuses_splits_that_do_not_add_up(client, db_session, sample_checking_account, categories):
    groceries, _ = categories
    txn = _txn(db_session, sample_checking_account, -50.0)
    res = client.put(f"/api/transactions/{txn.id}", json={"splits": [{"category_id": groceries, "amount": -49.0}]})
    assert res.status_code == 422
    # Splits are checked against the new amount when both change.
    res = client.put(
        f"/api/transactions/{txn.id}",
        json={"amount": -80.0, "splits": [{"category_id": groceries, "amount": -50.0}]},
    )
    assert res.status_code == 422
    assert _split_amounts(db_session, txn.id) == [-50.0]


@pytest.mark.parametrize("bad", ["", "   "])
def test_a_blank_split_category_is_refused(client, sample_checking_account, bad):
    res = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": WHEN, "raw_payee": "Shop",
        "amount": -5.0, "splits": [{"category_id": bad, "amount": -5.0}],
    })
    assert res.status_code == 422
    assert isinstance(res.json()["detail"], str)


def test_an_unknown_split_category_is_refused(client, sample_checking_account):
    res = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": WHEN, "raw_payee": "Shop",
        "amount": -5.0, "splits": [{"category_id": "no-such-category", "amount": -5.0}],
    })
    assert res.status_code == 422


def test_a_new_amount_carries_an_uncategorized_split_along(client, db_session, sample_checking_account):
    txn = _txn(db_session, sample_checking_account, -50.0)
    res = client.put(f"/api/transactions/{txn.id}", json={"amount": -80.0})
    assert res.status_code == 200, res.text
    assert [s["amount"] for s in res.json()["splits"]] == [-80.0]
    db_session.expire_all()
    assert db_session.get(Account, sample_checking_account.id).current_balance == -80.0


def test_a_new_amount_keeps_the_single_split_category(client, db_session, sample_checking_account, categories):
    groceries, _ = categories
    txn = _txn(db_session, sample_checking_account, -50.0, splits=[(groceries, -50.0)])
    res = client.put(f"/api/transactions/{txn.id}", json={"amount": -80.0})
    assert res.status_code == 200
    assert [(s["category_id"], s["amount"]) for s in res.json()["splits"]] == [(groceries, -80.0)]


def test_a_new_amount_adds_a_split_when_there_was_none(client, db_session, sample_checking_account):
    txn = Transaction(
        account_id=sample_checking_account.id, transaction_date=datetime(CURRENT, 1, 3), raw_payee="Bare", amount=-5.0
    )
    db_session.add(txn)
    db_session.commit()
    res = client.put(f"/api/transactions/{txn.id}", json={"amount": -7.0})
    assert res.status_code == 200
    assert [s["amount"] for s in res.json()["splits"]] == [-7.0]


def test_a_new_amount_on_a_split_transaction_needs_new_splits(client, db_session, sample_checking_account, categories):
    groceries, dining = categories
    txn = _txn(db_session, sample_checking_account, -100.0, splits=[(groceries, -60.0), (dining, -40.0)])
    res = client.put(f"/api/transactions/{txn.id}", json={"amount": -120.0})
    assert res.status_code == 422
    assert "splits" in res.json()["detail"]

    res = client.put(f"/api/transactions/{txn.id}", json={
        "amount": -120.0,
        "splits": [{"category_id": groceries, "amount": -70.0}, {"category_id": dining, "amount": -50.0}],
    })
    assert res.status_code == 200
    assert _split_amounts(db_session, txn.id) == [-70.0, -50.0]


def test_empty_splits_on_update_leave_one_uncategorized_split(client, db_session, sample_checking_account, categories):
    groceries, _ = categories
    txn = _txn(db_session, sample_checking_account, -20.0, splits=[(groceries, -20.0)])
    res = client.put(f"/api/transactions/{txn.id}", json={"splits": []})
    assert res.status_code == 200
    assert [(s["category_id"], s["amount"]) for s in res.json()["splits"]] == [(None, -20.0)]


def test_moving_accounts_recalculates_both(client, db_session, sample_checking_account, savings):
    txn = _txn(db_session, sample_checking_account, -30.0)
    res = client.put(f"/api/transactions/{txn.id}", json={"account_id": savings.id, "amount": -35.0})
    assert res.status_code == 200
    db_session.expire_all()
    assert db_session.get(Account, sample_checking_account.id).current_balance == 0
    assert db_session.get(Account, savings.id).current_balance == -35.0


# --------------------------------------------------------------------------- one commit per request


def test_create_commits_once(client, db_session, sample_checking_account, categories, commits):
    groceries, _ = categories
    res = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": WHEN, "raw_payee": "FRESHCO 123",
        "amount": -40.0, "splits": [{"category_id": groceries, "amount": -40.0}],
    })
    assert res.status_code == 201
    assert commits["n"] == 1
    db_session.expire_all()
    # The row, its learned rule and the new balance all landed in that commit.
    assert db_session.get(Account, sample_checking_account.id).current_balance == -40.0


def test_update_and_delete_commit_once(client, db_session, sample_checking_account, categories, commits):
    groceries, _ = categories
    txn = _txn(db_session, sample_checking_account, -10.0)
    commits["n"] = 0
    res = client.put(f"/api/transactions/{txn.id}", json={"splits": [{"category_id": groceries, "amount": -10.0}]})
    assert res.status_code == 200
    assert commits["n"] == 1
    commits["n"] = 0
    res = client.delete(f"/api/transactions/{txn.id}")
    assert res.status_code == 204
    assert commits["n"] == 1
    db_session.expire_all()
    assert db_session.get(Account, sample_checking_account.id).current_balance == 0


# --------------------------------------------------------------------------- transfers


def _link(client, a, b):
    return client.post(
        "/api/transactions/link-transfer", json={"source_transaction_id": a.id, "target_transaction_id": b.id}
    )


def _partner(db, txn) -> str | None:
    db.expire_all()
    return db.get(Transaction, txn.id).transfer_transaction_id


def test_link_requires_opposite_amounts(client, db_session, sample_checking_account, savings):
    out = _txn(db_session, sample_checking_account, -100.0)
    inn = _txn(db_session, savings, 99.0)
    res = _link(client, out, inn)
    assert res.status_code == 422
    same_sign = _txn(db_session, savings, -100.0)
    assert _link(client, out, same_sign).status_code == 422
    assert _partner(db_session, out) is None


def test_link_requires_two_accounts(client, db_session, sample_checking_account):
    out = _txn(db_session, sample_checking_account, -100.0)
    inn = _txn(db_session, sample_checking_account, 100.0)
    assert _link(client, out, inn).status_code == 422


def test_link_unknown_transaction_is_404(client, db_session, sample_checking_account):
    out = _txn(db_session, sample_checking_account, -100.0)
    res = client.post(
        "/api/transactions/link-transfer", json={"source_transaction_id": out.id, "target_transaction_id": "nope"}
    )
    assert res.status_code == 404


def test_relinking_unpairs_previous_partners(client, db_session, sample_checking_account, savings):
    a = _txn(db_session, sample_checking_account, -100.0, payee="A")
    b = _txn(db_session, savings, 100.0, payee="B")
    c = _txn(db_session, savings, 100.0, payee="C")
    d = _txn(db_session, sample_checking_account, -100.0, payee="D")
    assert _link(client, a, b).status_code == 200
    assert _link(client, d, c).status_code == 200

    res = _link(client, a, c)
    assert res.status_code == 200
    assert res.json()["transfer_transaction_id"] == c.id
    assert _partner(db_session, a) == c.id
    assert _partner(db_session, c) == a.id
    # Both old partners are no longer transfers.
    assert _partner(db_session, b) is None
    assert _partner(db_session, d) is None


def test_unlink_clears_both_sides(client, db_session, sample_checking_account, savings):
    a = _txn(db_session, sample_checking_account, -25.0)
    b = _txn(db_session, savings, 25.0)
    assert _link(client, a, b).status_code == 200
    res = client.delete(f"/api/transactions/{b.id}/transfer-link")
    assert res.status_code == 200
    assert res.json()["transfer_transaction_id"] is None
    assert _partner(db_session, a) is None and _partner(db_session, b) is None
    missing = client.delete("/api/transactions/nope/transfer-link")
    assert missing.status_code == 404


def test_link_in_a_closed_year_is_refused(client, db_session, sample_checking_account, savings):
    a = _txn(db_session, sample_checking_account, -25.0, when=datetime(PAST, 12, 30))
    b = _txn(db_session, savings, 25.0)
    _close(db_session, PAST)
    res = _link(client, a, b)
    assert res.status_code == 409 and res.json()["detail"]["code"] == "period_closed"
    db_session.rollback()
    assert _partner(db_session, a) is None and _partner(db_session, b) is None


def test_create_and_update_no_longer_set_transfer_links(client, db_session, sample_checking_account, savings):
    other = _txn(db_session, savings, 10.0)
    res = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": WHEN, "raw_payee": "Move",
        "amount": -10.0, "transfer_transaction_id": other.id,
    })
    assert res.status_code == 201
    assert res.json()["transfer_transaction_id"] is None
    res = client.put(f"/api/transactions/{res.json()['id']}", json={"transfer_transaction_id": other.id})
    assert res.status_code == 200
    assert res.json()["transfer_transaction_id"] is None


def test_deleting_one_side_of_a_transfer_unlinks_the_other(client, db_session, sample_checking_account):
    from app.models.account import Account
    from app.models.transaction import Transaction

    savings = Account(name="Savings", type="SAVINGS")
    db_session.add(savings)
    db_session.commit()
    out = client.post("/api/transactions", json={
        "account_id": sample_checking_account.id, "transaction_date": "2026-03-01T00:00:00",
        "raw_payee": "TRANSFER OUT", "amount": -100.0,
    }).json()
    inn = client.post("/api/transactions", json={
        "account_id": savings.id, "transaction_date": "2026-03-01T00:00:00",
        "raw_payee": "TRANSFER IN", "amount": 100.0,
    }).json()
    assert client.post("/api/transactions/link-transfer", json={
        "source_transaction_id": out["id"], "target_transaction_id": inn["id"],
    }).status_code == 200
    deleted = client.delete(f"/api/transactions/{out['id']}")
    assert deleted.status_code == 204
    db_session.expire_all()
    assert db_session.get(Transaction, inn["id"]).transfer_transaction_id is None
