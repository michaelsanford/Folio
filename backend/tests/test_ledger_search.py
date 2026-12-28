"""Searching by amount, the size and date filters, and sort order."""
from datetime import datetime

import pytest

from app.models.transaction import Transaction, TransactionSplit
from app.services.ledger.search import parse_amount_search


@pytest.mark.parametrize(
    ("text", "cents"),
    [
        ("78.40", 7840),
        ("78,40", 7840),
        ("-78.40", 7840),
        ("\u221278.4", 7840),
        ("78", 7800),
        ("$1,234.56", 123456),
        ("1 234,56", 123456),
        ("1\u00a0234,56", 123456),
        ("1\u202f234,56 $", 123456),
        ("1234.56", 123456),
        ("1.234,56", 123456),
        ("1,234", 123400),
        ("12,34", 1234),
        (".50", 50),
        ("21474836.47", 2**31 - 1),
    ],
)
def test_reads_an_amount(text, cents):
    assert parse_amount_search(text) == cents


@pytest.mark.parametrize(
    "text",
    ["", "$", "-", ".", "abc", "78 dollars", "12 34", "1,23,456", "1.234.5", "0,234", "1.2345",
     "21474836.48", "9" * 40, "9" * 5000, "\u0667\u0668"],
)
def test_leaves_other_text_alone(text):
    assert parse_amount_search(text) is None


def _txn(db, account, amount, payee, when=datetime(2026, 3, 15), splits=None, **fields):
    txn = Transaction(account_id=account.id, transaction_date=when, raw_payee=payee, amount=amount, **fields)
    for part in splits or [amount]:
        txn.splits.append(TransactionSplit(amount=part))
    db.add(txn)
    db.commit()
    return txn


@pytest.fixture
def ledger(db_session, sample_checking_account):
    account = sample_checking_account
    _txn(db_session, account, -78.40, "Out")
    _txn(db_session, account, 78.40, "In")
    _txn(db_session, account, -78.00, "Whole")
    _txn(db_session, account, -100.00, "Split", splits=[-60.0, -20.0, -20.0])
    _txn(db_session, account, -5.00, "100% juice", when=datetime(2026, 3, 31, 18, 30))
    _txn(db_session, account, -6.00, "snake_case \\ shop", when=datetime(2026, 4, 1))
    return account


def _get(client, **params):
    response = client.get("/api/transactions", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def _payees(client, **params):
    return sorted(t["raw_payee"] for t in _get(client, **params)["items"])


def test_search_matches_the_amount_either_way(client, ledger):
    for text in ("78.40", "-78.40", "$78,40"):
        assert _payees(client, search=text) == ["In", "Out"]
    # A whole number is that amount exactly, not the start of one.
    assert _payees(client, search="78") == ["Whole"]


def test_search_matches_a_split_once(client, ledger):
    body = _get(client, search="20")
    assert body["total"] == 1
    assert [t["raw_payee"] for t in body["items"]] == ["Split"]


def test_search_takes_wildcards_literally(client, ledger):
    assert _payees(client, search="%") == ["100% juice"]
    assert _payees(client, search="_") == ["snake_case \\ shop"]
    assert _payees(client, search="\\") == ["snake_case \\ shop"]


def test_search_survives_huge_numbers(client, ledger):
    assert _get(client, search="99999999999999999999")["total"] == 0
    assert _get(client, min_size=1e300)["total"] == 0
    assert _get(client, max_size=1e300)["total"] == 6


def test_sizes_ignore_the_sign(client, ledger):
    assert _payees(client, min_size=78, max_size=78.40) == ["In", "Out", "Whole"]
    assert _payees(client, max_size=5) == ["100% juice"]
    assert client.get("/api/transactions?min_size=-1").status_code == 422
    assert client.get("/api/transactions?max_size=nan").status_code == 422


def test_end_date_includes_the_whole_day(client, ledger):
    assert _payees(client, start_date="2026-03-31", end_date="2026-03-31") == ["100% juice"]


@pytest.mark.parametrize("sort_by", ["transaction_date", "amount", "normalized_payee"])
@pytest.mark.parametrize("sort_order", ["asc", "desc"])
def test_pages_neither_repeat_nor_skip_tied_rows(client, db_session, sample_checking_account, sort_by, sort_order):
    same = datetime(2026, 1, 1)
    ids = {_txn(db_session, sample_checking_account, -1.0, "Same", created_at=same).id for _ in range(7)}
    seen = [
        t["id"]
        for page in (1, 2, 3)
        for t in _get(client, sort_by=sort_by, sort_order=sort_order, page=page, page_size=3)["items"]
    ]
    assert len(seen) == 7 and set(seen) == ids


def test_payee_sort_uses_the_shown_name(client, db_session, sample_checking_account):
    _txn(db_session, sample_checking_account, -1.0, "zzz raw", normalized_payee="apple")
    _txn(db_session, sample_checking_account, -1.0, "Banana")
    _txn(db_session, sample_checking_account, -1.0, "aaa raw", normalized_payee="Cherry")
    items = _get(client, sort_by="normalized_payee", sort_order="asc")["items"]
    assert [t["raw_payee"] for t in items] == ["zzz raw", "Banana", "aaa raw"]
