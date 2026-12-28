"""A month's budget as the Budget page shows it: targets, actuals and rollovers."""
import uuid
from datetime import datetime, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session, joinedload

from app.core.money import from_cents
from app.models.account import Account
from app.models.budget import BudgetItem
from app.models.category import Category, CategoryType
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.budget import BudgetItemResponse, BudgetResponse
from app.services.analytics.classification import split_kind_case
from app.services.budgeting.months import BUDGET_NAMESPACE, budget_id_for, saved_months, targets_source
from app.services.budgeting.rollover_engine import calculate_rollovers_cents
from app.services.fx import household_amount_cents, load_rates, unconverted


def _virtual_item_id(budget_id: str, category_id: str) -> str:
    return str(uuid.uuid5(BUDGET_NAMESPACE, f"{budget_id}:{category_id}"))


def budget_response(db: Session, year: int, month: int) -> BudgetResponse:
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
