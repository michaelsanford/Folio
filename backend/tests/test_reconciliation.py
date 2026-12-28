"""Reconciling with a statement, and editing what has been reconciled."""
from datetime import date, datetime, timedelta

import pytest

from app.core import clock
from app.models.account import Account, AccountType
from app.models.period_closure import PeriodClosure
from app.models.reconciliation import Reconciliation
from app.models.transaction import Transaction, TransactionSplit, TransactionStatus
from app.services.ledger import reconcile
from app.services.ledger.transactions import recalculate_account_balances
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_tool_fixes import _call
from tests.test_mcp_tools import mcp_env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

END_OF_MARCH = "2026-03-31"


def _account(db, type=AccountType.CHECKING, anchor=None, anchor_day=None, **fields):
    account = Account(name=f"{type.value} test", type=type, **fields)
    if anchor is not None:
        account.balance_anchor_cents, account.balance_anchor_date = anchor, anchor_day
    db.add(account)
    db.commit()
    return account


def _txn(db, account, when, amount, payee="x", **fields):
    txn = Transaction(
        account_id=account.id, transaction_date=datetime.fromisoformat(when), raw_payee=payee, amount=amount, **fields
    )
    txn.splits = [TransactionSplit(amount=amount)]
    db.add(txn)
    db.commit()
    recalculate_account_balances(db, [account.id])
    return txn.id


def _url(account):
    return f"/api/accounts/{account.id}/reconciliation"


def _sheet(client, account, day=END_OF_MARCH, **params):
    res = client.get(_url(account), params={"statement_date": day, **params})
    assert res.status_code == 200, res.text
    return res.json()


def _finish(client, account, balance, ids, day=END_OF_MARCH, since="2026-01-01"):
    body = {"statement_date": day, "statement_balance": balance, "since": since, "transaction_ids": ids}
    return client.post(_url(account), json=body)


def _status(db, txn_id):
    db.expire_all()
    return db.get(Transaction, txn_id).status


def _balance(db, account):
    db.expire_all()
    return db.get(Account, account.id).current_balance_cents


def _close_2025(db):
    db.add(PeriodClosure(year=2025, closed_through=date(2025, 12, 31)))
    db.commit()


def test_chequing_sheet_and_finish(client, db_session):
    account = _account(db_session)
    pay = _txn(db_session, account, "2026-03-02", 1000.0, "Pay", normalized_payee="Payroll")
    rent = _txn(db_session, account, "2026-03-05", -700.0, "Rent", status=TransactionStatus.PENDING)
    cheque = _txn(db_session, account, "2026-03-31T23:30:00", -50.0, "Cheque 12")
    later = _txn(db_session, account, "2026-04-01", -9.0)
    before = _balance(db_session, account)

    sheet = _sheet(client, account)
    assert (sheet["ledger_balance"], sheet["direction"], sheet["last"]) == (250.0, 1, None)
    assert sheet["since"] == "2026-01-28" and sheet["has_earlier"] is False
    assert [r["id"] for r in sheet["rows"]] == [pay, rent, cheque]
    assert sheet["rows"][0] == {
        "id": pay, "date": "2026-03-02", "payee": "Payroll", "raw_payee": "Pay", "amount": 1000.0, "locked": False,
    }

    # The cheque hasn't reached the bank.
    short = _finish(client, account, 300.0, [pay])
    assert short.status_code == 409
    assert short.json()["detail"]["code"] == "not_balanced"
    assert short.json()["detail"]["difference"] == -700.0
    assert _status(db_session, pay) == TransactionStatus.CLEARED

    done = _finish(client, account, 300.0, [pay, rent, pay])
    assert done.status_code == 200, done.text
    assert done.json()["transaction_count"] == 2 and done.json()["statement_balance"] == 300.0
    assert [_status(db_session, i) for i in (pay, rent, cheque, later)] == [
        TransactionStatus.RECONCILED, TransactionStatus.RECONCILED, TransactionStatus.CLEARED, TransactionStatus.CLEARED,
    ]
    assert _balance(db_session, account) == before

    april = _sheet(client, account, "2026-04-30")
    assert [r["id"] for r in april["rows"]] == [cheque, later]
    assert april["last"] == done.json() and april["since"] == "2026-01-28"
    second = _finish(client, account, 241.0, [cheque, later], day="2026-04-30", since=april["since"])
    assert second.status_code == 200, second.text
    assert _sheet(client, account, "2026-04-30")["rows"] == []


def test_card_balances_are_owed_positive(client, db_session):
    card = _account(db_session, AccountType.CREDIT_CARD)
    buy = _txn(db_session, card, "2026-03-02", -120.0)
    paid = _txn(db_session, card, "2026-03-09", 20.0)
    waiting = _txn(db_session, card, "2026-03-30", -15.5)
    sheet = _sheet(client, card)
    assert (sheet["ledger_balance"], sheet["direction"]) == (115.5, -1)
    assert [r["amount"] for r in sheet["rows"]] == [-120.0, 20.0, -15.5]
    res = _finish(client, card, 100.0, [buy, paid])
    assert res.status_code == 200, res.text
    assert res.json()["statement_balance"] == 100.0
    assert _status(db_session, waiting) == TransactionStatus.CLEARED


@pytest.mark.parametrize("type, sign", [(AccountType.CHECKING, 1), (AccountType.LINE_OF_CREDIT, -1)])
@pytest.mark.parametrize("anchor_day", [None, date(2026, 3, 10), date(2026, 3, 31), date(2026, 4, 15)])
def test_the_balance_on_a_day_agrees_with_the_account(client, db_session, type, sign, anchor_day):
    """With the anchor before, on or after the statement date: the sum at the
    end of that day is the anchor worked forwards or backwards."""
    anchor = None if anchor_day is None else 500_00
    account = _account(db_session, type, anchor, anchor_day)
    amounts = {"2026-03-05": -10.0, "2026-03-10": -20.0, "2026-03-20": 40.0, "2026-04-10": -80.0, "2026-04-20": 5.0}
    for when, amount in amounts.items():
        _txn(db_session, account, when, amount)
    for day in ("2026-03-09", "2026-03-10", "2026-03-31", "2026-04-15", "2026-04-30"):
        if anchor_day is None:
            expected = sum(a for w, a in amounts.items() if w <= day)
        else:
            a = anchor_day.isoformat()
            expected = 500.0 + sum(v for w, v in amounts.items() if a < w <= day)
            expected -= sum(v for w, v in amounts.items() if day < w <= a)
        assert _sheet(client, account, day)["ledger_balance"] == pytest.approx(sign * expected), day
    # On the last day it is what the account shows.
    assert _sheet(client, account, "2026-04-30")["ledger_balance"] == _balance(db_session, account) / 100


def test_reconciling_before_the_anchor(client, db_session):
    account = _account(db_session, anchor=500_00, anchor_day=date(2026, 4, 15))
    first = _txn(db_session, account, "2026-03-05", -10.0)
    _txn(db_session, account, "2026-04-10", -80.0)
    assert _sheet(client, account)["ledger_balance"] == 580.0
    assert _finish(client, account, 580.0, [first]).status_code == 200


def test_closed_year_rows_count_but_stay_as_they_are(client, db_session):
    account = _account(db_session)
    old = _txn(db_session, account, "2025-12-30", 100.0)
    new = _txn(db_session, account, "2026-01-02", -40.0)
    _close_2025(db_session)
    sheet = _sheet(client, account, "2026-01-31", since="2025-12-01")
    assert [(r["id"], r["locked"]) for r in sheet["rows"]] == [(old, True), (new, False)]
    res = _finish(client, account, 60.0, [old, new], day="2026-01-31", since="2025-12-01")
    assert res.status_code == 200, res.text
    assert res.json()["transaction_count"] == 2
    assert _status(db_session, old) == TransactionStatus.CLEARED
    assert _status(db_session, new) == TransactionStatus.RECONCILED
    again = _finish(client, account, 60.0, [old, new], day="2026-01-31", since="2025-12-01")
    assert again.json() == res.json()
    assert db_session.query(Reconciliation).count() == 1


def test_a_list_gone_stale_is_refused(client, db_session):
    account, other = _account(db_session), _account(db_session, AccountType.SAVINGS)
    one = _txn(db_session, account, "2026-03-02", 10.0)
    two = _txn(db_session, account, "2026-03-03", 5.0)
    elsewhere = _txn(db_session, other, "2026-03-03", 5.0)
    out_of_range = _txn(db_session, account, "2026-04-03", 5.0)
    db_session.get(Transaction, two).status = TransactionStatus.RECONCILED  # by someone else
    db_session.commit()
    for stale in (two, elsewhere, out_of_range, "gone"):
        res = _finish(client, account, 15.0, [one, stale])
        assert res.status_code == 409, stale
        assert res.json()["detail"]["code"] == "changed", stale
    assert db_session.query(Reconciliation).count() == 0
    assert _status(db_session, one) == TransactionStatus.CLEARED


def test_a_retry_records_one_statement(client, db_session):
    account = _account(db_session)
    one = _txn(db_session, account, "2026-03-02", 10.0)
    first = _finish(client, account, 10.0, [one])
    again = _finish(client, account, 10.0, [one])
    assert again.status_code == 200 and again.json() == first.json()
    assert db_session.query(Reconciliation).count() == 1

    # The same date with something newly ticked is recorded.
    two = _txn(db_session, account, "2026-03-30", 5.0)
    more = _finish(client, account, 15.0, [two])
    assert more.status_code == 200 and more.json()["id"] != first.json()["id"]
    assert db_session.query(Reconciliation).count() == 2
    assert _sheet(client, account)["last"] == more.json()

    earlier = _finish(client, account, 10.0, [], day="2026-03-30")
    assert earlier.status_code == 422
    assert earlier.json()["detail"]["code"] == "earlier_statement"


def test_since_has_earlier_and_the_row_limit(client, db_session, monkeypatch):
    account = _account(db_session)
    _txn(db_session, account, "2025-10-01", 1.0)
    for day in (2, 3, 4):
        _txn(db_session, account, f"2026-03-0{day}", 1.0)
    sheet = _sheet(client, account)
    assert sheet["has_earlier"] is True and len(sheet["rows"]) == 3
    assert len(_sheet(client, account, since="2025-09-01")["rows"]) == 4
    monkeypatch.setattr(reconcile, "MAX_ROWS", 2)
    res = client.get(_url(account), params={"statement_date": END_OF_MARCH})
    assert res.status_code == 422 and res.json()["detail"]["code"] == "too_many_rows"
    assert _finish(client, account, 4.0, []).status_code == 422


@pytest.mark.parametrize(
    "params",
    [
        {"statement_date": (clock.today() + timedelta(days=1)).isoformat()},
        {"statement_date": "1899-12-31"},
        {"statement_date": END_OF_MARCH, "since": "2026-04-01"},
    ],
)
def test_dates_that_are_refused(client, db_session, params):
    res = client.get(_url(_account(db_session)), params=params)
    assert res.status_code == 422
    assert res.json()["detail"]["code"] == "bad_date"


@pytest.mark.parametrize(
    "type, active",
    [(AccountType.MORTGAGE, True), (AccountType.TFSA, True), (AccountType.REAL_ESTATE, True), (AccountType.CASH, False)],
)
def test_accounts_that_cannot_be_reconciled(client, db_session, type, active):
    account = _account(db_session, type, is_active=active)
    res = client.get(_url(account), params={"statement_date": END_OF_MARCH})
    assert res.status_code == 422
    assert res.json()["detail"]["code"] == "cannot_reconcile"
    assert _finish(client, account, 0.0, []).status_code == 422


def test_hidden_accounts_and_viewers(as_person, household, db_session):  # noqa: F811
    blair = as_person("blair-sub", "blair@example.com")
    for name in ("Alex Secret", "Alex Savings"):
        url = f"/api/accounts/{household[name]}/reconciliation"
        assert blair.get(url, params={"statement_date": END_OF_MARCH}).status_code == 404
        body = {"statement_date": END_OF_MARCH, "statement_balance": 0, "since": "2026-01-01", "transaction_ids": []}
        assert blair.post(url, json=body).status_code == 404
    casey = as_person("casey-sub", "casey@example.com")
    url = f"/api/accounts/{household['Joint']}/reconciliation"
    assert casey.get(url, params={"statement_date": END_OF_MARCH}).status_code == 200
    body = {"statement_date": END_OF_MARCH, "statement_balance": -5, "since": "2026-01-01", "transaction_ids": []}
    res = casey.post(url, json=body)
    assert res.status_code == 403 and res.json()["detail"]["code"] == "read_only"


# ------------------------------------------------------------------ editing


@pytest.fixture
def reconciled(db_session):
    account = _account(db_session)
    txn = _txn(db_session, account, "2026-03-02", -10.0, "Shop", status=TransactionStatus.RECONCILED)
    return account, txn


@pytest.mark.parametrize("change", ["amount", "date", "account"])
def test_changing_what_was_agreed_needs_confirmation(client, db_session, reconciled, change):
    account, txn = reconciled
    other = _account(db_session, AccountType.SAVINGS)
    body = {
        "amount": {"amount": -11.0},
        "date": {"transaction_date": "2026-03-03T00:00:00"},
        "account": {"account_id": other.id},
    }[change]
    res = client.put(f"/api/transactions/{txn}", json=body)
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "reconciled"
    assert _status(db_session, txn) == TransactionStatus.RECONCILED
    assert _balance(db_session, account) == -10_00

    res = client.put(f"/api/transactions/{txn}", json={**body, "confirm_reconciled": True})
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "CLEARED"
    assert _status(db_session, txn) == TransactionStatus.CLEARED


def test_other_edits_are_free(client, db_session, reconciled):
    account, txn = reconciled
    category = client.get("/api/categories").json()[0]["id"]
    res = client.put(
        f"/api/transactions/{txn}",
        json={
            # Unchanged values, the same day at another time.
            "amount": -10.0, "account_id": account.id, "transaction_date": "2026-03-02T15:00:00",
            "status": "RECONCILED", "normalized_payee": "Corner shop", "notes": "n",
            "splits": [{"category_id": category, "amount": -4.0}, {"category_id": None, "amount": -6.0}],
        },
    )
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "RECONCILED"
    other = _account(db_session, AccountType.SAVINGS)
    partner = _txn(db_session, other, "2026-03-02", 10.0)
    res = client.post(
        "/api/transactions/link-transfer", json={"source_transaction_id": txn, "target_transaction_id": partner}
    )
    assert res.status_code == 200
    assert _status(db_session, txn) == TransactionStatus.RECONCILED


def test_a_closed_year_still_says_closed(client, db_session):
    account = _account(db_session)
    txn = _txn(db_session, account, "2025-03-02", -10.0, status=TransactionStatus.RECONCILED)
    _close_2025(db_session)
    res = client.put(f"/api/transactions/{txn}", json={"amount": -11.0})
    assert res.json()["detail"]["code"] == "period_closed"


def test_the_assistant_tools_follow_the_same_rule(mcp_env, db_session):
    client, token, account = mcp_env
    txn = _txn(db_session, account, "2026-03-02", -10.0, status=TransactionStatus.RECONCILED)

    preview = _call(client, token, "update_transaction", {"transaction_id": txn, "amount": -12.0})
    assert preview["updated"] is False and "reconciled" in preview["message"]
    assert _status(db_session, txn) == TransactionStatus.RECONCILED

    deleting = _call(client, token, "delete_transaction", {"transaction_id": txn})
    assert deleting["deleted"] is False and "reconciled" in deleting["message"]

    renamed = _call(client, token, "update_transaction", {"transaction_id": txn, "notes": "fine"})
    assert renamed["status"] == "RECONCILED"
    changed = _call(client, token, "update_transaction", {"transaction_id": txn, "amount": -12.0, "confirm": True})
    assert (changed["amount"], changed["status"]) == (-12.0, "CLEARED")
