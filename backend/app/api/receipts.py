"""Receipts on transactions: list, add, read, open and delete."""
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from sqlalchemy.orm import Session

from app.core import receipt_store
from app.core.config import settings
from app.core.database import get_db
from app.models.receipt import Receipt
from app.models.transaction import Transaction
from app.schemas.receipt import ReceiptResponse, ReceiptSuggestion
from app.services import receipt_suggestion, receipts
from app.services.receipt_reader import ReadingOffError

router = APIRouter(tags=["Receipts"])

_CHUNK = 1024 * 1024


def _refused(status_code: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status_code, detail={"code": code, "message": message})


def _transaction(db: Session, transaction_id: str) -> Transaction:
    txn = receipts.transaction_for(db, transaction_id)
    if txn is None:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return txn


def _receipt(db: Session, receipt_id: str) -> Receipt:
    receipt = receipts.get_receipt(db, receipt_id)
    if receipt is None:
        raise HTTPException(status_code=404, detail="Receipt not found")
    return receipt


def _read(file: UploadFile) -> bytes:
    """The upload, read in bounded pieces and refused once it passes the limit."""
    limit = settings.MAX_UPLOAD_SIZE_BYTES
    chunks: list[bytes] = []
    total = 0
    try:
        while chunk := file.file.read(min(_CHUNK, limit + 1 - total)):
            chunks.append(chunk)
            total += len(chunk)
            if total > limit:
                raise _refused(
                    413, "receipt_too_large", f"This file is over the {settings.MAX_UPLOAD_MB} MB limit."
                )
    finally:
        file.file.close()
    return b"".join(chunks)


@router.get("/transactions/{transaction_id}/receipts", response_model=list[ReceiptResponse])
def list_receipts(transaction_id: str, db: Session = Depends(get_db)):
    return receipts.list_for(db, _transaction(db, transaction_id).id)


@router.get("/transactions/{transaction_id}/receipt-suggestion", response_model=ReceiptSuggestion | None)
def suggest_category(transaction_id: str, db: Session = Depends(get_db)):
    """A category the transaction's receipts point to, or null. Changes nothing."""
    return receipt_suggestion.suggest(db, _transaction(db, transaction_id))


@router.post(
    "/transactions/{transaction_id}/receipts",
    response_model=ReceiptResponse,
    status_code=status.HTTP_201_CREATED,
)
def add_receipt(
    transaction_id: str,
    response: Response,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    txn = _transaction(db, transaction_id)
    receipts.refuse_if_closed(db, txn)
    data = _read(file)
    if not data:
        raise _refused(422, "receipt_empty", "This file is empty.")
    content_type = receipts.detect_type(data)
    if content_type is None:
        raise _refused(415, "receipt_type", "Add a JPEG, PNG or WebP image, or a PDF.")
    try:
        receipt, created = receipts.add_receipt(
            db, txn, data, content_type, receipts.clean_filename(file.filename, content_type)
        )
    except receipts.TooManyReceiptsError:
        raise _refused(
            409,
            "too_many_receipts",
            f"A transaction can have at most {receipts.MAX_PER_TRANSACTION} receipts.",
        ) from None
    if not created:
        response.status_code = status.HTTP_200_OK
    return receipt


@router.post("/receipts/{receipt_id}/read", response_model=ReceiptResponse)
def read_receipt(receipt_id: str, db: Session = Depends(get_db)):
    """Make a saved receipt searchable. A file that can't be read answers 200
    with ``read_status`` "failed"; asking again tries again."""
    try:
        receipt = receipts.read_receipt(db, _receipt(db, receipt_id))
    except ReadingOffError:
        raise _refused(409, "reading_off", "Reading photos isn't turned on for this copy of Folio.") from None
    if receipt is None:
        raise HTTPException(status_code=404, detail="Receipt not found")
    return receipt


@router.get("/receipts/{receipt_id}/file")
def get_receipt_file(receipt_id: str, db: Session = Depends(get_db)):
    receipt = _receipt(db, receipt_id)
    data = receipt_store.get(receipt.storage_key)
    disposition = "attachment" if receipt.content_type == "application/pdf" else "inline"
    # A plain ASCII name for old clients, the real one encoded as RFC 5987.
    plain = "".join(c if " " <= c <= "~" and c not in '"\\' else "_" for c in receipt.filename)
    return Response(
        content=data,
        media_type=receipt.content_type,
        headers={
            "Content-Disposition": (
                f"{disposition}; filename=\"{plain}\"; filename*=UTF-8''{quote(receipt.filename, safe='')}"
            ),
            "X-Content-Type-Options": "nosniff",
            # The file came from someone's device: nothing in it may run or load.
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cache-Control": "private, no-store",
        },
    )


@router.delete("/receipts/{receipt_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_receipt(receipt_id: str, db: Session = Depends(get_db)):
    receipts.remove_receipt(db, _receipt(db, receipt_id))
    return None
