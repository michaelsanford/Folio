from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import asc, desc, func, or_, select
from sqlalchemy.orm import Session, joinedload, selectinload

from app.core.database import get_db
from app.core.money import to_cents
from app.core.period_lock import open_period
from app.models.category import Category
from app.models.transaction import Transaction, TransactionSplit, TransactionStatus
from app.schemas.transaction import (
    BatchCategorizeRequest,
    TransactionCreate,
    TransactionListResponse,
    TransactionResponse,
    TransactionUpdate,
    TransferLinkRequest,
)
from app.services.ledger import transactions as ledger
from app.services.ledger.transactions import LedgerError

router = APIRouter(prefix="/transactions", tags=["Transactions"])

# Selected transactions categorized per database transaction.
CATEGORIZE_BATCH = 500

# Public sort keys -> columns. ``amount`` is a Python property over
# ``amount_cents``; ordering by the property raised instead of sorting.
_SORT_COLUMNS = {
    "transaction_date": Transaction.transaction_date,
    "amount": Transaction.amount_cents,
    "normalized_payee": Transaction.normalized_payee,
    "raw_payee": Transaction.raw_payee,
}


@contextmanager
def _ledger_errors() -> Iterator[None]:
    try:
        yield
    except LedgerError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


@router.get("", response_model=TransactionListResponse)
def list_transactions(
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
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
    sort_by: str = Query("transaction_date", pattern="^(transaction_date|amount|normalized_payee|raw_payee)$"),
    sort_order: str = Query("desc", pattern="^(asc|desc)$"),
    db: Session = Depends(get_db),
):
    items, total_count = query_transactions(
        db,
        account_id=account_id,
        category_id=category_id,
        assigned_member_id=assigned_member_id,
        start_date=start_date,
        end_date=end_date,
        status=status,
        search=search,
        is_uncategorized=is_uncategorized,
        min_amount=min_amount,
        max_amount=max_amount,
        sort_by=sort_by,
        sort_order=sort_order,
        offset=(page - 1) * page_size,
        limit=page_size,
    )

    return TransactionListResponse(
        items=items,
        total=total_count,
        page=page,
        page_size=page_size,
    )


def query_transactions(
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
    sort_by: str,
    sort_order: str,
    offset: int,
    limit: int,
) -> tuple[list[Transaction], int]:
    """One slice of the filtered, sorted ledger and the total number of matches."""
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

    if search:
        search_filter = or_(
            Transaction.raw_payee.ilike(f"%{search}%"),
            Transaction.normalized_payee.ilike(f"%{search}%"),
            Transaction.notes.ilike(f"%{search}%"),
        )
        query = query.filter(search_filter)

    total_count = (
        query.enable_eagerloads(False).with_entities(func.count(Transaction.id)).order_by(None).scalar() or 0
    )

    # Dynamic sorting
    order_col = _SORT_COLUMNS[sort_by]
    # id breaks ties so consecutive slices neither repeat nor skip rows.
    direction = desc if sort_order == "desc" else asc
    query = query.order_by(direction(order_col), direction(Transaction.created_at), direction(Transaction.id))

    return query.offset(offset).limit(limit).all(), total_count


@router.post("", response_model=TransactionResponse, status_code=status.HTTP_201_CREATED)
def create_transaction(txn_in: TransactionCreate, db: Session = Depends(get_db)):
    with _ledger_errors():
        return ledger.create_transaction(db, txn_in)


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
    return txn


@router.put("/{transaction_id}", response_model=TransactionResponse)
def update_transaction(
    transaction_id: str,
    txn_in: TransactionUpdate,
    db: Session = Depends(get_db),
):
    with _ledger_errors():
        return ledger.update_transaction(db, transaction_id, txn_in)


@router.delete("/{transaction_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_transaction(transaction_id: str, db: Session = Depends(get_db)):
    with _ledger_errors():
        ledger.delete_transaction(db, transaction_id)
    return None


@router.post("/batch-categorize", status_code=status.HTTP_200_OK)
def batch_categorize(req: BatchCategorizeRequest, db: Session = Depends(get_db)):
    """
    Applies category and optional payee override to multiple transactions in one batch.
    Optionally creates a new categorization rule for future imports.
    """
    from app.services.categorization.rule_learning import auto_learn_rules_bulk

    category = db.query(Category).filter(Category.id == req.category_id).first()
    if not category:
        raise HTTPException(status_code=404, detail="Category not found")

    # One transaction per slice: a slice changes a row, its split and at most one
    # learned rule, which stays under the database's limit on changed rows.
    # Running it again after a failure part-way finishes the job.
    ids = list(dict.fromkeys(req.transaction_ids))
    updated = 0
    for start in range(0, len(ids), CATEGORIZE_BATCH):
        updated += _categorize(db, req, ids[start : start + CATEGORIZE_BATCH], auto_learn_rules_bulk)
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

    learn(db, learned)
    db.commit()
    return len(transactions)


@router.post("/link-transfer", response_model=TransactionResponse)
def link_transfer_pair(req: TransferLinkRequest, db: Session = Depends(get_db)):
    """Links two offsetting transactions in different accounts as a transfer pair.

    Any earlier pairing of either transaction is undone first.
    """
    with _ledger_errors():
        return ledger.link_transfer(db, req.source_transaction_id, req.target_transaction_id)


@router.delete("/{transaction_id}/transfer-link", response_model=TransactionResponse)
def unlink_transfer_pair(transaction_id: str, db: Session = Depends(get_db)):
    """Undoes a transfer pairing on both sides."""
    with _ledger_errors():
        return ledger.unlink_transfer(db, transaction_id)
