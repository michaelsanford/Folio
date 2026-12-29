"""One ``.zip`` holding a whole backup: the database export and the receipt files.

    folio-backup.db.zst           the database export (export.py)
    receipts/<household>/<yyyy>/<id>
    checksums.txt                 "<sha256>  <path>" for each entry above
    missing.txt                   files that couldn't be included, only if any

The browser writes the same layout (frontend/src/utils/backupArchive.ts).
Reading takes only the database entry and the keys the imported rows name, so
no path in an archive is ever used on disk.
"""
from __future__ import annotations

import hashlib
import logging
import os
import sqlite3
import tempfile
import zipfile
import zlib
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path

from compression import zstd
from sqlalchemy.orm import Session

from app.core import receipt_store
from app.core.archive_store import CHUNK
from app.core.config import settings
from app.services.archive.export import export_database
from app.services.archive.receipt_files import _report, _rows

logger = logging.getLogger("folio.receipts")

DATABASE_ENTRY = "folio-backup.db.zst"
CHECKSUMS_ENTRY = "checksums.txt"
MISSING_ENTRY = "missing.txt"
# Far above anything Folio writes: they only stop a crafted file filling the disk or memory.
MAX_DATABASE_BYTES = 2 * 1024**3
MAX_UNPACKED_DATABASE_BYTES = 8 * 1024**3
MAX_CHECKSUMS_BYTES = 32 * 1024**2
MAX_RECEIPT_BYTES = 128 * 1024**2
# What zip tools write, and what can be read a bounded piece at a time.
_METHODS = (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)


@contextmanager
def replacing(dest: Path) -> Iterator[Path]:
    """A temporary file beside ``dest``, renamed onto it only on success."""
    handle, name = tempfile.mkstemp(dir=dest.parent, prefix=".folio-", suffix=".part")
    os.close(handle)
    part = Path(name)
    try:
        yield part
        os.replace(part, dest)
    finally:
        part.unlink(missing_ok=True)


def write_backup(db: Session, dest: Path, receipts: bool = True) -> dict[str, int]:
    """Write the database export and, with ``receipts``, every receipt file to
    ``dest``; returns row counts. A file that is missing or damaged is named in
    ``missing.txt`` and the rest are still added."""
    with replacing(dest) as part, tempfile.TemporaryDirectory(prefix="folio-backup-") as tmp:
        database = Path(tmp) / DATABASE_ENTRY
        counts = export_database(db, database)
        with database.open("rb") as packed:
            sums = [(hashlib.file_digest(packed, "sha256").hexdigest(), DATABASE_ENTRY)]
        with zipfile.ZipFile(part, "w", zipfile.ZIP_STORED) as archive:
            archive.write(database, DATABASE_ENTRY)
            if receipts:
                _add_receipts(db, archive, sums)
            archive.writestr(CHECKSUMS_ENTRY, "".join(f"{digest}  {path}\n" for digest, path in sums))
    return counts


def _add_receipts(db: Session, archive: zipfile.ZipFile, sums: list[tuple[str, str]]) -> None:
    done, problems, missing = 0, [], []
    for receipt_id, key, sha256, _, _ in _rows(db):
        try:
            data = receipt_store.get(key)
        except receipt_store.ReceiptFileMissingError:
            problem = "the file couldn't be found or read"
        except (receipt_store.ReceiptStorageError, ValueError, OSError) as exc:
            problem = f"not added ({type(exc).__name__})"
        else:
            if hashlib.sha256(data).hexdigest() == sha256:
                archive.writestr(key, data)
                sums.append((sha256, key))
                done += 1
                continue
            problem = "the stored file doesn't match its checksum"
        problems.append((receipt_id, problem))
        missing.append(key)
    if missing:
        archive.writestr(MISSING_ENTRY, "".join(f"{key}\n" for key in missing))
    _report("Added", done, problems)


def is_zip(path: Path) -> bool:
    with path.open("rb") as file:
        return file.read(4) == b"PK\x03\x04"


def has_receipts(path: Path) -> bool:
    try:
        with zipfile.ZipFile(path) as archive:
            return any(name.startswith(receipt_store.RECEIPT_PREFIX) for name in archive.namelist())
    except zipfile.BadZipFile:
        return False  # open_backup says what is wrong with it.


class BackupArchive:
    """An opened backup whose database part has been checked."""

    def __init__(self, archive: zipfile.ZipFile, database: Path, sums: dict[str, str]):
        self.database = database
        self._archive = archive
        self._sums = sums

    def restore_receipts(self, db: Session) -> dict[str, int]:
        """Store the files under the keys the imported rows name."""
        limit = max(MAX_RECEIPT_BYTES, settings.MAX_UPLOAD_SIZE_BYTES)
        done, problems = 0, []
        for receipt_id, key, sha256, content_type, size in _rows(db):
            try:
                receipt_store.check_key(key)
                if key not in self._archive.NameToInfo:
                    problems.append((receipt_id, "not in the backup"))
                    continue
                entry = self._archive.getinfo(key)
                if entry.file_size != size or size > limit or entry.compress_type not in _METHODS:
                    problems.append((receipt_id, "the file doesn't match its record"))
                    continue
                with self._archive.open(entry) as file:
                    data = file.read(size + 1)
                if not hashlib.sha256(data).hexdigest() == sha256 == self._sums.get(key):
                    problems.append((receipt_id, "the file doesn't match its checksum"))
                    continue
                receipt_store.put(key, data, content_type)
            except (zipfile.BadZipFile, zlib.error, EOFError):
                problems.append((receipt_id, "the file is damaged"))
            except (receipt_store.ReceiptStorageError, ValueError, OSError, RuntimeError) as exc:
                problems.append((receipt_id, f"not copied ({type(exc).__name__})"))
            else:
                done += 1
        return _report("Restored", done, problems)


def _copy_bounded(source, dest: Path, limit: int) -> str:
    """Copy ``source`` to ``dest`` a piece at a time; returns the SHA-256."""
    digest, total = hashlib.sha256(), 0
    with dest.open("wb") as out:
        while chunk := source.read(CHUNK):
            total += len(chunk)
            if total > limit:
                raise ValueError("larger than a backup can be")
            digest.update(chunk)
            out.write(chunk)
    return digest.hexdigest()


def _checksums(archive: zipfile.ZipFile) -> dict[str, str]:
    entry = archive.getinfo(CHECKSUMS_ENTRY)
    if entry.compress_type not in _METHODS:
        raise ValueError("unsupported compression")
    with archive.open(entry) as file:
        data = file.read(MAX_CHECKSUMS_BYTES + 1)
    if len(data) > MAX_CHECKSUMS_BYTES:
        raise ValueError("the checksum list is too large")
    sums = {}
    for line in data.decode("utf-8").splitlines():
        digest, _, path = line.partition("  ")
        sums[path] = digest
    return sums


@contextmanager
def open_backup(path: Path) -> Iterator[BackupArchive]:
    """Open a backup ``.zip``, raising RuntimeError before the caller writes
    anything if its database part is absent or damaged."""
    with tempfile.TemporaryDirectory(prefix="folio-import-") as tmp:
        database, plain = Path(tmp) / DATABASE_ENTRY, Path(tmp) / "check.db"
        try:
            archive = zipfile.ZipFile(path)
        except zipfile.BadZipFile as exc:
            raise RuntimeError("This isn't a readable backup .zip. Nothing was imported.") from exc
        with archive:
            try:
                sums = _checksums(archive)
                entry = archive.getinfo(DATABASE_ENTRY)
                if entry.compress_type not in _METHODS:
                    raise ValueError("unsupported compression")
                with archive.open(entry) as file:
                    if _copy_bounded(file, database, MAX_DATABASE_BYTES) != sums.get(DATABASE_ENTRY):
                        raise ValueError("it doesn't match its checksum")
                with zstd.open(database, "rb") as file:
                    _copy_bounded(file, plain, MAX_UNPACKED_DATABASE_BYTES)
                with closing(sqlite3.connect(plain)) as conn:
                    if conn.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                        raise ValueError("it is damaged")
                plain.unlink()
            except (KeyError, ValueError, EOFError, RuntimeError, OSError, zipfile.BadZipFile,
                    zlib.error, zstd.ZstdError, sqlite3.DatabaseError) as exc:
                raise RuntimeError(
                    f"The database part of this backup is missing or damaged ({type(exc).__name__}). "
                    "Nothing was imported."
                ) from exc
            yield BackupArchive(archive, database, sums)
