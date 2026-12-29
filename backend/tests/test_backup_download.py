"""An owner's backup download."""
import hashlib
import logging
import sqlite3
import tempfile
from pathlib import Path

import pytest
from sqlalchemy.orm import Session

from app.core.archive_store import decompress_file
from app.core import receipt_store
from app.core.config import settings
from app.core.database import Base
from app.models.account import Account
from app.models.contribution_room import ContributionRoom
from app.models.statement_file import StatementFile
from app.models.transaction import Transaction
from app.models.user_preference import UserPreference
from app.core.household import current_household_id
from app.services.archive.export import export_database, import_database
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture

ALEX, BLAIR = "cognito:alex-sub", "cognito:blair-sub"


def _statement(db, name, account_id, uploader):
    row = StatementFile(
        account_id=account_id, filename=name, file_path=name, file_hash=name, mime_type="text/csv",
        file_size=1, created_by=uploader,
    )
    db.add(row)
    db.flush()
    return row


@pytest.fixture
def records(db_session, household):  # noqa: F811
    """Nothing hidden from Alex, but each of Alex and Blair has things of their own."""
    home = current_household_id(db_session)
    for member, key, room in (("alex", ALEX, 1), ("blair", BLAIR, 2)):
        db_session.add(
            ContributionRoom(
                household_id=home, member_id=household[member], plan="TFSA", year=2026,
                room_cents=room, created_by=key,
            )
        )
        db_session.add(UserPreference(user_key=key, data='{"birth_year": 1980}'))
    _statement(db_session, "joint.csv", household["Joint"], BLAIR)
    _statement(db_session, "alex-loose.csv", None, ALEX)
    loose = _statement(db_session, "blair-loose.csv", None, BLAIR)
    txn = db_session.query(Transaction).filter(Transaction.account_id == household["Joint"]).one()
    txn.statement_file_id = loose.id
    db_session.commit()
    return {**household, "txn": txn.id}


def _alex(as_person):  # noqa: F811
    return as_person("alex-sub", "alex@example.com")


def _unpacked(data, tmp_path):
    packed, plain = tmp_path / "b.db.zst", tmp_path / "b.db"
    packed.write_bytes(data)
    decompress_file(packed, plain)
    return packed, plain


def test_it_imports_and_leaves_out_what_is_private_to_others(as_person, records, scratch_db, tmp_path, caplog):  # noqa: F811
    with caplog.at_level(logging.INFO, logger="folio.maintenance"):
        res = _alex(as_person).get("/api/maintenance/backup")
    assert res.status_code == 200, res.text
    assert res.headers["cache-control"] == "no-store"
    assert res.headers["content-type"] == "application/zstd"
    assert ".db.zst" in res.headers["content-disposition"]
    assert f"{len(res.content)} bytes" in caplog.text and "payee" not in caplog.text

    packed, _ = _unpacked(res.content, tmp_path)
    _, scratch = scratch_db
    Base.metadata.create_all(bind=scratch)
    with Session(scratch) as target:
        counts = import_database(target, packed)
        assert counts["accounts"] == 3 and counts["transactions"] == 3
        assert [r.member_id for r in target.query(ContributionRoom)] == [records["alex"]]
        assert [p.user_key for p in target.query(UserPreference)] == [ALEX]
        assert {s.filename for s in target.query(StatementFile)} == {"joint.csv", "alex-loose.csv"}
        # The row survives the file it came from being left out.
        assert target.get(Transaction, records["txn"]).statement_file_id is None


def test_the_command_line_export_stays_complete(db_session, records, tmp_path):
    counts = export_database(db_session, tmp_path / "all.zst")
    assert counts["contribution_rooms"] == 2 and counts["user_preferences"] == 2
    assert counts["statement_files"] == 3


def test_an_owner_linked_to_no_member_gets_no_rooms(as_person, records, db_session, tmp_path):  # noqa: F811
    from app.models.app_user import AppUser

    db_session.get(AppUser, ALEX).member_id = None
    for account in db_session.query(Account):
        account.visibility = None
    db_session.commit()
    res = _alex(as_person).get("/api/maintenance/backup")
    _, plain = _unpacked(res.content, tmp_path)
    conn = sqlite3.connect(plain)
    try:
        assert conn.execute("SELECT count(*) FROM contribution_rooms").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM accounts").fetchone()[0] == 3
    finally:
        conn.close()


@pytest.mark.parametrize("visibility", ["PRIVATE", "TOTALS"])
def test_refused_while_any_account_is_not_theirs_to_see(as_person, records, db_session, visibility):  # noqa: F811
    from app.models.household import HouseholdMember

    account = db_session.get(Account, records["Joint"])
    account.owners = [db_session.get(HouseholdMember, records["blair"])]
    account.visibility = visibility
    db_session.commit()
    for url in ("/api/maintenance/backup", "/api/maintenance/backup/receipts"):
        res = _alex(as_person).get(url)
        assert res.status_code == 403
    detail = res.json()["detail"]
    assert detail["code"] == "backup_has_hidden_accounts"
    assert "Blair" not in detail["message"] and not any(c.isdigit() for c in detail["message"])


@pytest.mark.parametrize("sub", ["blair-sub", "casey-sub"])
def test_only_owners_may_download(as_person, records, sub):  # noqa: F811
    # Blair can edit; Casey, new here, can only view.
    person = as_person(sub, f"{sub}@example.com")
    for url in ("/api/maintenance/backup", "/api/maintenance/backup/receipts"):
        res = person.get(url)
        assert res.status_code == 403
        assert res.json()["detail"]["code"] == "owner_only"


def test_the_receipt_list_names_each_file_with_its_checksum(as_person, records, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(settings, "DATA_DIR", tmp_path / "data")
    alex, data = _alex(as_person), b"%PDF-1.7 bill"
    added = alex.post(
        f"/api/transactions/{records['txn']}/receipts", files={"file": ("bill.pdf", data, "application/pdf")}
    ).json()
    res = alex.get("/api/maintenance/backup/receipts")
    assert res.status_code == 200, res.text
    assert res.headers["cache-control"] == "no-store"
    (row,) = res.json()
    assert row == {
        "id": added["id"],
        "filename": "bill.pdf",
        "path": row["path"],
        "sha256": hashlib.sha256(data).hexdigest(),
        "size_bytes": len(data),
    }
    assert receipt_store.get(row["path"]) == data


def test_the_passphrase_owner_gets_everything_even_in_production(client, db_session, tmp_path, monkeypatch):
    _statement(db_session, "mine.csv", None, "owner")
    _statement(db_session, "theirs.csv", None, BLAIR)
    db_session.add(UserPreference(user_key=BLAIR, data="{}"))
    db_session.commit()
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    res = client.get("/api/maintenance/backup")
    assert res.status_code == 200
    _, plain = _unpacked(res.content, tmp_path)
    conn = sqlite3.connect(plain)
    try:
        assert conn.execute("SELECT count(*) FROM statement_files").fetchone()[0] == 2
        assert conn.execute("SELECT count(*) FROM user_preferences").fetchone()[0] == 1
    finally:
        conn.close()


@pytest.mark.parametrize("limit, status", [(10, 413), (50 * 1024 * 1024, 200)])
def test_the_size_limit_and_temporary_files(client, tmp_path, monkeypatch, limit, status):
    scratch = tmp_path / "tmp"
    scratch.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(scratch))
    monkeypatch.setattr(settings, "MAX_DOWNLOAD_BYTES", limit)
    res = client.get("/api/maintenance/backup")
    assert res.status_code == status
    if status == 413:
        assert res.json()["detail"] == {
            "code": "backup_too_large",
            "message": "This backup is too large to download here. "
            "Use the command-line export described in the README.",
        }
    assert list(Path(scratch).iterdir()) == []
