"""Bound how much a PDF may expand while it is read.

pdfminer inflates each compressed stream in one call, so a small upload can
take all the memory there is. Inside ``limited_decompression`` its decoders
share one allowance for the whole document.
"""
from __future__ import annotations

import zlib
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar

from pdfminer import pdftypes

from app.services.ingestion.preview_common import StatementFormatError

# Statement pages, fonts and object tables together: a few megabytes, even for
# a long statement. Text takes many times its size again once laid out.
MAX_DECODED_BYTES = 32 * 1024 * 1024

TOO_LARGE_MESSAGE = (
    "This PDF expands to more data than a statement holds, so it wasn't read. "
    "Export it from your bank again, or use its CSV or OFX download."
)


class PdfTooLargeError(StatementFormatError):
    def __init__(self) -> None:
        super().__init__(TOO_LARGE_MESSAGE)


class _Allowance:
    def __init__(self, limit: int):
        self.left = limit
        self.exceeded = False

    def take(self, size: int) -> None:
        self.left -= size
        if self.left < 0:
            self.exceeded = True
            raise PdfTooLargeError()


_current: ContextVar[_Allowance | None] = ContextVar("folio_pdf_allowance", default=None)


class _BoundedInflater:
    """``zlib.decompressobj`` that never produces more than is left."""

    def __init__(self) -> None:
        self._inner = zlib.decompressobj()

    @property
    def eof(self) -> bool:
        return self._inner.eof

    def decompress(self, data: bytes) -> bytes:
        allowance = _current.get()
        if allowance is None:
            return self._inner.decompress(data)
        out = self._inner.decompress(data, max(allowance.left, 0) + 1)
        allowance.take(len(out))
        return out


class _BoundedZlib:
    """What ``pdfminer.pdftypes`` uses of ``zlib``."""

    error = zlib.error
    decompressobj = _BoundedInflater

    @staticmethod
    def decompress(data: bytes) -> bytes:
        inflater = _BoundedInflater()
        out = inflater.decompress(data)
        if not inflater.eof:
            # As zlib.decompress does, so pdfminer salvages what it can.
            raise zlib.error("incomplete or truncated stream")
        return out


def _counted(decode):
    """The other expanding decoders. Their input is already bounded, and so is
    how far each can grow it, so counting the result is enough."""

    def wrapper(data: bytes) -> bytes:
        out = decode(data)
        allowance = _current.get()
        if allowance is not None:
            allowance.take(len(out))
        return out

    return wrapper


pdftypes.zlib = _BoundedZlib
pdftypes.rldecode = _counted(pdftypes.rldecode)
pdftypes.lzwdecode = _counted(pdftypes.lzwdecode)
pdftypes.ascii85decode = _counted(pdftypes.ascii85decode)


@contextmanager
def limited_decompression(limit: int = MAX_DECODED_BYTES) -> Iterator[None]:
    """Raise ``PdfTooLargeError`` if the PDF read inside expands past ``limit``."""
    allowance = _Allowance(limit)
    token = _current.set(allowance)
    try:
        yield
    except Exception as exc:
        if allowance.exceeded:
            raise PdfTooLargeError() from exc
        raise
    finally:
        _current.reset(token)
    # pdfminer swallows some decoding errors and carries on with less.
    if allowance.exceeded:
        raise PdfTooLargeError()
