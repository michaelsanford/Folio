"""Merging one category into another, and counting what a category is used by.

Everything a category is referenced by: transaction splits, categorization
rules, budget lines, saved bills (each a foreign key) and goals' comma-separated
excluded categories.

A merge reaches the whole household (``unrestricted``), rows in accounts the
person cannot see included. The counts shown to them do not: comparing a
household-wide count with their own search would reveal how many transactions
someone else's private account holds. HIDDEN_ACCOUNTS_NOTE says so instead, and
always, because showing it only when it applies would be the same leak.

Budgets are not part of closed years (core/period_lock.py locks transactions
and splits only), so budget lines of any month are moved.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased, joinedload

from app.core.batching import batched_commits
from app.core.period_lock import locked_before
from app.core.visibility import unrestricted
from app.models.budget import BudgetItem
from app.models.category import Category
from app.models.goal import Goal, join_category_ids, split_category_ids
from app.models.recurring_item import RecurringItem
from app.models.rule import CategorizationRule
from app.models.transaction import Transaction, TransactionSplit


HIDDEN_ACCOUNTS_NOTE = (
    "Counts cover only what you can see. Any transactions with this category in other "
    "people's private accounts change too."
)


@dataclass(frozen=True)
class CategoryUsage:
    transactions: int
    categorization_rules: int
    budget_lines: int
    goals: int
    bills: int
    # The latest closed year, when a transaction in a closed year uses it.
    blocked_by_closed_year: int | None


def goals_excluding(db: Session, category_id: str) -> list[Goal]:
    goals = db.query(Goal).filter(Goal.excluded_category_ids.contains(category_id)).all()
    return [g for g in goals if category_id in split_category_ids(g.excluded_category_ids)]


def closed_year_using(db: Session, category_id: str) -> int | None:
    """The closed year, if a transaction in a closed year uses the category.

    Sees what the caller's scope sees: enforce it inside ``unrestricted()``.
    """
    boundary = locked_before(db)
    if boundary is None:
        return None
    locked = db.scalar(
        select(TransactionSplit.id)
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
        .where(TransactionSplit.category_id == category_id, Transaction.transaction_date < boundary)
        .limit(1)
    )
    return boundary.year - 1 if locked is not None else None


def closed_year_refusal(year: int, action: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "code": "period_closed",
            "message": (
                f"Transactions through {year} are closed and some use this category, "
                f"so it can't be {action}. An owner can reopen the year."
            ),
            "year": year,
        },
    )


def category_usage(db: Session, category_id: str) -> CategoryUsage:
    """What the person can see using the category (see the module docstring)."""
    return CategoryUsage(
        transactions=db.scalar(
            select(func.count(func.distinct(Transaction.id)))
            .join(TransactionSplit, TransactionSplit.transaction_id == Transaction.id)
            .where(TransactionSplit.category_id == category_id)
        ),
        categorization_rules=db.scalar(
            select(func.count(CategorizationRule.id)).where(CategorizationRule.category_id == category_id)
        ),
        budget_lines=db.scalar(
            select(func.count(BudgetItem.id)).where(BudgetItem.category_id == category_id)
        ),
        goals=len(goals_excluding(db, category_id)),
        bills=db.scalar(
            select(func.count(RecurringItem.id)).where(RecurringItem.category_id == category_id)
        ),
        blocked_by_closed_year=closed_year_using(db, category_id),
    )


def _summary(category: Category) -> dict:
    return {
        "id": category.id,
        "name": category.name,
        "is_budgeted": category.is_budgeted,
        "is_rollover": category.is_rollover,
    }


def _mergeable(db: Session, source_id: str, target_id: str) -> tuple[Category, Category]:
    if source_id == target_id:
        raise HTTPException(status_code=422, detail="Source and target are the same category.")
    found = []
    for label, category_id in (("Source", source_id), ("Target", target_id)):
        category = db.query(Category).filter(Category.id == category_id).first()
        if category is None:
            raise HTTPException(status_code=404, detail=f"{label} category not found: {category_id}")
        found.append(category)
    source, target = found
    if source.type != target.type:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Categories of different types can't be merged: '{source.name}' is "
                f"{source.type.value} and '{target.name}' is {target.type.value}."
            ),
        )
    return source, target


def preview_merge(db: Session, source_id: str, target_id: str) -> dict:
    """What a merge would move. Changes nothing."""
    source, target = _mergeable(db, source_id, target_id)
    target_item = aliased(BudgetItem)
    combined = db.scalar(
        select(func.count(BudgetItem.id))
        .join(target_item, target_item.budget_id == BudgetItem.budget_id)
        .where(BudgetItem.category_id == source.id, target_item.category_id == target.id)
    )
    return {
        "source": _summary(source),
        "target": _summary(target),
        **asdict(category_usage(db, source.id)),
        "budget_lines_combined": combined,
    }


def merge_categories(db: Session, source_id: str, target_id: str) -> None:
    """Move everything that uses the source to the target, then delete the source.

    Refused when a closed-year transaction uses the source. Committed in
    bounded batches; every step only picks up what still points at the source,
    so running it again after a failure finishes the job.

    Rules only change category: their unique index is on (pattern,
    pattern_type) across all categories, so moving one cannot collide.
    """
    source, target = _mergeable(db, source_id, target_id)

    with unrestricted():
        year = closed_year_using(db, source.id)
        if year is not None:
            raise closed_year_refusal(year, "merged")

        splits = (
            db.query(TransactionSplit)
            .options(joinedload(TransactionSplit.transaction))
            .filter(TransactionSplit.category_id == source.id)
            .all()
        )
        with batched_commits(db) as batch:
            for split in splits:
                split.category_id = target.id
                batch.changed()

            for rule in db.query(CategorizationRule).filter(CategorizationRule.category_id == source.id).all():
                rule.category_id = target.id
                batch.changed()

            for bill in db.query(RecurringItem).filter(RecurringItem.category_id == source.id).all():
                bill.category_id = target.id
                batch.changed()

            target_items = {
                item.budget_id: item
                for item in db.query(BudgetItem).filter(BudgetItem.category_id == target.id).all()
            }
            for item in db.query(BudgetItem).filter(BudgetItem.category_id == source.id).all():
                existing = target_items.get(item.budget_id)
                if existing is None:
                    item.category_id = target.id
                    batch.changed()
                else:
                    # Adding and deleting must land in the same commit, or a
                    # retry would add the amount twice: count both at once.
                    existing.planned_amount_cents += item.planned_amount_cents
                    existing.rollover_amount_cents += item.rollover_amount_cents
                    db.delete(item)
                    batch.changed(2)

            for goal in goals_excluding(db, source.id):
                ids = split_category_ids(goal.excluded_category_ids)
                goal.excluded_category_ids = join_category_ids(target.id if c == source.id else c for c in ids)
                batch.changed()

            # Save the moves before deleting: the delete cascades to whatever
            # the database still lists under the source.
            batch.commit()
            db.expire(source, ["splits", "rules", "budget_items"])
            db.delete(source)
            batch.changed()
