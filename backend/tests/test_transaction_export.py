"""The ledger as CSV."""
import csv
import io
from datetime import datetime

import pytest

from app.core import clock
from app.core.config import settings
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.household import HouseholdMember
from app.models.transaction import Transaction, TransactionSplit, TransactionStatus
from app.services import tags
from app.services.ledger import export
from tests.b_query_counter import count_queries
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture


def _add(db, account_id, payee, amount, day=1, splits=None, **fields):
    txn = Transaction(
        account_id=account_id, transaction_date=datetime(2026, 3, day), raw_payee=payee, amount=amount, **fields
    )
    txn.splits = splits or [TransactionSplit(amount=amount)]
    db.add(txn)
    db.commit()
    return txn


def _download(client, **params):
    res = client.get("/api/transactions/export", params=params)
    assert res.status_code == 200, res.text
    return res


def _rows(client, **params):
    text = _download(client, **params).content.decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(text, newline="")))


def test_the_file_is_a_utf8_attachment_with_crlf_and_unicode(client, db_session, sample_checking_account):
    txn = _add(db_session, sample_checking_account.id, "Café Étoile — 東京", -4.5, notes="line one\nline two, \"q\"")
    res = _download(client)
    assert res.content.startswith(b"\xef\xbb\xbfDate,Account,Payee,Bank text,Amount,")
    assert res.content.endswith(b"\r\n")
    assert res.headers["content-type"].startswith("text/csv")
    assert res.headers["cache-control"] == "no-store"
    assert res.headers["content-disposition"] == (
        f'attachment; filename="folio-transactions-{clock.today().isoformat()}.csv"'
    )
    (row,) = _rows(client)
    assert row == {
        "Date": "2026-03-01",
        "Account": "Main Checking",
        "Payee": "Café Étoile — 東京",
        "Bank text": "Café Étoile — 東京",
        "Amount": "-4.50",
        "Currency": "CAD",
        "Category": "",
        "Person": "",
        "Tags": "",
        "Notes": "line one\nline two, \"q\"",
        "Status": "Cleared",
        "Transaction ID": txn.id,
        "Receipts": "",
    }


def test_one_row_per_split_with_person_tags_and_memos(client, db_session, sample_checking_account):
    food, home = db_session.query(Category).order_by(Category.slug).limit(2).all()
    member = HouseholdMember(name="Alex")
    db_session.add(member)
    db_session.flush()
    txn = _add(
        db_session,
        sample_checking_account.id,
        "COSTCO 123",
        -30.0,
        normalized_payee="Costco",
        assigned_member_id=member.id,
        notes="run",
        status=TransactionStatus.PENDING,
        splits=[
            TransactionSplit(category_id=food.id, amount=-10.0, memo="snacks"),
            TransactionSplit(category_id=home.id, amount=-20.0),
        ],
    )
    wanted = [tags.create_tag(db_session, name).id for name in ("trip", "gift")]
    tags.set_tags(db_session, txn.id, wanted)
    db_session.commit()

    # A category filter picks the transaction; all its parts are exported.
    rows = _rows(client, category_id=food.id)
    assert {(r["Category"], r["Amount"], r["Notes"]) for r in rows} == {
        (food.name, "-10.00", "run | snacks"),
        (home.name, "-20.00", "run"),
    }
    for row in rows:
        assert (row["Payee"], row["Bank text"], row["Person"]) == ("Costco", "COSTCO 123", "Alex")
        assert (row["Tags"], row["Status"], row["Transaction ID"]) == ("gift; trip", "Pending", txn.id)


@pytest.mark.parametrize("start", ["=", "+", "-", "@", "\t", "\r", "  =", " @"])
def test_text_a_spreadsheet_would_run_is_quoted(client, db_session, start):
    value = f"{start}HYPERLINK(1)"
    account = Account(name=value, type=AccountType.CHECKING)
    db_session.add(account)
    db_session.flush()
    _add(db_session, account.id, value, -1.0, notes=value)
    (row,) = _rows(client)
    for column in ("Account", "Payee", "Bank text", "Notes"):
        assert row[column] == "'" + value
    assert row["Amount"] == "-1.00"


def test_it_takes_the_lists_filters_and_order(client, db_session, sample_checking_account):
    other = Account(name="Other", type=AccountType.SAVINGS)
    db_session.add(other)
    db_session.flush()
    account = sample_checking_account.id
    for day, payee, amount in ((1, "beta", -5.0), (2, "Alpha", 12.0), (3, "gamma", -40.0), (4, "alpha two", -7.0)):
        _add(db_session, account, payee, amount, day=day)
    _add(db_session, other.id, "Alpha elsewhere", -5.0, day=2)

    cases = [
        {},
        {"account_id": account},
        {"search": "alpha"},
        {"search": "5.00"},
        {"start_date": "2026-03-02", "end_date": "2026-03-03"},
        {"min_amount": -10, "max_amount": 0},
        {"min_size": 6, "max_size": 20},
        {"is_uncategorized": "true", "status": "CLEARED"},
        {"sort_by": "amount", "sort_order": "asc"},
        {"sort_by": "normalized_payee", "sort_order": "desc", "account_id": account},
    ]
    for params in cases:
        listed = [t["id"] for t in client.get("/api/transactions", params=params).json()["items"]]
        assert listed, params
        assert [r["Transaction ID"] for r in _rows(client, **params)] == listed, params
    assert client.get("/api/transactions/export", params={"sort_by": "nope"}).status_code == 422


def test_batches_keep_the_order_and_cost_the_same_queries_each(
    client, db_session, sample_checking_account, monkeypatch
):
    account = sample_checking_account.id
    for day in range(1, 4):
        _add(db_session, account, f"first {day}", -1.0, day=day)
    _rows(client)  # Anything looked up once per session is out of the way.
    with count_queries(db_session) as few:
        _rows(client)
    for day in range(4, 25):
        _add(db_session, account, f"later {day}", -1.0, day=day)
    _rows(client)
    with count_queries(db_session) as many:
        rows = _rows(client)
    assert len(rows) == 24 and len(many) == len(few)

    monkeypatch.setattr(export, "BATCH", 5)
    assert _rows(client) == rows


@pytest.mark.parametrize("setting, value", [("EXPORT_MAX_ROWS", 2), ("MAX_DOWNLOAD_BYTES", 200)])
def test_too_much_is_refused(client, db_session, sample_checking_account, monkeypatch, setting, value):
    for day in (1, 2, 3):
        _add(db_session, sample_checking_account.id, "payee " * 10, -1.0, day=day)
    monkeypatch.setattr(settings, setting, value)
    res = client.get("/api/transactions/export")
    assert res.status_code == 413
    assert res.json()["detail"]["code"] == "export_too_large"
    assert "shorter date range" in res.json()["detail"]["message"]


def test_exactly_the_row_limit_is_allowed(client, db_session, sample_checking_account, monkeypatch):
    for day in (1, 2):
        _add(db_session, sample_checking_account.id, "x", -1.0, day=day)
    monkeypatch.setattr(settings, "EXPORT_MAX_ROWS", 2)
    assert len(_rows(client)) == 2


def test_a_viewer_exports_only_what_they_can_see(as_person, household):  # noqa: F811
    viewer = as_person("casey-sub", "casey@example.com")
    assert viewer.get("/api/people/me").json()["role"] == "VIEWER"
    assert [r["Payee"] for r in _rows(viewer)] == ["Joint payee"]
    assert [r["Account"] for r in _rows(viewer)] == ["Joint"]
