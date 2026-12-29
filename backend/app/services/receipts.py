"""Photos and PDFs kept with transactions.

A file is stored before its row, and removed after its row: a failure can leave
a stray file, never a row that points at nothing. Log ids only, never names.
"""
from __future__ import annotations

import hashlib
import logging
import unicodedata
import uuid
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from app.core import clock, receipt_store
from app.core.household import current_household_id
from app.core.period_lock import PeriodClosedError, locked_before
from app.core.visibility import unrestricted
from app.models.receipt import Receipt
from app.models.transaction import Transaction
from app.services.receipt_fields import find_fields, fold, without_card_numbers
from app.services.receipt_reader import UnreadableError, read_text

logger = logging.getLogger("folio.receipts")

MAX_PER_TRANSACTION = 10
MAX_FILENAME = 255
_EXTENSIONS = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf"}


def detect_type(data: bytes) -> str | None:
    """The accepted type the bytes start as; the name and declared type are ignored."""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    return None


def clean_filename(name: str | None, content_type: str) -> str:
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    # Category C covers control characters and the invisible ones that reorder text.
    base = "".join(c for c in base if not unicodedata.category(c).startswith("C")).strip()
    if not base.strip("."):
        return f"receipt.{_EXTENSIONS[content_type]}"
    if len(base) > MAX_FILENAME:
        stem, dot, ext = base.rpartition(".")
        if dot and len(ext) <= 10:
            base = f"{stem[: MAX_FILENAME - len(ext) - 1]}.{ext}"
        else:
            base = base[:MAX_FILENAME]
    return base


def transaction_for(db: Session, transaction_id: str) -> Transaction | None:
    # Visibility-filtered: a hidden transaction is absent.
    return db.query(Transaction).filter(Transaction.id == transaction_id).first()


def refuse_if_closed(db: Session, txn: Transaction) -> None:
    boundary = locked_before(db)
    if boundary is not None and txn.transaction_date < boundary:
        raise PeriodClosedError(boundary.year - 1)


def list_for(db: Session, transaction_id: str) -> list[Receipt]:
    return list(
        db.scalars(
            select(Receipt)
            .where(Receipt.household_id == current_household_id(db), Receipt.transaction_id == transaction_id)
            .order_by(Receipt.created_at, Receipt.id)
        )
    )


def get_receipt(db: Session, receipt_id: str) -> Receipt | None:
    return db.scalars(
        select(Receipt).where(Receipt.household_id == current_household_id(db), Receipt.id == receipt_id)
    ).first()


class TooManyReceiptsError(Exception):
    pass


def add_receipt(
    db: Session, txn: Transaction, data: bytes, content_type: str, filename: str
) -> tuple[Receipt, bool]:
    """Keep ``data`` with the transaction: ``(receipt, created)``."""
    existing = list_for(db, txn.id)
    digest = hashlib.sha256(data).hexdigest()
    for receipt in existing:
        if receipt.sha256 == digest:
            return receipt, False
    if len(existing) >= MAX_PER_TRANSACTION:
        raise TooManyReceiptsError()

    household = current_household_id(db)
    receipt_id = str(uuid.uuid4())
    key = receipt_store.receipt_key(household, clock.today().year, receipt_id)
    receipt_store.put(key, data, content_type)
    try:
        receipt = Receipt(
            id=receipt_id,
            household_id=household,
            transaction_id=txn.id,
            storage_key=key,
            filename=filename,
            content_type=content_type,
            size_bytes=len(data),
            sha256=digest,
        )
        db.add(receipt)
        db.commit()
    except BaseException:
        db.rollback()
        receipt_store.discard([key])
        raise
    logger.info("Added receipt %s to transaction %s", receipt.id, receipt.transaction_id)
    return receipt, True


def read_receipt(db: Session, receipt: Receipt) -> Receipt | None:
    """Read the file and keep its text and figures. None if the receipt went
    meanwhile. Raises ReadingOffError, and PeriodClosedError in a closed year."""
    txn = transaction_for(db, receipt.transaction_id)
    if txn is None:
        return None
    refuse_if_closed(db, txn)
    if receipt.read_status == "read":
        return receipt
    receipt_id, key, content_type = receipt.id, receipt.storage_key, receipt.content_type
    near = txn.transaction_date.date()
    # Reading takes seconds: no database transaction stays open meanwhile.
    db.commit()
    try:
        text = without_card_numbers(read_text(receipt_store.get(key), content_type))
    except (UnreadableError, receipt_store.ReceiptStorageError):
        text = None

    current = get_receipt(db, receipt_id)
    if current is None:
        return None
    if text is None:
        current.read_status = "failed"
    else:
        found = find_fields(text, near=near, today=clock.today())
        current.read_status = "read"
        current.read_text = text
        current.read_search = fold(text)
        current.read_total_cents = found.total_cents
        current.read_date = found.date
        current.read_gst_cents = found.gst_cents
        current.read_hst_cents = found.hst_cents
        current.read_provincial_cents = found.provincial_cents
        current.read_provincial_kind = found.provincial_kind
        current.read_tax_cents = found.tax_cents
    try:
        db.commit()  # The closed-year lock runs on flush.
    except StaleDataError:
        db.rollback()
        return None
    logger.info("Receipt %s: %s", receipt_id, current.read_status)
    return current


def remove_receipt(db: Session, receipt: Receipt) -> None:
    receipt_id, key = receipt.id, receipt.storage_key
    db.delete(receipt)  # The closed-year lock runs on flush.
    db.commit()
    receipt_store.discard([key])
    logger.info("Removed receipt %s", receipt_id)


def storage_keys(db: Session, *where) -> Sequence[str]:
    """Keys of the matching receipts, whoever is signed in: for deleting them with their rows."""
    with unrestricted():
        return db.scalars(select(Receipt.storage_key).where(*where)).all()
