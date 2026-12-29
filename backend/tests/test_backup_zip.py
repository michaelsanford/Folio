"""The backup .zip: the database export and the receipt files in one archive."""
import hashlib
import logging
import zipfile

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import cli
from app.core import receipt_store
from app.core.config import settings
from app.core.database import Base
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.receipt import Receipt
from app.services import receipts
from app.services.archive import backup_zip
from tests.conftest import new_scratch_database
from tests.test_receipts import JPEG, PDF, PNG, WEBP, _txn

DB = "folio-backup.db.zst"


@pytest.fixture
def world(tmp_path, monkeypatch):
    """A source database holding four receipts, and an empty target to import into."""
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
            keys = [
                receipts.add_receipt(db, found, data, kind, "name-not-logged")[0].storage_key
                for data, kind in ((JPEG, "image/jpeg"), (PNG, "image/png"), (WEBP, "image/webp"),
                                   (PDF, "application/pdf"))
            ]
        yield World(tmp_path, monkeypatch, source, target, keys)
    finally:
        for _, drop in engines:
            drop()


class World:
    def __init__(self, tmp_path, monkeypatch, source, target, keys):
        self.tmp, self.monkeypatch, self.source, self.target, self.keys = tmp_path, monkeypatch, source, target, keys
        self.data = dict(zip(keys, (JPEG, PNG, WEBP, PDF), strict=True))
        self.zip = tmp_path / "folio-backup.zip"

    def export(self, *args, path=None):
        self.monkeypatch.setattr(cli, "_admin_engine", lambda: self.source)
        assert cli.main(["export", str(path or self.zip), *args]) == 0

    def load(self, path=None):
        self.monkeypatch.setattr(settings, "DATA_DIR", self.tmp / "new")
        self.monkeypatch.setattr(cli, "_admin_engine", lambda: self.target)
        assert cli.main(["import", str(path or self.zip)]) == 0

    def restored(self) -> dict[str, bytes]:
        """Every imported receipt that opens, checked against its row."""
        found = {}
        with Session(self.target) as db:
            for row in db.scalars(select(Receipt)):
                try:
                    data = receipt_store.get(row.storage_key)
                except (receipt_store.ReceiptFileMissingError, ValueError):
                    continue
                assert hashlib.sha256(data).hexdigest() == row.sha256
                found[row.storage_key] = data
        return found

    def rewrite(self, change, compression=zipfile.ZIP_STORED):
        """Write the backup again with ``change`` applied to its entries."""
        with zipfile.ZipFile(self.zip) as archive:
            entries = {name: archive.read(name) for name in archive.namelist()}
        change(entries)
        with zipfile.ZipFile(self.zip, "w", compression) as archive:
            for name, data in entries.items():
                archive.writestr(name, data)


def test_every_receipt_comes_back(world, caplog):
    world.export()
    with zipfile.ZipFile(world.zip) as archive:
        assert archive.testzip() is None
        assert {i.compress_type for i in archive.infolist()} == {zipfile.ZIP_STORED}
        assert sorted(archive.namelist()) == sorted([DB, "checksums.txt", *world.keys])
        for line in archive.read("checksums.txt").decode().splitlines():
            digest, path = line.split("  ")
            assert hashlib.sha256(archive.read(path)).hexdigest() == digest
    world.load()
    assert world.restored() == world.data
    assert "name-not-logged" not in caplog.text


def test_a_missing_and_a_damaged_file_are_listed_and_the_rest_kept(world, caplog):
    gone, damaged, *kept = world.keys
    receipt_store.delete(gone)
    receipt_store.put(damaged, b"changed", "image/png")
    world.export()
    with zipfile.ZipFile(world.zip) as archive:
        assert sorted(archive.read("missing.txt").decode().splitlines()) == sorted([gone, damaged])
        assert sorted(archive.namelist()) == sorted([DB, "checksums.txt", "missing.txt", *kept])
    assert gone.rsplit("/", 1)[1] in caplog.text
    world.load()
    assert world.restored() == {key: world.data[key] for key in kept}


@pytest.mark.parametrize("compression", [zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED])
def test_altered_entries_are_left_out(world, caplog, compression):
    altered, bomb, unlisted, kept = world.keys
    world.export()

    def change(entries):
        entries[altered] = bytes(len(world.data[altered]))
        entries[bomb] = bytes(10_000_000)
        lines = entries["checksums.txt"].decode().splitlines(keepends=True)
        entries["checksums.txt"] = "".join(line for line in lines if unlisted not in line).encode()
        # Never read: only the database entry and the rows' keys are.
        entries["../../evil"] = entries["receipts/../../evil"] = entries["/abs/evil"] = b"evil"

    world.rewrite(change, compression)
    world.load()
    assert world.restored() == {kept: world.data[kept]}
    assert not list(world.tmp.rglob("evil"))
    assert "3 not restored" in caplog.text


def test_a_damaged_entry_is_left_out(world):
    world.export()
    raw = bytearray(world.zip.read_bytes())
    raw[raw.index(PDF)] ^= 1
    world.zip.write_bytes(raw)
    world.load()
    assert set(world.restored()) == set(world.keys[:3])


def test_a_row_naming_a_path_is_refused(world):
    with Session(world.source) as db:
        row = db.scalars(select(Receipt).where(Receipt.storage_key == world.keys[0])).one()
        row.storage_key = "receipts/../../evil"
        db.commit()
    world.export()  # listed as missing: the key is never opened
    world.rewrite(lambda entries: entries.update({"receipts/../../evil": JPEG}))
    world.load()
    assert set(world.restored()) == set(world.keys[1:])
    assert not list(world.tmp.rglob("evil"))


@pytest.mark.parametrize("damage", ["altered", "absent", "no list", "not a database", "cut short"])
def test_a_bad_database_part_stops_before_anything_is_written(world, damage):
    world.export()
    with Session(world.target) as db:
        db.add(Category(name="Seeded by a fresh install", slug="seeded"))
        db.commit()

    def change(entries):
        if damage == "altered":
            entries[DB] += b"x"
        elif damage == "absent":
            del entries[DB]
        elif damage == "no list":
            del entries["checksums.txt"]
        elif damage == "not a database":
            entries[DB] = b"junk"
            entries["checksums.txt"] = f"{hashlib.sha256(b'junk').hexdigest()}  {DB}\n".encode()

    world.rewrite(change)
    if damage == "cut short":
        world.zip.write_bytes(world.zip.read_bytes()[:200])
    with pytest.raises(RuntimeError, match="Nothing was imported"):
        world.load()
    assert not (world.tmp / "new").exists()
    with Session(world.target) as db:
        assert [c.name for c in db.query(Category)] == ["Seeded by a fresh install"]
        assert db.query(Account).count() == 0


def test_the_database_alone_and_without_receipts(world, caplog):
    bare = world.tmp / "folio.db.zst"
    with caplog.at_level(logging.INFO, logger="folio.cli"):
        world.export(path=bare)
    assert "Receipt files aren't included" in caplog.text
    assert bare.read_bytes()[:4] == b"\x28\xb5\x2f\xfd"  # zstd, not a zip
    world.export("--no-receipts")
    with zipfile.ZipFile(world.zip) as archive:
        assert sorted(archive.namelist()) == ["checksums.txt", DB]
    world.load()
    assert world.restored() == {}


@pytest.mark.parametrize("name", ["folio.db.zst", "folio.zip"])
def test_a_failed_export_leaves_the_folder_as_it_was(world, name):
    out = world.tmp / "out"
    out.mkdir()
    (out / name).write_bytes(b"earlier backup")

    def fail(db, dest, private_to=None):
        dest.write_bytes(b"half")
        raise OSError("disk")

    world.monkeypatch.setattr("app.services.archive.export.export_database", fail)
    world.monkeypatch.setattr(backup_zip, "export_database", fail)
    with pytest.raises(OSError):
        world.export(path=out / name)
    assert [p.name for p in out.iterdir()] == [name] and (out / name).read_bytes() == b"earlier backup"


def test_receipts_need_the_bucket_on_the_serverless_database(world, capsys):
    world.export()
    world.monkeypatch.setattr(settings, "DSQL_ENDPOINT", "cluster.example")
    world.monkeypatch.setattr(settings, "S3_BUCKET_NAME", "")
    for command in (["export", str(world.zip)], ["import", str(world.zip)]):
        with pytest.raises(SystemExit):
            cli.main(command)
        assert "S3_BUCKET_NAME" in capsys.readouterr().err
    # Without receipts no bucket is wanted.
    for extra, name in ((["--no-receipts"], "a.zip"), ([], "a.db.zst")):
        world.export(*extra, path=world.tmp / name)
