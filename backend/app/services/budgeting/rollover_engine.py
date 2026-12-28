from collections.abc import Mapping
from datetime import datetime
from decimal import Decimal
from sqlalchemy import func
from sqlalchemy.orm import Session
from app.models.account import Account
from app.models.budget import Budget, BudgetItem
from app.models.category import Category
from app.models.transaction import Transaction, TransactionSplit
from app.services.analytics.classification import split_kind_case
from app.services.budgeting.months import REAL_MONTH, Month, source_month
from app.services.fx import household_amount_cents


def _month_start(year: int, month: int) -> datetime:
    return datetime(year, month, 1)


def _prev_month(year: int, month: int) -> tuple[int, int]:
    return (year - 1, 12) if month == 1 else (year, month - 1)


def calculate_rollovers_cents(
    db: Session,
    category_ids: list[str],
    year: int,
    month: int,
    rates: Mapping[str, Decimal],
    saved: list[Month],
) -> dict[str, int]:
    """Rollover (cents) into ``year``/``month`` for each rollover category.

    rollover(M) = planned(M-1) + rollover(M-1) - actual(M-1). An unsaved month
    has the targets it shows (``saved`` is from ``saved_months``), so the chain
    runs through it; it stops at a saved month with no item for the category,
    and before the first saved month. Computed in a constant number of queries
    for all categories and all prior months -- and derived rather than read
    back from the stored column, so a month that was never opened cannot leave
    a stale value in the chain. Foreign spending is converted with ``rates``,
    as in the month's own actuals.
    """
    ids = list(dict.fromkeys(category_ids))
    if not ids:
        return {}

    # Every earlier budget item for these categories, newest month first.
    items = (
        db.query(Budget.year, Budget.month, BudgetItem.category_id, BudgetItem.planned_amount_cents)
        .join(BudgetItem, BudgetItem.budget_id == Budget.id)
        .filter(
            BudgetItem.category_id.in_(ids),
            *REAL_MONTH,
            (Budget.year < year) | ((Budget.year == year) & (Budget.month < month)),
        )
        .all()
    )
    planned: dict[tuple[str, int, int], int] = {
        (cat_id, y, m): (cents or 0) for y, m, cat_id, cents in items
    }
    if not planned:
        return {cid: 0 for cid in ids}

    earliest = min((y, m) for _, y, m in planned)
    start = _month_start(*earliest)
    end = _month_start(year, month)

    kind = split_kind_case().label("kind")
    ym = func.to_char(Transaction.transaction_date, "YYYY-MM")
    spend_rows = (
        db.query(
            TransactionSplit.category_id,
            ym.label("ym"),
            Account.currency,
            func.sum(TransactionSplit.amount_cents).label("total"),
        )
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
        .join(Account, Transaction.account_id == Account.id)
        .outerjoin(Category, TransactionSplit.category_id == Category.id)
        .filter(
            Transaction.transaction_date >= start,
            Transaction.transaction_date < end,
            TransactionSplit.category_id.in_(ids),
            kind == "EXPENSE",
        )
        .group_by(TransactionSplit.category_id, ym, Account.currency)
        .all()
    )
    actual: dict[tuple[str, str], int] = {}
    for cat_id, key, currency, total in spend_rows:
        spent = -household_amount_cents(total or 0, currency, rates)
        actual[(cat_id, key)] = actual.get((cat_id, key), 0) + spent

    result: dict[str, int] = {}
    for cid in ids:
        # Walk back to the start of this category's unbroken chain of months.
        chain: list[tuple[Month, int]] = []
        y, m = _prev_month(year, month)
        while (source := source_month(saved, (y, m))) is not None and (cid, *source) in planned:
            chain.append(((y, m), planned[(cid, *source)]))
            y, m = _prev_month(y, m)
        rollover = 0
        for (y, m), cents in reversed(chain):
            rollover = cents + rollover - actual.get((cid, f"{y:04d}-{m:02d}"), 0)
        result[cid] = rollover
    return result
