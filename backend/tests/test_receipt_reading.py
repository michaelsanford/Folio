"""Making a saved receipt searchable: what is read where, and what is kept."""
import io
from datetime import date, datetime

import pytest
from PIL import Image
from sqlalchemy import select

from app.core import receipt_store
from app.core.config import settings
from app.core.visibility import unrestricted
from app.models.period_closure import PeriodClosure
from app.models.receipt import Receipt
from app.models.transaction import Transaction
from app.services import receipt_reader
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture
from tests.test_receipts import ALEX, BLAIR, _add, _txn, store, txn  # noqa: F401 - fixtures

LINES = ["Quincaillerie du Coin", "Date: 2026-03-01", "Marteau 10,00", "Total 10,00 $", "Visa 4111 1111 1111 1111"]


class FakeTextract:
    def __init__(self, lines=LINES, error=None):
        self.lines, self.error, self.seen = lines, error, []

    def detect_document_text(self, Document):
        self.seen.append(Document["Bytes"])
        if self.error:
            raise self.error
        return {"Blocks": [{"BlockType": "PAGE"}, *({"BlockType": "LINE", "Text": t} for t in self.lines)]}


@pytest.fixture
def photos(monkeypatch):
    fake = FakeTextract()
    monkeypatch.setattr(settings, "FOLIO_RECEIPT_READING", True)
    monkeypatch.setattr(receipt_reader, "_client", fake)
    return fake


def picture(kind="JPEG", size=(40, 60)) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, "white").save(out, kind)
    return out.getvalue()


def text_pdf(lines) -> bytes:
    """A one-page PDF with real text, by hand: no PDF writer is installed."""
    body = "BT /F1 12 Tf 14 TL 40 700 Td " + " ".join(f"({t}) Tj T*" for t in lines) + " ET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        f"<< /Length {len(body)} >>\nstream\n{body}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, offsets = "%PDF-1.4\n", []
    for number, content in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{number} 0 obj\n{content}\nendobj\n"
    start = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n" + "".join(f"{o:010d} 00000 n \n" for o in offsets)
    return (out + f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n").encode()


def _saved(client, txn_id, data) -> str:
    return _add(client, txn_id, data).json()["id"]


def _row(db, receipt_id) -> Receipt:
    db.expire_all()
    with unrestricted():
        return db.get(Receipt, receipt_id)


def test_a_photo_is_read_and_kept(client, db_session, txn, photos):
    receipt_id = _saved(client, txn, picture())
    answer = client.post(f"/api/receipts/{receipt_id}/read")
    assert answer.status_code == 200
    body = answer.json()
    assert (body["read_status"], body["read_total_cents"], body["read_date"]) == ("read", 1000, "2026-03-01")
    # The text itself isn't sent.
    assert "read_text" not in body and "Marteau" not in answer.text
    row = _row(db_session, receipt_id)
    assert "marteau" in row.read_search and "Marteau" in row.read_text
    assert "4111" not in row.read_text and "4111" not in row.read_search


def test_reading_twice_asks_once(client, txn, photos):
    receipt_id = _saved(client, txn, picture())
    for _ in range(2):
        assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_status"] == "read"
    assert len(photos.seen) == 1


def test_a_pdf_with_text_never_leaves(client, txn, photos):
    receipt_id = _saved(client, txn, text_pdf(["Garage du Coin", "Changement huile 91.50", "Date: 2026-03-01", "Total: 91.50"]))
    assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_total_cents"] == 9150
    assert photos.seen == []


def test_a_scanned_pdf_is_sent_as_pictures(client, txn, photos):
    pages = [Image.new("RGB", (200, 300), "white") for _ in range(5)]
    out = io.BytesIO()
    pages[0].save(out, "PDF", save_all=True, append_images=pages[1:])
    receipt_id = _saved(client, txn, out.getvalue())
    assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_status"] == "read"
    assert len(photos.seen) == receipt_reader.MAX_PAGES
    assert all(p.startswith(b"\xff\xd8\xff") for p in photos.seen)


def test_webp_is_sent_as_jpeg(client, txn, photos):
    receipt_id = _saved(client, txn, picture("WEBP"))
    assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_status"] == "read"
    assert photos.seen[0].startswith(b"\xff\xd8\xff")


def test_reading_off(client, db_session, txn, monkeypatch):
    monkeypatch.setattr(settings, "FOLIO_RECEIPT_READING", False)
    receipt_id = _saved(client, txn, picture())
    answer = client.post(f"/api/receipts/{receipt_id}/read")
    assert (answer.status_code, answer.json()["detail"]["code"]) == (409, "reading_off")
    assert _row(db_session, receipt_id).read_status is None
    pdf = _saved(client, txn, text_pdf(["Garage du Coin", "Changement huile 91.50", "Date: 2026-03-01", "Total: 91.50"]))
    assert client.post(f"/api/receipts/{pdf}/read").json()["read_status"] == "read"


@pytest.mark.parametrize("error", [TimeoutError("slow"), RuntimeError("secret words from the receipt")])
def test_a_failure_keeps_the_receipt_and_can_be_retried(client, txn, photos, error, caplog):
    receipt_id = _saved(client, txn, picture())
    photos.error = error
    assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_status"] == "failed"
    assert "secret words" not in caplog.text
    assert client.get(f"/api/receipts/{receipt_id}/file").status_code == 200
    photos.error = None
    assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_status"] == "read"


def test_no_text_and_damaged_files_fail_cleanly(client, txn, photos):
    photos.lines = []
    assert client.post(f"/api/receipts/{_saved(client, txn, picture())}/read").json()["read_status"] == "failed"
    damaged = _saved(client, txn, b"%PDF-1.7\n not really")
    assert client.post(f"/api/receipts/{damaged}/read").json()["read_status"] == "failed"


def test_a_missing_file_fails(client, txn, photos, db_session):
    receipt_id = _saved(client, txn, picture())
    receipt_store.delete(_row(db_session, receipt_id).storage_key)
    assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_status"] == "failed"


def test_closed_year_is_refused_and_sends_nothing(client, db_session, sample_checking_account, photos):
    old = _txn(db_session, sample_checking_account.id, datetime(2024, 5, 1))
    receipt_id = _saved(client, old, picture())
    db_session.add(PeriodClosure(year=2024, closed_through=date(2024, 12, 31), closed_at=datetime(2025, 1, 2)))
    db_session.commit()
    assert client.post(f"/api/receipts/{receipt_id}/read").status_code == 409
    assert photos.seen == []
    assert client.get(f"/api/receipts/{receipt_id}/file").status_code == 200


def test_deleted_while_reading(client, db_session, txn, photos, monkeypatch):
    receipt_id = _saved(client, txn, picture())
    original = photos.detect_document_text

    def slow(Document):
        with unrestricted():
            db_session.query(Receipt).filter(Receipt.id == receipt_id).delete()
            db_session.commit()
        return original(Document)

    monkeypatch.setattr(photos, "detect_document_text", slow)
    assert client.post(f"/api/receipts/{receipt_id}/read").status_code == 404


def test_only_people_who_see_the_transaction_can_have_it_read(as_person, household, db_session, photos):  # noqa: F811
    by_account = {t.account_id: t.id for t in db_session.scalars(select(Transaction))}
    alex = as_person(*ALEX)
    made = [_saved(alex, by_account[household[name]], picture()) for name in ("Alex Secret", "Alex Savings")]
    blair = as_person(*BLAIR)
    assert [blair.post(f"/api/receipts/{r}/read").status_code for r in made] == [404, 404]
    assert photos.seen == []


def test_viewers_cannot_have_it_read(as_person, household, db_session, photos):  # noqa: F811
    joint = db_session.scalars(select(Transaction.id).where(Transaction.account_id == household["Joint"])).one()
    receipt_id = _saved(as_person(*ALEX), joint, picture())
    invited(db_session, "val-sub", "val@example.com", role="VIEWER")
    assert as_person("val-sub", "val@example.com").post(f"/api/receipts/{receipt_id}/read").status_code == 403
    assert photos.seen == []


class Busy(Exception):
    response = {"Error": {"Code": "ProvisionedThroughputExceededException"}}


def test_waits_when_the_reader_is_busy(client, txn, photos, monkeypatch):
    waits = []
    monkeypatch.setattr(receipt_reader.time, "sleep", waits.append)
    original, answers = photos.detect_document_text, [Busy(), Busy()]

    def busy_at_first(Document):
        if answers:
            raise answers.pop()
        return original(Document)

    monkeypatch.setattr(photos, "detect_document_text", busy_at_first)
    receipt_id = _saved(client, txn, picture())
    assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_status"] == "read"
    assert len(waits) == 2


def test_gives_up_when_it_stays_busy(client, txn, photos, monkeypatch):
    monkeypatch.setattr(receipt_reader, "_BUSY_SECONDS", 0.1)
    photos.error = Busy()
    receipt_id = _saved(client, txn, picture())
    assert client.post(f"/api/receipts/{receipt_id}/read").json()["read_status"] == "failed"
    assert len(photos.seen) == 1
