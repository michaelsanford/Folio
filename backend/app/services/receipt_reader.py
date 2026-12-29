"""The text of a receipt file.

A PDF that holds text is read here. Photos and scanned PDFs go to Textract's
plain text reader in the stack's own region, when that is turned on. Nothing
read is ever logged.
"""
from __future__ import annotations

import io
import logging
import random
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from botocore.config import Config

from app.core.config import settings

logger = logging.getLogger("folio.receipts")

MAX_PAGES = 3
MAX_TEXT = 20_000
# Fewer characters than this is a scan with a stray label, not a receipt.
_ENOUGH_TEXT = 40
# The reader takes 10 MB; larger pictures are scaled down first.
_MAX_IMAGE_BYTES = 5 * 1024 * 1024
_LONGEST_SIDE = 2400
_MAX_PIXELS = 60_000_000

# Inside one request, which has 30 s in all: a single attempt, pages side by side.
_CLIENT_CONFIG = Config(connect_timeout=3, read_timeout=18, retries={"max_attempts": 1, "mode": "standard"})

_BUSY = frozenset({"ProvisionedThroughputExceededException", "ThrottlingException", "LimitExceededException"})
_BUSY_SECONDS = 9.0

_client_lock = threading.Lock()
_client: Any = None
# PDFium isn't thread-safe.
_pdfium_lock = threading.Lock()


class ReadingOffError(Exception):
    """This file needs the photo reader, and it isn't turned on."""


class UnreadableError(Exception):
    """The file couldn't be read, or has no text."""


def _textract() -> Any:
    global _client
    if _client is None:
        with _client_lock:
            if _client is None:
                import boto3  # lazy: keeps cold start fast

                _client = boto3.client(
                    "textract", region_name=settings.FOLIO_RECEIPT_READING_REGION, config=_CLIENT_CONFIG
                )
    return _client


def _pdf_text(data: bytes) -> str:
    import pdfplumber  # heavy, as in the statement parser

    from app.services.ingestion.pdf_limits import limited_decompression

    with limited_decompression(), pdfplumber.open(io.BytesIO(data)) as pdf:
        return "\n".join(page.extract_text() or "" for page in pdf.pages[:MAX_PAGES]).strip()


def _jpeg(image: Any) -> bytes:
    image.thumbnail((_LONGEST_SIDE, _LONGEST_SIDE))
    out = io.BytesIO()
    image.convert("RGB").save(out, "JPEG", quality=85)
    return out.getvalue()


def _pdf_pictures(data: bytes) -> list[bytes]:
    import pypdfium2

    with _pdfium_lock:
        pdf = pypdfium2.PdfDocument(data)
        try:
            pictures = []
            for index in range(min(len(pdf), MAX_PAGES)):
                page = pdf[index]
                # Sized by the result, so a poster-sized page can't exhaust memory.
                scale = min(200 / 72, _LONGEST_SIDE / max(*page.get_size(), 1))
                pictures.append(_jpeg(page.render(scale=scale).to_pil()))
                page.close()
            return pictures
        finally:
            pdf.close()


def _picture(data: bytes, content_type: str) -> bytes:
    if content_type in ("image/jpeg", "image/png") and len(data) <= _MAX_IMAGE_BYTES:
        return data
    from PIL import Image, ImageOps

    with Image.open(io.BytesIO(data)) as image:
        if image.width * image.height > _MAX_PIXELS:
            raise UnreadableError("The picture is too large")
        return _jpeg(ImageOps.exif_transpose(image))


def _detect(picture: bytes) -> dict:
    """Some regions allow one call a second, so several receipts added together
    are turned away at once: wait a little and ask again."""
    give_up = time.monotonic() + _BUSY_SECONDS
    while True:
        try:
            return _textract().detect_document_text(Document={"Bytes": picture})
        except Exception as exc:
            wait = random.uniform(0.5, 1.5)  # noqa: S311 - spreads callers out, not a secret
            if _error_code(exc) not in _BUSY or time.monotonic() + wait > give_up:
                raise
            time.sleep(wait)


def _error_code(exc: Exception) -> str:
    return getattr(exc, "response", {}).get("Error", {}).get("Code", "")


def _picture_text(picture: bytes) -> str:
    answer = _detect(picture)
    return "\n".join(b.get("Text", "") for b in answer.get("Blocks", []) if b.get("BlockType") == "LINE")


def read_text(data: bytes, content_type: str) -> str:
    """The file's text, line by line. Raises ReadingOffError or UnreadableError."""
    try:
        if content_type == "application/pdf":
            text = _pdf_text(data)
            if len(text) >= _ENOUGH_TEXT:
                return text[:MAX_TEXT]
        if not settings.FOLIO_RECEIPT_READING:
            raise ReadingOffError()
        if content_type == "application/pdf":
            pictures = _pdf_pictures(data)
        else:
            pictures = [_picture(data, content_type)]
        with ThreadPoolExecutor(max_workers=MAX_PAGES) as pool:
            text = "\n".join(pool.map(_picture_text, pictures)).strip()
    except (ReadingOffError, UnreadableError):
        raise
    except Exception as exc:
        # Every library here has its own errors for a damaged file or a refusal.
        logger.warning("A receipt couldn't be read (%s %s)", type(exc).__name__, _error_code(exc))
        raise UnreadableError("The file couldn't be read") from exc
    if not text:
        raise UnreadableError("There is no text")
    return text[:MAX_TEXT]
