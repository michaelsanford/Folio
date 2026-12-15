from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session, joinedload, selectinload
from sqlalchemy import or_, desc, asc, func, select
from app.core.database import get_db
from app.core.money import to_cents
from app.core.period_lock import open_period
from app.models.transaction import Transaction, TransactionSplit, TransactionStatus
from app.models.account import Account
from app.models.category import Category
from app.schemas.transaction import (
    TransactionCreate,
    TransactionUpdate,
    TransactionResponse,
    TransactionListResponse,
    BatchCategorizeRequest,
    TransferLinkRequest,
)

router = APIRouter(prefix="/transactions", tags=["Transactions"])

# Public sort keys -> columns. ``amount`` is a Python property over
# ``amount_cents``; ordering by the property raised instead of sorting.
_SORT_COLUMNS = {
    "transaction_date": Transaction.transaction_date,
    "amount": Transaction.amount_cents,
    "normalized_payee": Transaction.normalized_payee,
    "raw_payee": Transaction.raw_payee,
}


def recalculate_account_balances(db: Session, account_ids: list[str]) -> dict[str, float]:
    """Recalculate several accounts' balances with one grouped SUM and one commit.

    Records today's snapshot for each. Returns ``{account_id: balance_dollars}``.
    """
    from app.core.money import from_cents
    from app.models.account import balance_from_ledger_cents
    from app.services.snapshots.balance_history import record_snapshot

    ids = list(dict.fromkeys(a for a in account_ids if a))
    if not ids:
        return {}

    accounts = db.query(Account).filter(Account.id.in_(ids)).all()
    if not accounts:
        return {}
    sums = dict(
        db.query(Transaction.account_id, func.sum(Transaction.amount_cents))
        .filter(Transaction.account_id.in_(ids))
        .group_by(Transaction.account_id)
        .all()
    )

    balances: dict[str, float] = {}
    for account in accounts:
        # Liabilities are stored as the positive amount owed.
        balance_cents = balance_from_ledger_cents(account.type, int(sums.get(account.id) or 0))
        account.current_balance_cents = balance_cents
        record_snapshot(db, account.id, balance_cents)
        balances[account.id] = float(from_cents(balance_cents))
    db.commit()
    return balances


def recalculate_account_balance(db: Session, account_id: str):
    """Recalculates an account's balance and records today's snapshot.

    Aggregates in SQL -- this previously loaded every transaction for the account
    into Python and summed in a loop, on every single create, update and delete.
    """
    recalculate_account_balances(db, [account_id])


def _require_visible_transfer(db: Session, transfer_id: str | None) -> None:
    """A transfer link may only point at a transaction the viewer can see."""
    if transfer_id and not db.query(Transaction.id).filter(Transaction.id == transfer_id).first():
        raise HTTPException(status_code=404, detail="Transaction not found")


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
    query = (
        db.query(Transaction)
        .options(joinedload(Transaction.splits).joinedload(TransactionSplit.category))
    )

    if account_id:
        query = query.filter(Transaction.account_id == account_id)
    if assigned_member_id:
        if assigned_member_id == "unassigned":
            query = query.filter(Transaction.assigned_member_id.is_(None))
        else:
            query = query.filter(Transaction.assigned_member_id == assigned_member_id)
    if status:
        query = query.filter(Transaction.status == status)
    if start_date:
        query = query.filter(Transaction.transaction_date >= start_date)
    if end_date:
        query = query.filter(Transaction.transaction_date <= end_date)

    if category_id:
        query = query.join(Transaction.splits).filter(TransactionSplit.category_id == category_id)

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

    total_count = query.distinct().count()

    # Dynamic sorting
    order_col = _SORT_COLUMNS[sort_by]
    if sort_order == "desc":
        query = query.order_by(desc(order_col), desc(Transaction.created_at))
    else:
        query = query.order_by(asc(order_col), asc(Transaction.created_at))

    items = query.offset((page - 1) * page_size).limit(page_size).all()

    return TransactionListResponse(
        items=items,
        total=total_count,
        page=page,
        page_size=page_size,
    )


@router.post("", response_model=TransactionResponse, status_code=status.HTTP_201_CREATED)
def create_transaction(txn_in: TransactionCreate, db: Session = Depends(get_db)):
    from app.api.rules import auto_learn_rule

    account = db.query(Account).filter(Account.id == txn_in.account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")

    _require_visible_transfer(db, txn_in.transfer_transaction_id)

    txn_data = txn_in.model_dump(exclude={"splits"})
    txn = Transaction(**txn_data)

    # If no splits provided, default single split with full amount
    splits_data = txn_in.splits or []
    if not splits_data:
        txn.splits.append(TransactionSplit(amount=txn.amount))
    else:
        for split_in in splits_data:
            txn.splits.append(TransactionSplit(**split_in.model_dump()))

    db.add(txn)
    db.commit()
    db.refresh(txn)

    # Adaptive learning: remember category assigned to payee
    if txn.splits and txn.splits[0].category_id:
        auto_learn_rule(
            db,
            raw_payee=txn.raw_payee,
            category_id=txn.splits[0].category_id,
            normalized_payee=txn.normalized_payee,
            notes=txn.notes,
            account_id=txn.account_id,
        )
        db.commit()

    # Recalculate account balance
    recalculate_account_balance(db, txn.account_id)

    return txn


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
    from app.api.rules import auto_learn_rule

    txn = db.query(Transaction).filter(Transaction.id == transaction_id).first()
    if not txn:
        raise HTTPException(status_code=404, detail="Transaction not found")

    update_data = txn_in.model_dump(exclude={"splits"}, exclude_unset=True)
    old_account_id = txn.account_id
    new_account_id = update_data.get("account_id")
    if new_account_id is not None and new_account_id != old_account_id:
        if not db.query(Account.id).filter(Account.id == new_account_id).first():
            raise HTTPException(status_code=404, detail="Account not found")
    _require_visible_transfer(db, update_data.get("transfer_transaction_id"))
    for field, val in update_data.items():
        setattr(txn, field, val)

    # If splits provided, replace them
    if txn_in.splits is not None:
        # Clear existing splits
        db.query(TransactionSplit).filter(TransactionSplit.transaction_id == txn.id).delete()
        for split_in in txn_in.splits:
            txn.splits.append(TransactionSplit(**split_in.model_dump()))

    db.commit()
    db.refresh(txn)

    # Adaptive learning
    if txn.splits and txn.splits[0].category_id:
        auto_learn_rule(
            db,
            raw_payee=txn.raw_payee,
            category_id=txn.splits[0].category_id,
            normalized_payee=txn.normalized_payee,
            notes=txn.notes,
            account_id=txn.account_id,
        )
        db.commit()

    recalculate_account_balances(db, list(dict.fromkeys([old_account_id, txn.account_id])))
    return txn


@router.delete("/{transaction_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_transaction(transaction_id: str, db: Session = Depends(get_db)):
    txn = db.query(Transaction).filter(Transaction.id == transaction_id).first()
    if not txn:
        raise HTTPException(status_code=404, detail="Transaction not found")

    account_id = txn.account_id
    db.delete(txn)
    db.commit()

    recalculate_account_balance(db, account_id)
    return None


@router.post("/batch-categorize", status_code=status.HTTP_200_OK)
def batch_categorize(req: BatchCategorizeRequest, db: Session = Depends(get_db)):
    """
    Applies category and optional payee override to multiple transactions in one batch.
    Optionally creates a new categorization rule for future imports.
    """
    from app.api.rules import auto_learn_rules_bulk

    category = db.query(Category).filter(Category.id == req.category_id).first()
    if not category:
        raise HTTPException(status_code=404, detail="Category not found")

    # Splits are loaded with the transactions (one extra query in total) rather
    # than lazily per row, and rule learning is applied once for the batch.
    transactions = (
        db.query(Transaction)
        .options(selectinload(Transaction.splits))
        # Selected rows in a closed year are left as they were (see updated_count).
        .filter(Transaction.id.in_(req.transaction_ids), open_period(db))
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

        # Auto-learn rule for each merchant
        note_key = (txn.notes or "").strip() or None
        learned[(txn.raw_payee, note_key)] = (
            req.category_id,
            req.normalized_payee or txn.normalized_payee,
            txn.notes,
            txn.account_id,
        )

    auto_learn_rules_bulk(db, learned)
    db.commit()
    return {"updated_count": len(transactions)}


@router.post("/link-transfer", response_model=TransactionResponse)
def link_transfer_pair(req: TransferLinkRequest, db: Session = Depends(get_db)):
    """
    Links two offsetting transactions between accounts as a transfer pair.
    """
    txn_from = db.query(Transaction).filter(Transaction.id == req.source_transaction_id).first()
    txn_to = db.query(Transaction).filter(Transaction.id == req.target_transaction_id).first()

    if not txn_from or not txn_to:
        raise HTTPException(status_code=404, detail="One or both transactions not found")

    if txn_from.id == txn_to.id:
        raise HTTPException(status_code=400, detail="Cannot link a transaction to itself")

    # Set bidirectional pointer
    txn_from.transfer_transaction_id = txn_to.id
    txn_to.transfer_transaction_id = txn_from.id

    db.commit()
    db.refresh(txn_from)
    return txn_from
