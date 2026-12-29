"""Finding transactions by what is printed on their receipts, and listing receipts in the CSV."""
import csv
import io
from datetime import datetime

import pytest
from sqlalchemy import select

from app.core.household import current_household_id
from app.models.receipt import Receipt
from app.models.transaction import Transaction, TransactionSplit
from app.services.receipt_fields import fold
from tests.b_query_counter import count_queries
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_tool_fixes import _call
from tests.test_mcp_tools import mcp_env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture
from tests.test_receipts import ALEX, BLAIR


def _receipt(db, txn_id, text=None, filename="a.jpg", created=1) -> str:
    """A receipt row as reading leaves it; the file itself is not needed here."""
    receipt = Receipt(
        household_id=current_household_id(db),
        transaction_id=txn_id,
        storage_key="receipts/test",
        filename=filename,
        content_type="image/jpeg",
        size_bytes=1,
        sha256="0" * 64,
        read_status="read" if text else None,
        read_text=text,
        read_search=fold(text) if text else None,
        created_at=datetime(2026, 3, created),
    )
    db.add(receipt)
    db.commit()
    return receipt.id


def _txn(db, account_id, payee="Shop", amount=-10.0, day=1) -> str:
    txn = Transaction(account_id=account_id, transaction_date=datetime(2026, 3, day), raw_payee=payee, amount=amount)
    txn.splits.append(TransactionSplit(amount=amount))
    db.add(txn)
    db.commit()
    return txn.id


def _found(client, search) -> list[str]:
    body = client.get("/api/transactions", params={"search": search}).json()
    ids = [t["id"] for t in body["items"]]
    assert body["total"] == len(ids)
    return ids


def _csv(client, **params) -> list[dict]:
    text = client.get("/api/transactions/export", params=params).content.decode("utf-8-sig")
    return list(csv.DictReader(io.StringIO(text, newline="")))


def test_accents_and_case_do_not_matter(client, db_session, sample_checking_account):
    plain = _txn(db_session, sample_checking_account.id, day=1)
    accented = _txn(db_session, sample_checking_account.id, day=2)
    _receipt(db_session, plain, "CAFE MOULU 12,00")
    _receipt(db_session, accented, "Café en grains 14,00")
    for search in ("café", "cafe", "CAFÉ", "CaFe"):
        assert _found(client, search) == [accented, plain]
    assert _found(client, "théière") == []


@pytest.mark.parametrize(
    "search, printed, decoy",
    [("50%", "Rabais 50% chaussette", "Lot de 500 vis"), ("a_b", "piece a_b", "piece axb"), (r"x\y", r"code x\y", "code xy")],
)
def test_the_text_is_taken_literally(client, db_session, sample_checking_account, search, printed, decoy):
    wanted = _txn(db_session, sample_checking_account.id, day=1)
    other = _txn(db_session, sample_checking_account.id, day=2)
    _receipt(db_session, wanted, printed)
    _receipt(db_session, other, decoy)
    assert _found(client, search) == [wanted]


def test_short_searches_leave_receipts_out(client, db_session, sample_checking_account):
    txn = _txn(db_session, sample_checking_account.id)
    _receipt(db_session, txn, "ail 2,00")
    assert _found(client, "ail") == [txn]
    for search in ("ai", " ai ", "\u0301\u0301\u0301"):
        assert _found(client, search) == []


def test_several_matching_receipts_give_one_row_and_one_sum(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    txn = _txn(db_session, checking.id, amount=-10.0)
    _txn(db_session, checking.id, amount=-7.0, day=2)
    for n in (1, 2, 3):
        _receipt(db_session, txn, f"Tournevis {n}", created=n)
    assert _found(client, "tournevis") == [txn]
    assert len(_csv(client, search="tournevis")) == 1
    data = _call(client, token, "search_transactions", {"search": "TOURNEVIS"})
    assert ([t["id"] for t in data["items"]], data["total_count"], data["matching_sum"]) == ([txn], 1, -10.0)
    # Found by its text, which no tool hands over.
    one = _call(client, token, "get_transaction", {"transaction_id": txn})
    assert "Tournevis" not in str(data) + str(one) and "tournevis" not in str(data) + str(one)
    assert [set(r) for r in one["receipts"]] == [{"filename", "type", "size"}] * 3


def test_an_amount_still_matches_amounts_and_may_match_text(client, db_session, sample_checking_account):
    by_amount = _txn(db_session, sample_checking_account.id, amount=-12.5, day=1)
    by_text = _txn(db_session, sample_checking_account.id, amount=-99.0, day=2)
    _txn(db_session, sample_checking_account.id, amount=-3.0, day=3)
    _receipt(db_session, by_text, "Article 12.50")
    assert _found(client, "12.50") == [by_text, by_amount]


def test_hidden_accounts_stay_hidden(as_person, household, db_session):  # noqa: F811
    by_account = {t.account_id: t.id for t in db_session.scalars(select(Transaction))}
    for name in ("Joint", "Alex Savings", "Alex Secret"):
        _receipt(db_session, by_account[household[name]], "Perceuse sans fil", filename=f"{name}.jpg")
    assert len(_found(as_person(*ALEX), "perceuse")) == 3
    blair = as_person(*BLAIR)
    assert _found(blair, "perceuse") == [by_account[household["Joint"]]]
    assert [r["Receipts"] for r in _csv(blair, search="perceuse")] == ["Joint.jpg"]
    for hidden in ("Alex Savings", "Alex Secret"):
        body = blair.get("/api/transactions", params={"search": "perceuse", "account_id": household[hidden]}).json()
        assert (body["total"], body["items"]) == (0, [])
        assert _csv(blair, account_id=household[hidden]) == []


def test_the_csv_names_the_receipts_last(client, db_session, sample_checking_account):
    with_two = _txn(db_session, sample_checking_account.id, day=2)
    _txn(db_session, sample_checking_account.id, day=1)
    _receipt(db_session, with_two, "secret words", filename="second.pdf", created=2)
    _receipt(db_session, with_two, filename="=first.jpg", created=1)
    rows = _csv(client)
    assert list(rows[0])[-1] == "Receipts"
    assert [r["Receipts"] for r in rows] == ["'=first.jpg; second.pdf", ""]
    assert "secret words" not in client.get("/api/transactions/export").text


def test_receipt_names_cost_no_query_per_row(client, db_session, sample_checking_account):
    _receipt(db_session, _txn(db_session, sample_checking_account.id), filename="a.jpg")
    _csv(client)
    with count_queries(db_session) as few:
        _csv(client)
    for day in range(2, 12):
        _receipt(db_session, _txn(db_session, sample_checking_account.id, day=day), filename=f"{day}.jpg")
    _csv(client)
    with count_queries(db_session) as many:
        assert len(_csv(client)) == 11
    assert len(many) == len(few)
