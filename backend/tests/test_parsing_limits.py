"""Lengths, blank patterns, PDF expansion and balance rows."""
import io
import zlib

import pytest

from app.models.category import Category
from app.models.transaction import Transaction
from app.services.ingestion import pdf_limits
from app.services.ingestion.pdf_parser import _parse_line, _table_rows, parse_pdf_content


def _item(**fields):
    return {
        "transaction_date": "2026-03-01",
        "raw_payee": "Corner shop",
        "normalized_payee": "Corner shop",
        "amount": -4.0,
        "import_hash": "row-1",
        **fields,
    }


@pytest.mark.parametrize(
    "field, value",
    [("raw_payee", "p" * 256), ("normalized_payee", "p" * 256), ("notes", "n" * 501), ("import_hash", "h" * 65), ("currency", "CADX")],
)
def test_a_value_too_long_for_its_column_is_a_422_naming_it(client, sample_checking_account, field, value):
    response = client.post(
        "/api/ingestion/commit", json={"account_id": sample_checking_account.id, "items": [_item(**{field: value})]}
    )
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"][-1] == field


def test_a_note_longer_than_the_split_memo_is_still_imported(client, db_session, sample_checking_account):
    response = client.post(
        "/api/ingestion/commit",
        json={"account_id": sample_checking_account.id, "items": [_item(notes="n" * 400)]},
    )
    assert response.status_code == 200
    txn = db_session.query(Transaction).one()
    assert (len(txn.notes), len(txn.splits[0].memo)) == (400, 255)


def test_a_statement_with_very_long_text_and_bank_ids_imports(client, sample_checking_account):
    ofx = f"""OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260301<TRNAMT>-4.00<FITID>{"9" * 90}<NAME>{"N" * 300}</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>""".encode()
    preview = client.post(
        "/api/ingestion/upload-preview",
        data={"account_id": sample_checking_account.id},
        files={"file": ("s.ofx", io.BytesIO(ofx), "application/x-ofx")},
    ).json()
    (item,) = preview["items"]
    assert len(item["import_hash"]) == 64 and len(item["raw_payee"]) <= 255
    committed = client.post(
        "/api/ingestion/commit", json={"account_id": sample_checking_account.id, "items": [item]}
    )
    assert committed.json()["committed_count"] == 1


@pytest.mark.parametrize("pattern", ["   ", "\t"])
def test_blank_rule_patterns_are_refused_on_create_and_update(client, db_session, pattern):
    category = db_session.query(Category).first()
    body = {"category_id": category.id, "pattern": pattern}
    response = client.post("/api/rules", json=body)
    assert response.status_code == 422
    rule = client.post("/api/rules", json={**body, "pattern": "CORNER SHOP"}).json()
    response = client.put(f"/api/rules/{rule['id']}", json={"pattern": pattern})
    assert response.status_code == 422
    response = client.put(f"/api/rules/{rule['id']}", json={"pattern": ""})
    assert response.status_code == 422


def _pdf(content: bytes) -> bytes:
    """A one-page PDF whose page content is ``content``, compressed."""
    packed = zlib.compress(content, 9)
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
        b"<< /Length %d /Filter /FlateDecode >>\nstream\n" % len(packed) + packed + b"\nendstream",
    ]
    out, offsets = bytearray(b"%PDF-1.4\n"), []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    start = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    out += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % (len(objects) + 1, start)
    return bytes(out)


def test_a_pdf_that_expands_past_the_limit_is_refused(client, sample_checking_account):
    bomb = _pdf(b" " * (pdf_limits.MAX_DECODED_BYTES + 1))
    assert len(bomb) < 100_000
    response = client.post(
        "/api/ingestion/upload-preview",
        data={"account_id": sample_checking_account.id},
        files={"file": ("s.pdf", io.BytesIO(bomb), "application/pdf")},
    )
    assert response.status_code == 400
    assert response.json()["detail"] == pdf_limits.TOO_LARGE_MESSAGE


def test_an_ordinary_compressed_pdf_is_still_read(db_session):
    preview = parse_pdf_content(db_session, None, _pdf(b"q Q " * 1000), "s.pdf")
    assert preview.total_parsed == 0


@pytest.mark.parametrize(
    "line",
    ["Mar 5 Mar 6 New Balance 129.99", "03/05 NEW BALANCE 129.99 870.01"],
)
def test_a_purchase_at_a_shop_called_new_balance_is_a_transaction(line):
    row = _parse_line(line)
    assert row.payee.lower() == "new balance" and row.amount.value == 129.99


@pytest.mark.parametrize("line", ["Mar 31 New Balance $500.00", "03/31 Closing balance 500.00 870.01"])
def test_balance_lines_are_still_balances(line):
    assert _parse_line(line).amount is None


def test_a_table_row_with_a_debit_at_new_balance_is_a_transaction():
    rows, errors = _table_rows(
        [["Date", "Description", "Debit", "Credit"], ["2026-03-05", "New Balance", "129.99", ""]]
    )
    assert [(row.payee, row.amount.value) for row in rows] == [("New Balance", -129.99)]
    assert errors == []
