"""Which month's targets a month shows, and saving a month on its first edit.

A month is saved when it has a budget row, however few lines it has. One
without a row takes the targets of the latest earlier saved month; it is only
written once someone changes it.
"""
import uuid
from bisect import bisect_right
from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models.budget import Budget, BudgetItem
from app.models.category import Category

Month = tuple[int, int]  # (year, month)

BUDGET_NAMESPACE = uuid.UUID("6f1d8a52-3c47-4e0b-9b8e-2d5a7c9e4f13")

# Rows saved before months were checked can hold month 0 or 13.
REAL_MONTH = (Budget.month.between(1, 12), Budget.year.between(2000, 2100))


def budget_id_for(year: int, month: int) -> str:
    """Deterministic id for a month's budget.

    A month that has never been edited is shown without being written (GET
    must not commit); it still needs an id the client can send back, and that
    id must stay the same once the budget is actually created.
    """
    return str(uuid.uuid5(BUDGET_NAMESPACE, f"{year:04d}-{month:02d}"))


def saved_months(db: Session) -> list[Month]:
    """Every saved month, oldest first."""
    rows = db.execute(select(Budget.year, Budget.month).where(*REAL_MONTH).order_by(Budget.year, Budget.month))
    return [(year, month) for year, month in rows]


def source_month(saved: list[Month], month: Month) -> Month | None:
    """The saved month whose targets ``month`` takes: itself, else the latest
    earlier one. ``saved`` is sorted, as ``saved_months`` returns it."""
    index = bisect_right(saved, month)
    return saved[index - 1] if index else None


def month_budget(db: Session, year: int, month: int) -> Budget | None:
    """The month's own saved budget, if it has one."""
    return db.query(Budget).filter(Budget.year == year, Budget.month == month).first()


def targets_source(db: Session, year: int, month: int, saved: list[Month] | None = None) -> Budget | None:
    """The budget whose targets the month shows; its own only if it is saved."""
    source = source_month(saved_months(db) if saved is None else saved, (year, month))
    return month_budget(db, *source) if source else None


def _unsaved_budget(year: int, month: int, source: Budget | None) -> Budget:
    """A new row for the month, holding what it was showing (not the notes)."""
    budget = Budget(id=budget_id_for(year, month), year=year, month=month)
    if source is not None:
        budget.total_income_target_cents = source.total_income_target_cents
        budget.items = [
            BudgetItem(category_id=item.category_id, planned_amount_cents=item.planned_amount_cents)
            for item in source.items
        ]
    return budget


def is_duplicate_budget(exc: IntegrityError) -> bool:
    """The month already has a budget: its unique (year, month) or, since a
    month's budget id is derived from the month, its primary key."""
    diag = getattr(exc.orig, "diag", None)
    name = getattr(diag, "constraint_name", None) or str(exc.orig)
    return "uq_budget_year_month" in name or "budgets_pkey" in name


def edit_month(db: Session, year: int, month: int, change: Callable[[Budget], None]) -> Budget:
    """Apply ``change`` to the month's budget and commit, saving an unsaved
    month whole in the same commit."""
    for last_try in (False, True):
        source = targets_source(db, year, month)
        created = source is None or (source.year, source.month) != (year, month)
        budget = _unsaved_budget(year, month, source) if created else source
        try:
            if created:
                db.add(budget)
            change(budget)
            db.commit()
            break
        except IntegrityError as exc:
            db.rollback()
            # Another request saved the month first: edit that one instead.
            if last_try or not (created and is_duplicate_budget(exc)):
                raise
        except Exception:
            db.rollback()
            raise
    db.refresh(budget)
    return budget


def copy_month(db: Session, source: Budget, year: int, month: int, overwrite: bool) -> dict[str, int]:
    """Copy ``source``'s targets into ``year``/``month``, in one commit.

    A month never edited takes them all and is saved whole: it keeps the
    targets it was showing for categories ``source`` doesn't have.
    """
    target = month_budget(db, year, month)
    carried: list[BudgetItem] = []
    if target is None:
        shown = targets_source(db, year, month)
        carried = list(shown.items) if shown is not None else []
        target = Budget(id=budget_id_for(year, month), year=year, month=month)
        db.add(target)

    # Month totals and notes only fill blanks, even when overwriting lines.
    for field in ("total_income_target_cents", "total_expense_target_cents", "notes"):
        if not getattr(target, field):
            setattr(target, field, getattr(source, field))

    existing = {item.category_id: item for item in target.items}
    counts = {"items_copied": 0, "items_kept": 0, "items_overwritten": 0}
    copied_categories: list[str] = []
    for item in source.items:
        current = existing.get(item.category_id)
        if current is not None and not overwrite:
            counts["items_kept"] += 1
            continue
        if current is None:
            target.items.append(
                BudgetItem(category_id=item.category_id, planned_amount_cents=item.planned_amount_cents)
            )
            counts["items_copied"] += 1
        else:
            current.planned_amount_cents = item.planned_amount_cents
            counts["items_overwritten"] += 1
        copied_categories.append(item.category_id)
    copied = {item.category_id for item in source.items}
    target.items.extend(
        BudgetItem(category_id=item.category_id, planned_amount_cents=item.planned_amount_cents)
        for item in carried
        if item.category_id not in copied
    )

    # As set_budget_item does: a category given a target counts as budgeted.
    for category in db.query(Category).filter(Category.id.in_(copied_categories)).all():
        category.is_budgeted = True
    db.commit()
    return counts
