import uuid
from collections.abc import Iterable
from datetime import date, datetime, timezone
from functools import lru_cache

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app.core import clock
from app.core.database import get_db
from app.core.visibility import detail_scope
from app.models.budget import Budget, BudgetItem
from app.models.category import Category
from app.services.budgeting.months import (
    budget_id_for,
    edit_month,
    is_duplicate_budget,
    targets_source,
)
from app.services.budgeting.summary import budget_response as _budget_response
from app.schemas.budget import (
    BudgetCreate,
    BudgetUpdate,
    BudgetItemCreate,
    BudgetResponse,
    CashFlowForecastResponse,
)

router = APIRouter(prefix="/budgets", tags=["Budgets"])


def check_month(year: int, month: int) -> None:
    """Refuse a month no budget can be for. Rows from before this check may
    still hold one, so it also guards budgets looked up by id."""
    if not (2000 <= year <= 2100 and 1 <= month <= 12):
        raise HTTPException(status_code=422, detail="Year must be 2000-2100 and month 1-12.")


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
