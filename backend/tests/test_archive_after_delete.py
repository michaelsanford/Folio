"""A closed year's archive stays openable after an account in it is deleted."""
import sqlite3

import pytest

from app.core.archive_store import compress_file, decompress_file
from app.core.config import settings
from tests.test_account_visibility import household  # noqa: F401 - fixture
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture


@pytest.fixture(autouse=True)
def archive_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "DATA_DIR", tmp_path)
    return tmp_path / "archives"


def _alex(as_person):  # noqa: F811
    return as_person("alex-sub", "alex@example.com")


def _status(as_person, name):  # noqa: F811
    return as_person(f"{name}-sub", f"{name}@example.com").get("/api/periods/2024/archive").status_code


def _close_then_delete(as_person, account_id):  # noqa: F811
    alex = _alex(as_person)
    assert alex.post("/api/periods/2024/close").status_code == 200
    response = alex.delete(f"/api/accounts/{account_id}")
    assert response.status_code == 204


def _forget_owners(archive_dir, tmp_path):
    """Rewrite the stored archive as an earlier release made it."""
    (stored,) = archive_dir.rglob("*.db.zst")
    plain = tmp_path / "old.db"
    decompress_file(stored, plain)
    conn = sqlite3.connect(plain)
    conn.execute("DROP TABLE account_owners")
    conn.commit()
    conn.close()
    compress_file(plain, stored)


def test_a_deleted_household_account_leaves_the_archive_open_to_all(as_person, household):  # noqa: F811
    alex = _alex(as_person)
    for name in ("Alex Savings", "Alex Secret"):
        alex.put(f"/api/accounts/{household[name]}", json={"visibility": "HOUSEHOLD"})
    _close_then_delete(as_person, household["Joint"])
    assert (_status(as_person, "alex"), _status(as_person, "blair")) == (200, 200)


def test_a_deleted_private_account_stays_with_its_owners(as_person, household):  # noqa: F811
    _close_then_delete(as_person, household["Alex Secret"])
    assert (_status(as_person, "alex"), _status(as_person, "blair")) == (200, 403)


def test_an_old_archive_never_opens_a_deleted_private_account(as_person, household, archive_dir, tmp_path):  # noqa: F811
    _close_then_delete(as_person, household["Alex Secret"])
    _forget_owners(archive_dir, tmp_path)
    assert (_status(as_person, "alex"), _status(as_person, "blair")) == (403, 403)


def test_an_old_archive_opens_after_a_household_account_is_deleted(as_person, household, archive_dir, tmp_path):  # noqa: F811
    alex = _alex(as_person)
    for name in ("Alex Savings", "Alex Secret"):
        alex.put(f"/api/accounts/{household[name]}", json={"visibility": "HOUSEHOLD"})
    _close_then_delete(as_person, household["Joint"])
    _forget_owners(archive_dir, tmp_path)
    assert (_status(as_person, "alex"), _status(as_person, "blair")) == (200, 200)
