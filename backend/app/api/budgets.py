import uuid
from collections.abc import Iterable
from datetime import date, datetime, timezone
from functools import lru_cache

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload
from app.core import clock
from app.core.database import get_db
from app.core.visibility import detail_scope
from app.core.money import from_cents
from app.models.account import Account
from app.models.budget import Budget, BudgetItem
from app.models.category import Category, CategoryType
from app.models.transaction import Transaction, TransactionSplit
from app.services.analytics.classification import split_kind_case
from app.services.budgeting.months import (
    BUDGET_NAMESPACE,
    budget_id_for,
    edit_month,
    is_duplicate_budget,
    saved_months,
    targets_source,
)
from app.services.budgeting.rollover_engine import calculate_rollovers_cents
from app.services.fx import household_amount_cents, load_rates, unconverted
from app.schemas.budget import (
    BudgetCreate,
    BudgetUpdate,
    BudgetItemCreate,
    BudgetResponse,
    BudgetItemResponse,
    CashFlowForecastResponse,
)

router = APIRouter(prefix="/budgets", tags=["Budgets"])


def check_month(year: int, month: int) -> None:
    """Refuse a month no budget can be for. Rows from before this check may
    still hold one, so it also guards budgets looked up by id."""
    if not (2000 <= year <= 2100 and 1 <= month <= 12):
        raise HTTPException(status_code=422, detail="Year must be 2000-2100 and month 1-12.")


def _virtual_item_id(budget_id: str, category_id: str) -> str:
    return str(uuid.uuid5(BUDGET_NAMESPACE, f"{budget_id}:{category_id}"))


@lru_cache(maxsize=1)
def _virtual_budget_months() -> dict[str, tuple[int, int]]:
    # The schema bounds years to 2000-2100: 1,212 ids, computed once.
    return {
        budget_id_for(y, m): (y, m)
        for y in range(2000, 2101)
        for m in range(1, 13)
    }


def _month_of(db: Session, budget_id: str) -> tuple[int, int]:
    """The month a budget id names, saved or not."""
    budget = db.query(Budget).filter(Budget.id == budget_id).first()
    if budget:
        check_month(budget.year, budget.month)
        return budget.year, budget.month
    ym = _virtual_budget_months().get(budget_id)
    if ym is None:
        raise HTTPException(status_code=404, detail="Budget not found")
    return ym


def _budget_response(db: Session, year: int, month: int) -> BudgetResponse:
    """Actuals, rollovers and targets for a month. Read-only: never writes.

    An unsaved month shows the targets of the latest earlier saved one.
    Budgeted expense categories (and expense categories with spending) that
    have no item are shown as zero-target rows, computed on the fly instead of
    being inserted on every view.
    """
    start_of_month = datetime(year, month, 1)
    end_of_month = datetime(year + 1, 1, 1) if month == 12 else datetime(year, month + 1, 1)

    # Aggregate in SQL, and classify each group so that transfers between the
    # household's own accounts never land in budget actuals or the month totals.
    kind = split_kind_case().label("kind")
    rows = (
        db.query(
            kind,
            TransactionSplit.category_id.label("category_id"),
            Account.currency.label("currency"),
            func.sum(TransactionSplit.amount_cents).label("total_cents"),
        )
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
        .join(Account, Transaction.account_id == Account.id)
        .outerjoin(Category, TransactionSplit.category_id == Category.id)
        .filter(
            Transaction.transaction_date >= start_of_month,
            Transaction.transaction_date < end_of_month,
        )
        .group_by(kind, TransactionSplit.category_id, Account.currency)
        .all()
    )

    rates = load_rates(db)
    # Exact integer cents throughout; converted to dollars only at the response.
    actuals_by_cat: dict[str, int] = {}
    income_cents = 0
    expense_cents = 0

    for row in rows:
        total = household_amount_cents(row.total_cents or 0, row.currency, rates)
        if row.kind == "TRANSFER":
            continue
        if row.kind == "INCOME":
            income_cents += total
            continue
        # EXPENSE: stored negative, reported as a positive outflow.
        spent = -total
        expense_cents += spent
        if row.category_id:
            actuals_by_cat[row.category_id] = actuals_by_cat.get(row.category_id, 0) + spent

    saved = saved_months(db)
    source = targets_source(db, year, month, saved)
    # ``budget`` is the month's own row; without one, ``source`` is only carried.
    budget = source if source is not None and (source.year, source.month) == (year, month) else None
    source_items: list[BudgetItem] = []
    if source is not None:
        source_items = (
            db.query(BudgetItem)
            .options(joinedload(BudgetItem.category))
            .filter(BudgetItem.budget_id == source.id)
            .all()
        )
    budget_id = budget.id if budget is not None else budget_id_for(year, month)
    income_target = source.total_income_target if source is not None else 0.0
    carried = source if budget is None and (source_items or income_target) else None

    # (item_id, category_id, planned_cents, category)
    lines: list[tuple[str, str, int, Category | None]] = [
        (
            it.id if budget is not None else _virtual_item_id(budget_id, it.category_id),
            it.category_id,
            it.planned_amount_cents or 0,
            it.category,
        )
        for it in source_items
    ]
    present = {it.category_id for it in source_items}

    budgeted_categories = (
        db.query(Category)
        .filter(Category.is_budgeted.is_(True), Category.type == CategoryType.EXPENSE)
        .all()
    )
    for cat in budgeted_categories:
        if cat.id not in present:
            lines.append((_virtual_item_id(budget_id, cat.id), cat.id, 0, cat))
            present.add(cat.id)

    # Also show any expense category that had actual spend this month
    missing_spend_ids = [cid for cid in actuals_by_cat if cid not in present]
    if missing_spend_ids:
        for cat in db.query(Category).filter(Category.id.in_(missing_spend_ids)).all():
            if cat.type == CategoryType.EXPENSE:
                lines.append((_virtual_item_id(budget_id, cat.id), cat.id, 0, cat))
                present.add(cat.id)

    rollover_ids = [cid for _, cid, _, cat in lines if cat is not None and cat.is_rollover]
    rollovers = calculate_rollovers_cents(db, rollover_ids, year, month, rates, saved)

    items_resp: list[BudgetItemResponse] = []
    for item_id, category_id, planned_cents, category in lines:
        actual_cents = actuals_by_cat.get(category_id, 0)
        rollover_cents = rollovers.get(category_id, 0) if category is not None and category.is_rollover else 0
        available_cents = planned_cents + rollover_cents
        remaining_cents = available_cents - actual_cents
        items_resp.append(
            BudgetItemResponse(
                id=item_id,
                budget_id=budget_id,
                category_id=category_id,
                planned_amount=float(from_cents(planned_cents)),
                rollover_amount=float(from_cents(rollover_cents)),
                available_amount=float(from_cents(available_cents)),
                actual_amount=float(from_cents(actual_cents)),
                remaining_amount=float(from_cents(remaining_cents)),
                category=category,
            )
        )

    # Sort items by category name for predictable order
    items_resp.sort(key=lambda x: (x.category.name if x.category else ""))

    now = datetime.now(timezone.utc)
    return BudgetResponse(
        id=budget_id,
        year=year,
        month=month,
        total_income_target=income_target,
        # What the lines add up to; the stored column is maintained by no screen.
        total_expense_target=float(from_cents(sum(planned for _, _, planned, _ in lines))),
        carried_from_year=carried.year if carried else None,
        carried_from_month=carried.month if carried else None,
        notes=budget.notes if budget is not None else None,
        created_at=(budget.created_at if budget is not None and budget.created_at else now),
        updated_at=(budget.updated_at if budget is not None and budget.updated_at else now),
        items=items_resp,
        total_actual_income=float(from_cents(income_cents)),
        total_actual_expense=float(from_cents(expense_cents)),
        unconverted_currencies=unconverted((row.currency for row in rows if row.kind != "TRANSFER"), rates),
    )


@router.get("/forecast/cash-flow", response_model=CashFlowForecastResponse)
def get_cash_flow_forecast(
    days: int = Query(60, ge=7, le=180, description="Forecast horizon in days"),
    pay_cycle: str = Query("BI_WEEKLY", pattern="^(BI_WEEKLY|SEMI_MONTHLY|MONTHLY|NONE)$"),
    pay_amount: float | None = Query(None, description="Optional manual pay amount override"),
    next_pay_date: date | None = Query(None, description="Next pay date (default upcoming Friday)"),
    db: Session = Depends(get_db),
):
    """Generates day-by-day cash flow forecast considering payroll cycles, bills, loan and card payments."""
    from app.services.analytics.forecast_engine import project_cash_flow

    # The forecast names accounts and payments: detail scope only.
    with detail_scope():
        return project_cash_flow(
            db,
            days=days,
            pay_cycle=pay_cycle,
            pay_amount=pay_amount,
            next_pay_date=next_pay_date,
        )


@router.get("/current", response_model=BudgetResponse)
def get_current_budget(db: Session = Depends(get_db)):
    now = clock.now_local()
    return get_budget_by_month(now.year, now.month, db)


@router.get("/{year}/{month}", response_model=BudgetResponse)
def get_budget_by_month(year: int, month: int, db: Session = Depends(get_db)):
    """A month's budget. Read-only: an unsaved month is computed, not created."""
    check_month(year, month)
    return _budget_response(db, year, month)


DUPLICATE_BUDGET_MESSAGE = "A budget for that month already exists."


def _require_categories(db: Session, items: Iterable[BudgetItemCreate]) -> None:
    wanted = {item.category_id for item in items}
    if wanted and wanted - set(db.scalars(select(Category.id).where(Category.id.in_(wanted)))):
        raise HTTPException(status_code=404, detail="Category not found")


@router.post("", response_model=BudgetResponse, status_code=status.HTTP_201_CREATED)
def create_budget(budget_in: BudgetCreate, db: Session = Depends(get_db)):
    existing = db.query(Budget).filter(Budget.year == budget_in.year, Budget.month == budget_in.month).first()
    if existing:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DUPLICATE_BUDGET_MESSAGE)
    _require_categories(db, budget_in.items or [])

    budget = Budget(
        id=budget_id_for(budget_in.year, budget_in.month),
        year=budget_in.year,
        month=budget_in.month,
        total_income_target=budget_in.total_income_target,
        total_expense_target=budget_in.total_expense_target,
        notes=budget_in.notes,
    )

    for item_in in budget_in.items or []:
        budget.items.append(BudgetItem(category_id=item_in.category_id, planned_amount=item_in.planned_amount))

    db.add(budget)
    try:
        db.commit()
    except IntegrityError as exc:
        # Another request created the month between the check and the insert.
        db.rollback()
        if is_duplicate_budget(exc):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=DUPLICATE_BUDGET_MESSAGE) from exc
        raise
    db.refresh(budget)
    return _budget_response(db, budget.year, budget.month)


@router.post("/{year}/{month}/items", response_model=BudgetResponse)
def upsert_budget_item(
    year: int,
    month: int,
    item_in: BudgetItemCreate,
    db: Session = Depends(get_db),
):
    """Adds or updates a category budget target for a specific month and marks the category as budgeted."""
    check_month(year, month)

    def upsert(budget: Budget) -> None:
        cat = db.query(Category).filter(Category.id == item_in.category_id).first()
        if not cat:
            raise HTTPException(status_code=404, detail="Category not found")
        if not cat.is_budgeted:
            cat.is_budgeted = True

        existing_item = next((it for it in budget.items if it.category_id == item_in.category_id), None)
        if existing_item:
            existing_item.planned_amount = item_in.planned_amount
        else:
            budget.items.append(BudgetItem(category_id=item_in.category_id, planned_amount=item_in.planned_amount))

    edit_month(db, year, month, upsert)
    return _budget_response(db, year, month)


@router.delete("/{budget_id}/items/{category_id}", response_model=BudgetResponse)
def delete_budget_item(budget_id: str, category_id: str, db: Session = Depends(get_db)):
    """Removes a category from the budget."""
    year, month = _month_of(db, budget_id)

    def remove(budget: Budget) -> None:
        for item in [it for it in budget.items if it.category_id == category_id]:
            budget.items.remove(item)

    # Nothing to remove must not save an unsaved month.
    shown = targets_source(db, year, month)
    if shown is not None and any(it.category_id == category_id for it in shown.items):
        edit_month(db, year, month, remove)
    return _budget_response(db, year, month)


@router.put("/{budget_id}", response_model=BudgetResponse)
def update_budget(budget_id: str, budget_in: BudgetUpdate, db: Session = Depends(get_db)):
    year, month = _month_of(db, budget_id)

    def update(budget: Budget) -> None:
        if budget_in.total_income_target is not None:
            budget.total_income_target = budget_in.total_income_target
        if budget_in.total_expense_target is not None:
            budget.total_expense_target = budget_in.total_expense_target
        if budget_in.notes is not None:
            budget.notes = budget_in.notes

        if budget_in.items is not None:
            existing_items = {it.category_id: it for it in budget.items}
            _require_categories(db, [it for it in budget_in.items if it.category_id not in existing_items])
            for item_in in budget_in.items:
                if item_in.category_id in existing_items:
                    existing_items[item_in.category_id].planned_amount = item_in.planned_amount
                else:
                    budget.items.append(
                        BudgetItem(category_id=item_in.category_id, planned_amount=item_in.planned_amount)
                    )

    edit_month(db, year, month, update)
    return _budget_response(db, year, month)
