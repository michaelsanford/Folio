"""Receipts: accepted files, who reaches them, and that rows and files stay in step."""
import hashlib
import io
from datetime import date, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import clock, receipt_store
from app.core.config import settings
from app.core.database import Base
from app.core.period_lock import PeriodClosedError
from app.core.visibility import unrestricted
from app.models.account import Account, AccountType
from app.models.period_closure import PeriodClosure
from app.models.receipt import Receipt
from app.models.transaction import Transaction
from app.services import receipts
from app.services.archive.receipt_files import copy_out, put_back
from tests.conftest import new_scratch_database
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_mcp_tool_fixes import _call
from tests.test_mcp_tools import mcp_env  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person, invited  # noqa: F401 - fixture

ALEX = ("alex-sub", "alex@example.com")
BLAIR = ("blair-sub", "blair@example.com")
JPEG = b"\xff\xd8\xff\xe0 photo"
PNG = b"\x89PNG\r\n\x1a\n picture"
WEBP = b"RIFF\x10\x00\x00\x00WEBPVP8 data"
PDF = b"%PDF-1.7\n receipt"


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "DATA_DIR", tmp_path / "data")
    return tmp_path / "data" / "receipts"


def _files(store) -> list:
    return sorted(p for p in store.rglob("*") if p.is_file()) if store.exists() else []


def _txn(db, account_id, when=datetime(2026, 3, 1)) -> str:
    txn = Transaction(account_id=account_id, transaction_date=when, raw_payee="Shop", amount=-10)
    db.add(txn)
    db.commit()
    return txn.id


@pytest.fixture
def txn(db_session, sample_checking_account):
    return _txn(db_session, sample_checking_account.id)


def _add(client, txn_id, data=JPEG, name="a.jpg", declared="image/jpeg"):
    return client.post(f"/api/transactions/{txn_id}/receipts", files={"file": (name, io.BytesIO(data), declared)})


def _rows(db) -> list[Receipt]:
    db.expire_all()
    with unrestricted():
        return list(db.scalars(select(Receipt)))


@pytest.mark.parametrize(
    "data, expected", [(JPEG, "image/jpeg"), (PNG, "image/png"), (WEBP, "image/webp"), (PDF, "application/pdf")]
)
def test_the_bytes_decide_the_type_and_it_is_served_safely(client, db_session, store, txn, data, expected):
    res = _add(client, txn, data, name="caf\u00e9.jpg", declared="text/html")
    assert res.status_code == 201, res.text
    body = res.json()
    # Never the storage key, nor the text read from the file.
    figures = ("status", "total_cents", "date", "gst_cents", "hst_cents", "provincial_cents", "provincial_kind", "tax_cents")
    assert set(body) == {
        "id", "transaction_id", "filename", "content_type", "size_bytes", "created_at", *(f"read_{f}" for f in figures)
    }
    assert body["content_type"] == expected and body["size_bytes"] == len(data)
    row = _rows(db_session)[0]
    assert row.storage_key == f"receipts/{row.household_id}/{clock.today().year}/{row.id}"
    assert row.sha256 == hashlib.sha256(data).hexdigest()
    assert [p.name for p in _files(store)] == [row.id]

    served = client.get(f"/api/receipts/{body['id']}/file")
    assert served.status_code == 200 and served.content == data
    assert served.headers["content-type"] == expected
    how = "attachment" if expected == "application/pdf" else "inline"
    assert served.headers["content-disposition"] == f"{how}; filename=\"caf_.jpg\"; filename*=UTF-8''caf%C3%A9.jpg"
    assert served.headers.get_list("content-security-policy") == ["default-src 'none'; sandbox"]
    assert served.headers.get_list("cache-control") == ["private, no-store"]
    assert served.headers["x-content-type-options"] == "nosniff"
    assert client.get(f"/api/transactions/{txn}").json()["receipt_count"] == 1
    assert [r["id"] for r in client.get(f"/api/transactions/{txn}/receipts").json()] == [body["id"]]


@pytest.mark.parametrize(
    "data",
    [b"<!DOCTYPE html><script>alert(1)</script>", b"<svg xmlns='http://www.w3.org/2000/svg'/>", b"GIF89a", b" %PDF-"],
)
def test_other_types_are_refused_whatever_they_are_called(client, db_session, store, txn, data):
    res = _add(client, txn, data, name="photo.jpg")
    assert res.status_code == 415 and res.json()["detail"]["code"] == "receipt_type"
    assert _rows(db_session) == [] and _files(store) == []


def test_size_emptiness_duplicates_and_the_limit_of_ten(client, db_session, store, txn, monkeypatch):
    monkeypatch.setattr(settings, "MAX_UPLOAD_SIZE_BYTES", 64)
    assert _add(client, txn, JPEG + b"x" * 64).status_code == 413
    assert _add(client, txn, b"").status_code == 422
    first = _add(client, txn)
    again = _add(client, txn, name="other.jpg")
    assert (first.status_code, again.status_code) == (201, 200)
    assert again.json() == first.json() and len(_files(store)) == 1
    for i in range(9):
        assert _add(client, txn, JPEG + str(i).encode()).status_code == 201
    res = _add(client, txn, JPEG + b"eleventh")
    assert res.status_code == 409 and res.json()["detail"]["code"] == "too_many_receipts"
    assert _add(client, txn).status_code == 200  # still the one already there
    assert len(_rows(db_session)) == 10 and len(_files(store)) == 10


@pytest.mark.parametrize(
    "given, kept",
    [
        ("../../etc/passwd", "passwd"),
        ("C:\\Users\\me\\bill.jpg", "bill.jpg"),
        ("a\r\nb\u202etxt.jpg", "abtxt.jpg"),
        ("..", "receipt.jpg"),
        ("", "receipt.jpg"),
        (None, "receipt.jpg"),
        ("n" * 300 + ".jpeg", "n" * 250 + ".jpeg"),
    ],
)
def test_filenames_lose_paths_and_control_characters(given, kept):
    assert receipts.clean_filename(given, "image/jpeg") == kept


@pytest.mark.parametrize(
    "key",
    ["receipts/../x", "receipts/h/2026/..", "archives/h/2026/r", "receipts/h/26/r", "receipts/h/2026/r/x",
     "receipts/h/2026/r\n", "/receipts/h/2026/r"],
)
def test_keys_have_one_shape(key):
    with pytest.raises(ValueError):
        receipt_store.put(key, b"x", "image/jpeg")


def test_deleting_removes_the_row_then_the_file(client, db_session, store, txn, monkeypatch):
    first = _add(client, txn).json()["id"]
    second = _add(client, txn, PNG).json()["id"]
    assert client.delete(f"/api/receipts/{first}").status_code == 204
    assert [r.id for r in _rows(db_session)] == [second] and len(_files(store)) == 1
    assert client.get(f"/api/receipts/{first}/file").status_code == 404

    def refuse(key):
        raise receipt_store.ReceiptStorageError("no")

    monkeypatch.setattr(receipt_store, "delete", refuse)
    assert client.delete(f"/api/receipts/{second}").status_code == 204
    assert _rows(db_session) == [] and len(_files(store)) == 1


def test_storage_trouble_is_a_plain_503(client, db_session, store, txn, monkeypatch):
    made = _add(client, txn).json()["id"]
    _files(store)[0].unlink()
    res = client.get(f"/api/receipts/{made}/file")
    assert res.status_code == 503 and res.json()["detail"]["code"] == "receipts_unavailable"

    def refuse(*args, **kwargs):
        raise OSError("disk")

    monkeypatch.setattr(receipt_store.os, "replace", refuse)
    assert _add(client, txn, PNG).status_code == 503
    assert len(_rows(db_session)) == 1 and _files(store) == []


def test_a_failed_commit_leaves_neither_row_nor_file(db_session, store, txn, monkeypatch):
    target = receipts.transaction_for(db_session, txn)

    def fail():
        db_session.flush()
        raise RuntimeError("lost")

    monkeypatch.setattr(db_session, "commit", fail)
    with pytest.raises(RuntimeError):
        receipts.add_receipt(db_session, target, JPEG, "image/jpeg", "a.jpg")
    assert _rows(db_session) == [] and _files(store) == []


def test_closed_years_can_be_read_but_not_changed(client, db_session, store, sample_checking_account):
    old = _txn(db_session, sample_checking_account.id, datetime(2024, 5, 1))
    made = _add(client, old).json()["id"]
    db_session.add(PeriodClosure(year=2024, closed_through=date(2024, 12, 31), closed_at=datetime(2025, 1, 2)))
    db_session.commit()

    for res in (_add(client, old, PNG), client.delete(f"/api/receipts/{made}")):
        assert res.status_code == 409 and res.json()["detail"]["code"] == "period_closed"
    assert client.get(f"/api/receipts/{made}/file").content == JPEG
    assert len(_rows(db_session)) == 1 and len(_files(store)) == 1
    # The lock itself, not only the route's early check.
    with pytest.raises(PeriodClosedError):
        receipts.remove_receipt(db_session, _rows(db_session)[0])


def test_a_closed_account_still_takes_receipts(client, db_session, sample_checking_account, txn):
    db_session.get(Account, sample_checking_account.id).is_active = False
    db_session.commit()
    assert _add(client, txn).status_code == 201


def test_hidden_transactions_are_not_found(as_person, household, db_session):  # noqa: F811
    by_account = {t.account_id: t.id for t in db_session.scalars(select(Transaction))}
    alex = as_person(*ALEX)
    made = {name: _add(alex, by_account[household[name]]).json()["id"] for name in ("Alex Secret", "Alex Savings")}
    blair = as_person(*BLAIR)
    for name, receipt_id in made.items():
        url = f"/api/transactions/{by_account[household[name]]}/receipts"
        assert blair.get(url).status_code == 404
        assert _add(blair, by_account[household[name]], PNG).status_code == 404
        assert blair.get(f"/api/receipts/{receipt_id}/file").status_code == 404
        assert blair.delete(f"/api/receipts/{receipt_id}").status_code == 404
    assert [t["receipt_count"] for t in blair.get("/api/transactions").json()["items"]] == [0]
    assert len(_rows(db_session)) == 2


def test_viewers_open_receipts_but_cannot_change_them(as_person, household, db_session):  # noqa: F811
    joint = db_session.scalars(select(Transaction.id).where(Transaction.account_id == household["Joint"])).one()
    made = _add(as_person(*ALEX), joint).json()["id"]
    invited(db_session, "val-sub", "val@example.com", role="VIEWER")
    val = as_person("val-sub", "val@example.com")
    assert val.get(f"/api/receipts/{made}/file").status_code == 200
    assert _add(val, joint, PNG).status_code == 403
    assert val.delete(f"/api/receipts/{made}").status_code == 403


def test_deleting_a_transaction_or_account_removes_its_files(client, db_session, store, sample_checking_account):
    one, two = (_txn(db_session, sample_checking_account.id) for _ in range(2))
    assert _add(client, one).status_code == 201
    assert _add(client, two).status_code == 201
    assert client.delete(f"/api/transactions/{one}").status_code == 204
    assert len(_files(store)) == 1 and len(_rows(db_session)) == 1
    assert client.delete(f"/api/accounts/{sample_checking_account.id}").status_code == 204
    assert _files(store) == [] and _rows(db_session) == []


def test_resetting_demo_data_removes_files(client, db_session, store, txn):
    from app.services.seed.demo_seeder import seed_canadian_demo_dataset

    assert _add(client, txn).status_code == 201
    seed_canadian_demo_dataset(db_session, force=True)
    assert _files(store) == [] and _rows(db_session) == []


class _Bucket:
    def __init__(self):
        self.objects, self.puts = {}, []

    def put_object(self, **kwargs):
        self.puts.append(kwargs)
        self.objects[kwargs["Key"]] = kwargs["Body"]

    def get_object(self, Bucket, Key):
        if Key not in self.objects:
            # Without permission to list, a missing object is "denied".
            error = RuntimeError("denied")
            error.response = {"Error": {"Code": "AccessDenied"}}
            raise error
        return {"Body": io.BytesIO(self.objects[Key])}

    def delete_object(self, Bucket, Key):
        self.objects.pop(Key, None)

    def delete_objects(self, Bucket, Delete):
        for item in Delete["Objects"]:
            self.objects.pop(item["Key"], None)
        return {}


def test_on_lambda_files_go_to_the_bucket(monkeypatch, store):
    bucket = _Bucket()
    monkeypatch.setattr(receipt_store, "get_s3_client", lambda region: bucket)
    monkeypatch.setattr(settings, "S3_BUCKET_NAME", "vault")
    monkeypatch.setenv("AWS_LAMBDA_FUNCTION_NAME", "folio")
    keys = [receipt_store.receipt_key("house", 2026, f"r{i}") for i in range(3)]
    for key in keys:
        receipt_store.put(key, JPEG, "image/jpeg")
    # Standard storage class: none is named.
    assert bucket.puts[0] == {"Bucket": "vault", "Key": keys[0], "Body": JPEG, "ContentType": "image/jpeg"}
    assert receipt_store.get(keys[0]) == JPEG
    receipt_store.delete(keys[0])
    with pytest.raises(receipt_store.ReceiptFileMissingError):
        receipt_store.get(keys[0])
    receipt_store.discard(keys[1:])
    assert bucket.objects == {} and not store.exists()


def test_export_and_import_carry_the_files(tmp_path, monkeypatch):
    from app import cli

    engines = [new_scratch_database() for _ in range(2)]
    try:
        for scratch, _ in engines:
            Base.metadata.create_all(bind=scratch)
        source, target = engines[0][0], engines[1][0]
        monkeypatch.setattr(settings, "DATA_DIR", tmp_path / "old")
        with Session(source) as db:
            account = Account(name="Chequing", type=AccountType.CHECKING)
            db.add(account)
            db.commit()
            found = receipts.transaction_for(db, _txn(db, account.id))
            kept, _ = receipts.add_receipt(db, found, JPEG, "image/jpeg", "a.jpg")
            lost, _ = receipts.add_receipt(db, found, PNG, "image/png", "b.png")
            kept_key, lost_key = kept.storage_key, lost.storage_key
        receipt_store.delete(lost_key)

        export, folder = tmp_path / "folio.db.zst", tmp_path / "backup"
        monkeypatch.setattr(cli, "_admin_engine", lambda: source)
        assert cli.main(["export", str(export), "--receipts", str(folder)]) == 0
        assert (folder / kept_key.removeprefix("receipts/")).read_bytes() == JPEG

        monkeypatch.setattr(settings, "DATA_DIR", tmp_path / "new")
        monkeypatch.setattr(cli, "_admin_engine", lambda: target)
        assert cli.main(["import", str(export), "--receipts", str(folder)]) == 0
        assert receipt_store.get(kept_key) == JPEG
        with pytest.raises(receipt_store.ReceiptFileMissingError):
            receipt_store.get(lost_key)
        with Session(target) as db:
            assert len(db.scalars(select(Receipt)).all()) == 2
    finally:
        for _, drop in engines:
            drop()


def test_put_back_refuses_altered_files_and_bad_keys(client, db_session, store, txn, tmp_path):
    _add(client, txn)
    _add(client, txn, PNG)
    folder = tmp_path / "out"
    assert copy_out(db_session, folder) == {"copied": 2, "failed": 0}
    first, second = _rows(db_session)
    # The folder may keep the prefix too.
    household_dir = first.storage_key.split("/")[1]
    (folder / "receipts").mkdir()
    (folder / household_dir).rename(folder / "receipts" / household_dir)
    assert put_back(db_session, folder) == {"copied": 2, "failed": 0}
    next(folder.rglob(first.id)).write_bytes(b"altered")
    second.storage_key = "receipts/../../x"
    db_session.commit()
    assert put_back(db_session, folder) == {"copied": 0, "failed": 2}


def test_mcp_shows_receipt_details_only(mcp_env, db_session):  # noqa: F811
    client, token, checking = mcp_env
    txn_id = _txn(db_session, checking.id)
    assert _add(client, txn_id, PDF, name="bill.pdf").status_code == 201
    found = _call(client, token, "get_transaction", {"transaction_id": txn_id})
    assert found["receipts"] == [{"filename": "bill.pdf", "type": "application/pdf", "size": len(PDF)}]
    assert found["receipt_count"] == 1
