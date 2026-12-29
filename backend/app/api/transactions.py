from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, time

from fastapi import APIRouter, Depends, HTTPException, Query, status
from fastapi.responses import Response
from sqlalchemy import asc, desc, func, or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core import clock
from app.core.config import settings
from app.core.database import get_db
from app.core.household import current_household_id
from app.core.money import to_cents
from app.core.period_lock import open_period
from app.models.category import Category
from app.models.receipt import Receipt
from app.models.tag import TransactionTag
from app.models.transaction import Transaction, TransactionSplit, TransactionStatus
from app.schemas.transaction import (
    BatchCategorizeRequest,
    TransactionCreate,
    TransactionListResponse,
    TransactionResponse,
    TransactionUpdate,
    TransferLinkRequest,
)
from app.services import tags
from app.services.ledger import export
from app.services.ledger import transactions as ledger
from app.services.ledger.search import MAX_CENTS, like_pattern, parse_amount_search
from app.services.ledger.transactions import LedgerError
from app.services.receipt_fields import fold

router = APIRouter(prefix="/transactions", tags=["Transactions"])

# Selected transactions categorized per database transaction.
CATEGORIZE_BATCH = 500
# Rows one slice may change, under the database's limit of 3,000.
CATEGORIZE_ROWS = 2000
# Shorter searches would match nearly every receipt's text.
RECEIPT_SEARCH_MIN = 3

# Public sort keys -> columns. ``amount`` is a Python property over
# ``amount_cents``; ordering by the property raised instead of sorting.
_SORT_COLUMNS = {
    "transaction_date": Transaction.transaction_date,
    "amount": Transaction.amount_cents,
    # The payee as the ledger shows it, ignoring case.
    "normalized_payee": func.lower(
        func.coalesce(func.nullif(Transaction.normalized_payee, ""), Transaction.raw_payee)
    ),
    "raw_payee": Transaction.raw_payee,
}


@contextmanager
def _ledger_errors() -> Iterator[None]:
    try:
        yield
    except LedgerError as exc:
        detail = {"code": exc.code, "message": exc.message} if exc.code else exc.message
        raise HTTPException(status_code=exc.status_code, detail=detail) from exc


def _labelled(db: Session, txn: Transaction) -> Transaction:
    tags.attach_labels(db, [txn])
    return txn


def ledger_filters(
    account_id: str | None = None,
    category_id: str | None = None,
    assigned_member_id: str | None = None,
    start_date: datetime | None = None,
    end_date: datetime | None = None,
    status: TransactionStatus | None = None,
    search: str | None = None,
    is_uncategorized: bool | None = None,
    min_amount: float | None = None,
    max_amount: float | None = None,
    min_size: float | None = Query(None, ge=0, allow_inf_nan=False),
    max_size: float | None = Query(None, ge=0, allow_inf_nan=False),
    tag_id: str | None = None,
) -> dict:
    """The ledger's filters, shared by the list and the export."""
    return locals()


def ledger_order(
    sort_by: str = Query("transaction_date", pattern="^(transaction_date|amount|normalized_payee|raw_payee)$"),
    sort_order: str = Query("desc", pattern="^(asc|desc)$"),
) -> dict:
    return locals()


@router.get("", response_model=TransactionListResponse)
def list_transactions(
    filters: dict = Depends(ledger_filters),
    order: dict = Depends(ledger_order),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    db: Session = Depends(get_db),
):
    items, total_count = query_transactions(
        db, **filters, **order, offset=(page - 1) * page_size, limit=page_size
    )
    tags.attach_labels(db, items)

    return TransactionListResponse(
        items=items,
        total=total_count,
        page=page,
        page_size=page_size,
    )


def _too_large() -> HTTPException:
    return HTTPException(
        status_code=413,
        detail={
            "code": "export_too_large",
            "message": "That is too much to export at once. Choose a shorter date range and try again.",
        },
    )


# Declared before the /{transaction_id} routes so "export" is never read as an id.
@router.get("/export")
def export_transactions(
    filters: dict = Depends(ledger_filters),
    order: dict = Depends(ledger_order),
    db: Session = Depends(get_db),
):
    """Every transaction the filters match, as CSV with one row per split.

    A category filter chooses transactions, as in the list: a split one is
    exported with all its parts, including those in other categories.
    """
    query = _ordered(_filtered(db, **filters), **order).enable_eagerloads(False).with_entities(Transaction.id)
    ids = [row.id for row in query.limit(settings.EXPORT_MAX_ROWS + 1)]
    if len(ids) > settings.EXPORT_MAX_ROWS:
        raise _too_large()
    try:
        data = export.csv_file(db, ids, settings.MAX_DOWNLOAD_BYTES)
    except export.ExportTooLargeError:
        raise _too_large() from None
    return Response(
        content=data,
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="folio-transactions-{clock.today().isoformat()}.csv"',
            "Cache-Control": "no-store",
        },
    )


def search_condition(db: Session, search: str):
    """Payee, notes or a receipt containing the text, or, for an amount, that size in either direction."""
    pattern = like_pattern(search)
    matches = [
        column.ilike(pattern, escape="\\")
        for column in (Transaction.raw_payee, Transaction.normalized_payee, Transaction.notes)
    ]
    folded = fold(search)
    if len(folded.strip()) >= RECEIPT_SEARCH_MIN:
        # EXISTS for the same reason as the category filter below.
        matches.append(
            select(Receipt.id)
            .where(
                Receipt.household_id == current_household_id(db),
                Receipt.transaction_id == Transaction.id,
                Receipt.read_search.like(like_pattern(folded), escape="\\"),
            )
            .exists()
        )
    cents = parse_amount_search(search)
    if cents is not None:
        either = [cents, -cents]
        matches.append(Transaction.amount_cents.in_(either))
        # EXISTS for the same reason as the category filter below.
        matches.append(
            select(TransactionSplit.id)
            .where(TransactionSplit.transaction_id == Transaction.id, TransactionSplit.amount_cents.in_(either))
            .exists()
        )
    return or_(*matches)


def tag_condition(db: Session, tag_id: str):
    """Carries the tag."""
    return (
        select(TransactionTag.id)
        .where(
            TransactionTag.household_id == current_household_id(db),
            TransactionTag.transaction_id == Transaction.id,
            TransactionTag.tag_id == tag_id,
        )
        .exists()
    )


def query_transactions(
    db: Session, *, sort_by: str, sort_order: str, offset: int, limit: int, **filters
) -> tuple[list[Transaction], int]:
    """One slice of the filtered, sorted ledger and the total number of matches."""
    query = _filtered(db, **filters)
    total_count = (
        query.enable_eagerloads(False).with_entities(func.count(Transaction.id)).order_by(None).scalar() or 0
    )
    return _ordered(query, sort_by, sort_order).offset(offset).limit(limit).all(), total_count


def _ordered(query, sort_by: str, sort_order: str):
    order_col = _SORT_COLUMNS[sort_by]
    # id breaks ties so consecutive slices neither repeat nor skip rows.
    direction = desc if sort_order == "desc" else asc
    return query.order_by(
        direction(order_col), direction(Transaction.created_at), direction(Transaction.id)
    )


def _filtered(
    db: Session,
    *,
    account_id: str | None,
    category_id: str | None,
    assigned_member_id: str | None,
    start_date: datetime | None,
    end_date: datetime | None,
    status: TransactionStatus | None,
    search: str | None,
    is_uncategorized: bool | None,
    min_amount: float | None,
    max_amount: float | None,
    min_size: float | None = None,
    max_size: float | None = None,
    tag_id: str | None = None,
):
    """The visible transactions matching the ledger's filters."""
    query = (
        db.query(Transaction)
        .options(joinedload(Transaction.splits).joinedload(TransactionSplit.category))
    )

    if account_id:
        query = query.filter(Transaction.account_id == account_id)
    if assigned_member_id:
        if assigned_member_id == "unassigned":
            query = query.filter(Transaction.is_unassigned())
        else:
            query = query.filter(Transaction.assigned_member_id == assigned_member_id)
    if status:
        query = query.filter(Transaction.status == status)
    if start_date:
        query = query.filter(Transaction.transaction_date >= start_date)
    if end_date:
        # A bare date arrives as midnight and means the whole of that day.
        if end_date.time() == time.min:
            end_date = datetime.combine(end_date.date(), time.max, end_date.tzinfo)
        query = query.filter(Transaction.transaction_date <= end_date)

    if category_id:
        # EXISTS, not a join: a join repeats a transaction with several splits in
        # the category, which would shift offsets and shorten pages.
        query = query.filter(
            select(TransactionSplit.id)
            .where(
                TransactionSplit.transaction_id == Transaction.id,
                TransactionSplit.category_id == category_id,
            )
            .exists()
        )

    if is_uncategorized is not None:
        # A transaction counts as categorized when at least one of its splits
        # carries a category. The frontend has always sent this filter; it was
        # silently ignored, so "uncategorized only" returned everything.
        has_category = (
            select(TransactionSplit.id)
            .where(
                TransactionSplit.transaction_id == Transaction.id,
                TransactionSplit.category_id.isnot(None),
            )
            .exists()
        )
        query = query.filter(~has_category if is_uncategorized else has_category)

    if min_amount is not None:
        query = query.filter(Transaction.amount_cents >= to_cents(min_amount))
    if max_amount is not None:
        query = query.filter(Transaction.amount_cents <= to_cents(max_amount))

    # Sizes ignore the sign; capped so a huge number can't overflow the column.
    if min_size is not None:
        low = to_cents(min(min_size, MAX_CENTS / 100))
        query = query.filter(or_(Transaction.amount_cents >= low, Transaction.amount_cents <= -low))
    if max_size is not None:
        high = to_cents(min(max_size, MAX_CENTS / 100))
        query = query.filter(Transaction.amount_cents.between(-high, high))

    if tag_id:
        query = query.filter(tag_condition(db, tag_id))

    if search:
        query = query.filter(search_condition(db, search))

    return query


@router.post("", response_model=TransactionResponse, status_code=status.HTTP_201_CREATED)
def create_transaction(txn_in: TransactionCreate, db: Session = Depends(get_db)):
    with _ledger_errors():
        return _labelled(db, ledger.create_transaction(db, txn_in))


@router.get("/{transaction_id}", response_model=TransactionResponse)
def get_transaction(transaction_id: str, db: Session = Depends(get_db)):
    txn = (
        db.query(Transaction)
        .options(joinedload(Transaction.splits).joinedload(TransactionSplit.category))
        .filter(Transaction.id == transaction_id)
        .first()
    )
    if not txn:
        raise HTTPException(status_code=404, detail="Transaction not found")
    return _labelled(db, txn)


@router.get("/{transaction_id}/transfer-candidates", response_model=list[TransactionResponse])
def list_transfer_candidates(transaction_id: str, db: Session = Depends(get_db)):
    """Transactions that could be the other side of this one, closest date first."""
    with _ledger_errors():
        found = ledger.transfer_candidates(db, transaction_id)
    tags.attach_labels(db, found)
    return found


@router.put("/{transaction_id}", response_model=TransactionResponse)
def update_transaction(
    transaction_id: str,
    txn_in: TransactionUpdate,
    db: Session = Depends(get_db),
):
    with _ledger_errors():
        return _labelled(db, ledger.update_transaction(db, transaction_id, txn_in))


@router.delete("/{transaction_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_transaction(transaction_id: str, db: Session = Depends(get_db)):
    with _ledger_errors():
        ledger.delete_transaction(db, transaction_id)
    return None


@router.post("/batch-categorize", status_code=status.HTTP_200_OK)
def batch_categorize(req: BatchCategorizeRequest, db: Session = Depends(get_db)):
    """
    Applies a category, payee override and tags to multiple transactions in one batch.
    Optionally creates a new categorization rule for future imports.
    """
    from app.services.categorization.rule_learning import auto_learn_rules_bulk

    if req.category_id is None and not (req.add_tag_ids or req.remove_tag_ids):
        raise HTTPException(status_code=422, detail="Choose a category or tags to change.")
    if req.category_id is not None:
        category = db.query(Category).filter(Category.id == req.category_id).first()
        if not category:
            raise HTTPException(status_code=404, detail="Category not found")
    add = tags.require_tags(db, req.add_tag_ids)
    remove = tags.require_tags(db, req.remove_tag_ids)
    if set(add) & set(remove):
        raise HTTPException(status_code=422, detail="A tag can't be added and removed at once.")

    # One transaction per slice: a slice changes a row, its split and at most one
    # learned rule, which stays under the database's limit on changed rows.
    # Running it again after a failure part-way finishes the job.
    ids = list(dict.fromkeys(req.transaction_ids))
    tags.refuse_over_limit(db, ids, add, remove)
    # Each tag is one more row per transaction.
    size = min(CATEGORIZE_BATCH, CATEGORIZE_ROWS // (3 + len(add) + len(remove)))
    updated = 0
    for start in range(0, len(ids), size):
        updated += _categorize(db, req, ids[start : start + size], auto_learn_rules_bulk)
    return {"updated_count": updated}


def _categorize(db: Session, req: BatchCategorizeRequest, ids: list[str], learn) -> int:
    """Categorize one slice of the selection and commit it."""
    # Splits are loaded with the transactions (one extra query in total) rather
    # than lazily per row, and rule learning is applied once for the slice.
    transactions = (
        db.query(Transaction)
        .options(selectinload(Transaction.splits))
        # Selected rows in a closed year are left as they were (see updated_count).
        .filter(Transaction.id.in_(ids), open_period(db))
        .all()
    )

    learned: dict = {}
    for txn in transactions:
        if req.normalized_payee:
            txn.normalized_payee = req.normalized_payee

        # Update or create primary split
        if req.category_id is None:
            continue
        if txn.splits:
            txn.splits[0].category_id = req.category_id
        else:
            txn.splits.append(TransactionSplit(category_id=req.category_id, amount=txn.amount))

        if not req.create_rule:
            continue

        # Auto-learn rule for each merchant
        note_key = (txn.notes or "").strip() or None
        learned[(txn.raw_payee, note_key)] = (
            req.category_id,
            req.normalized_payee or txn.normalized_payee,
            txn.notes,
            txn.account_id,
        )

    if req.add_tag_ids or req.remove_tag_ids:
        tags.change_tags(
            db,
            [txn.id for txn in transactions],
            add=list(dict.fromkeys(req.add_tag_ids)),
            remove=list(dict.fromkeys(req.remove_tag_ids)),
        )
    learn(db, learned)
    db.commit()
    return len(transactions)


@router.post("/link-transfer", response_model=TransactionResponse)
def link_transfer_pair(req: TransferLinkRequest, db: Session = Depends(get_db)):
    """Links two offsetting transactions in different accounts as a transfer pair.

    Any earlier pairing of either transaction is undone first.
    """
    with _ledger_errors():
        return _labelled(db, ledger.link_transfer(db, req.source_transaction_id, req.target_transaction_id))


@router.delete("/{transaction_id}/transfer-link", response_model=TransactionResponse)
def unlink_transfer_pair(transaction_id: str, db: Session = Depends(get_db)):
    """Undoes a transfer pairing on both sides."""
    with _ledger_errors():
        return _labelled(db, ledger.unlink_transfer(db, transaction_id))
