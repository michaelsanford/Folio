"""Receipt files beside a database export, for backups and moving a household.

The folder holds ``<household>/<year>/<id>``, the keys without their
``receipts/`` prefix, which is also what downloading that prefix gives.
Import accepts a folder with the prefix too. One bad file never stops the rest.
"""
from __future__ import annotations

import hashlib
import logging
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core import receipt_store
from app.core.archive_store import safe_path
from app.models.receipt import Receipt

logger = logging.getLogger("folio.receipts")


def _rows(db: Session):
    return db.execute(
        select(Receipt.id, Receipt.storage_key, Receipt.sha256, Receipt.content_type, Receipt.size_bytes).order_by(
            Receipt.id
        )
    ).all()


def _inside(folder: Path, key: str) -> Path:
    name = receipt_store.check_key(key).removeprefix(receipt_store.RECEIPT_PREFIX)
    return safe_path(folder / name, folder)


def _report(verb: str, done: int, problems: list[tuple[str, str]]) -> dict[str, int]:
    for receipt_id, problem in problems:
        logger.warning("Receipt %s: %s", receipt_id, problem)
    logger.info("%s %d receipt file(s); %d not %s", verb, done, len(problems), verb.lower())
    return {"copied": done, "failed": len(problems)}


def copy_out(db: Session, folder: Path) -> dict[str, int]:
    """Write every receipt's file into ``folder``."""
    folder.mkdir(parents=True, exist_ok=True)
    done, problems = 0, []
    for receipt_id, key, sha256, _, _ in _rows(db):
        try:
            data = receipt_store.get(key)
            target = _inside(folder, key)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        except receipt_store.ReceiptFileMissingError:
            problems.append((receipt_id, "the file couldn't be found or read"))
        except (receipt_store.ReceiptStorageError, ValueError, OSError) as exc:
            problems.append((receipt_id, f"not copied ({type(exc).__name__})"))
        else:
            done += 1
            if hashlib.sha256(data).hexdigest() != sha256:
                logger.warning("Receipt %s: the stored file doesn't match its checksum", receipt_id)
    return _report("Copied", done, problems)


def put_back(db: Session, folder: Path) -> dict[str, int]:
    """Store the files in ``folder`` under the keys the imported rows name."""
    done, problems = 0, []
    for receipt_id, key, sha256, content_type, _ in _rows(db):
        try:
            source = _inside(folder, key)
            if not source.is_file():
                source = safe_path(folder / key, folder)
            if not source.is_file():
                problems.append((receipt_id, "not in the folder"))
                continue
            data = source.read_bytes()
            if hashlib.sha256(data).hexdigest() != sha256:
                problems.append((receipt_id, "the file doesn't match its checksum"))
                continue
            receipt_store.put(key, data, content_type)
        except (receipt_store.ReceiptStorageError, ValueError, OSError) as exc:
            problems.append((receipt_id, f"not copied ({type(exc).__name__})"))
        else:
            done += 1
    return _report("Restored", done, problems)
