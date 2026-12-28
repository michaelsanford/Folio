"""Where receipt files are kept.

Keys are ``receipts/<household_id>/<yyyy>/<receipt_id>``, so nothing a person
typed is ever part of a path. On Lambda they are objects in the stack's bucket,
in the standard storage class (opened on demand); Docker and local installs keep
them under ``DATA_DIR/receipts``.
"""
from __future__ import annotations

import logging
import os
import re
import tempfile
from collections.abc import Iterable
from pathlib import Path

from app.core.archive_store import get_s3_client, safe_path
from app.core.config import settings

logger = logging.getLogger("folio.receipts")

RECEIPT_PREFIX = "receipts/"
_KEY_RE = re.compile(r"receipts/[A-Za-z0-9-]{1,64}/[0-9]{4}/[A-Za-z0-9-]{1,64}")
# The most one bulk delete request takes.
_DELETE_BATCH = 1000


class ReceiptStorageError(Exception):
    """The store refused, or could not be reached."""


class ReceiptFileMissingError(ReceiptStorageError):
    """There is no file under the key, or it may not be read: the storage role
    can't list, so the bucket answers "access denied" for both."""


def check_key(key: str) -> str:
    if not isinstance(key, str) or not _KEY_RE.fullmatch(key):
        raise ValueError("Not a receipt key")
    return key


def receipt_key(household_id: str, year: int, receipt_id: str) -> str:
    return check_key(f"{RECEIPT_PREFIX}{household_id}/{year:04d}/{receipt_id}")


def bucket_name() -> str:
    """The bucket to use, or "" for the local folder.

    As for archives, only Lambda uses it, plus the command line pointed at the
    serverless database (teardown export, import into a new stack).
    """
    if settings.archives_in_s3 or settings.is_dsql:
        return settings.S3_BUCKET_NAME
    return ""


def _local_path(key: str) -> Path:
    base = settings.DATA_DIR / "receipts"
    return safe_path(base / check_key(key).removeprefix(RECEIPT_PREFIX), base)


def _client():
    return get_s3_client(settings.AWS_REGION)


def put(key: str, data: bytes, content_type: str) -> None:
    check_key(key)
    try:
        bucket = bucket_name()
        if bucket:
            _client().put_object(Bucket=bucket, Key=key, Body=data, ContentType=content_type)
            return
        target = _local_path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        handle, temp = tempfile.mkstemp(dir=target.parent, suffix=".part")
        try:
            with os.fdopen(handle, "wb") as out:
                out.write(data)
            os.replace(temp, target)
        finally:
            Path(temp).unlink(missing_ok=True)
    except Exception as exc:
        raise ReceiptStorageError("The file couldn't be saved") from exc


def get(key: str) -> bytes:
    check_key(key)
    try:
        bucket = bucket_name()
        if bucket:
            body = _client().get_object(Bucket=bucket, Key=key)["Body"]
            return body.read() if hasattr(body, "read") else body
        return _local_path(key).read_bytes()
    except FileNotFoundError as exc:
        raise ReceiptFileMissingError("The file is missing") from exc
    except Exception as exc:
        code = getattr(exc, "response", {}).get("Error", {}).get("Code")
        if code in ("NoSuchKey", "404", "AccessDenied", "403"):
            raise ReceiptFileMissingError("The file is missing") from exc
        raise ReceiptStorageError("The file couldn't be read") from exc


def delete(key: str) -> None:
    check_key(key)
    try:
        bucket = bucket_name()
        if bucket:
            _client().delete_object(Bucket=bucket, Key=key)
        else:
            _local_path(key).unlink(missing_ok=True)
    except Exception as exc:
        raise ReceiptStorageError("The file couldn't be removed") from exc


def discard(keys: Iterable[str]) -> None:
    """Delete files whose rows are already gone. Never raises: a file left
    behind is only untidy, and the change it belongs to has happened."""
    keys = list(keys)
    failed = 0
    bucket = bucket_name()
    if bucket and len(keys) > 1:
        valid = [k for k in keys if _KEY_RE.fullmatch(k)]
        failed += len(keys) - len(valid)
        for start in range(0, len(valid), _DELETE_BATCH):
            chunk = valid[start : start + _DELETE_BATCH]
            try:
                result = _client().delete_objects(
                    Bucket=bucket, Delete={"Objects": [{"Key": k} for k in chunk], "Quiet": True}
                )
                failed += len((result or {}).get("Errors", []))
            except Exception:
                logger.warning("Removing receipt files failed", exc_info=True)
                failed += len(chunk)
    else:
        for key in keys:
            try:
                delete(key)
            except (ReceiptStorageError, ValueError):
                failed += 1
    if failed:
        logger.warning("%d receipt file(s) could not be removed", failed)
