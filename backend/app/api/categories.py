import uuid
from dataclasses import asdict
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session, joinedload
from app.core.batching import batched_commits
from app.core.database import get_db
from app.core.visibility import unrestricted
from app.models.budget import BudgetItem
from app.models.category import Category
from app.models.goal import join_category_ids, split_category_ids
from app.models.recurring_item import RecurringItem
from app.models.rule import CategorizationRule
from app.models.transaction import TransactionSplit
from app.schemas.category import (
    CategoryCreate,
    CategoryMergeRequest,
    CategoryResponse,
    CategoryUpdate,
    CategoryUsageResponse,
    MergePreviewResponse,
)
from app.services.categories.defaults import DEFAULT_CATEGORIES, is_built_in
from app.services.categories.merge import (
    HIDDEN_ACCOUNTS_NOTE,
    category_usage,
    closed_year_refusal,
    closed_year_using,
    goals_excluding,
    merge_categories,
    preview_merge,
)
from app.services.categories.names import BLANK_NAME_MESSAGE, clashing_category, slugify

router = APIRouter(prefix="/categories", tags=["Categories"])

DEFAULT_CATEGORY_NAMESPACE = uuid.UUID("7f3b8c2a-9e1d-4a6b-8c5e-2f4a6b8c9d0e")


def default_category_id(slug: str) -> str:
    """Deterministic UUIDv5 for built-in categories so cold starts share identical IDs."""
    return str(uuid.uuid5(DEFAULT_CATEGORY_NAMESPACE, slug))


def seed_default_categories(db: Session):
    """Adds any default category that is missing (by slug). Idempotent."""
    existing_slugs = {slug for (slug,) in db.query(Category.slug).all()}
    for definition in DEFAULT_CATEGORIES:
        if definition["slug"] in existing_slugs:
            continue
        db.add(
            Category(
                id=default_category_id(definition["slug"]),
                name=definition["name"],
                slug=definition["slug"],
                icon=definition["icon"],
                color=definition["color"],
                type=definition["type"],
                is_rollover=definition.get("is_rollover", False),
            )
        )
        existing_slugs.add(definition["slug"])
    db.commit()


def _checked_name(db: Session, name: str, *, ignore_id: str | None = None, current: str | None = None) -> str:
    """The trimmed name, refused if it is blank or another category has it.

    ``current`` is the name being replaced: names that already clash (from
    before this rule) may still have their case or punctuation tidied.
    """
    cleaned = name.strip()
    if not slugify(cleaned):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail=BLANK_NAME_MESSAGE)
    if current is None or slugify(cleaned) != slugify(current):
        clash = clashing_category(db, cleaned, ignore_id=ignore_id)
        if clash is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"A category called \u201c{clash.name}\u201d already exists.",
            )
    return cleaned


@router.get("", response_model=list[CategoryResponse])
def list_categories(db: Session = Depends(get_db)):
    # Default categories are seeded at startup; a read must not write.
    return db.query(Category).order_by(Category.sort_order.asc(), Category.name.asc()).all()


@router.post("", response_model=CategoryResponse, status_code=status.HTTP_201_CREATED)
def create_category(cat_in: CategoryCreate, db: Session = Depends(get_db)):
    name = _checked_name(db, cat_in.name)
    slug = cat_in.slug or slugify(name)
    existing = db.query(Category).filter(Category.slug == slug).first()
    if existing:
        slug = f"{slug}-{uuid.uuid4().hex[:6]}"

    cat = Category(
        name=name,
        slug=slug,
        icon=cat_in.icon,
        color=cat_in.color,
        type=cat_in.type,
        is_budgeted=cat_in.is_budgeted,
        is_rollover=cat_in.is_rollover,
        sort_order=cat_in.sort_order,
    )
    db.add(cat)
    db.commit()
    db.refresh(cat)
    return cat


@router.put("/{category_id}", response_model=CategoryResponse)
def update_category(category_id: str, cat_in: CategoryUpdate, db: Session = Depends(get_db)):
    cat = db.query(Category).filter(Category.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")

    update_data = cat_in.model_dump(exclude_unset=True)
    # An unchanged name is left alone, so other settings stay editable on
    # categories whose names already clash.
    name = update_data.pop("name", None)
    if name is not None and name.strip() != cat.name.strip():
        update_data["name"] = _checked_name(db, name, ignore_id=cat.id, current=cat.name)
    for field, val in update_data.items():
        setattr(cat, field, val)

    db.commit()
    db.refresh(cat)
    return cat


def _existing(db: Session, category_id: str) -> Category:
    cat = db.query(Category).filter(Category.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")
    return cat


@router.get("/{category_id}/usage", response_model=CategoryUsageResponse)
def get_category_usage(category_id: str, db: Session = Depends(get_db)):
    """What deleting the category would affect, as far as the person can see."""
    cat = _existing(db, category_id)
    return CategoryUsageResponse(
        **asdict(category_usage(db, category_id)),
        built_in=is_built_in(cat),
        note=HIDDEN_ACCOUNTS_NOTE,
    )


@router.get("/{category_id}/merge-preview", response_model=MergePreviewResponse)
def get_merge_preview(category_id: str, target_id: str, db: Session = Depends(get_db)):
    preview = preview_merge(db, category_id, target_id)
    return MergePreviewResponse(
        **preview,
        built_in=is_built_in(_existing(db, category_id)),
        note=HIDDEN_ACCOUNTS_NOTE,
    )


@router.post("/{category_id}/merge", response_model=CategoryResponse)
def merge_category(category_id: str, merge_in: CategoryMergeRequest, db: Session = Depends(get_db)):
    """Move everything that uses the category into the target, then delete it."""
    merge_categories(db, category_id, merge_in.target_id)
    return _existing(db, merge_in.target_id)


def _remove_from_goal_exclusions(db: Session, category_id: str) -> int:
    """Drop the category from goals' comma-separated excluded categories."""
    goals = goals_excluding(db, category_id)
    for goal in goals:
        goal.excluded_category_ids = join_category_ids(
            c for c in split_category_ids(goal.excluded_category_ids) if c != category_id
        )
    return len(goals)


@router.delete("/{category_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_category(category_id: str, db: Session = Depends(get_db)):
    """Delete a category, its rules and its budget lines; its transactions
    become uncategorized.

    Refused (409) when a transaction in a closed year uses it: those cannot
    change. Runs unrestricted so transactions in accounts the person cannot
    see are uncategorized (and checked) too: none may keep pointing at a
    category that no longer exists.
    """
    cat = db.query(Category).filter(Category.id == category_id).first()
    if not cat:
        raise HTTPException(status_code=404, detail="Category not found")

    with unrestricted():
        year = closed_year_using(db, category_id)
        if year is not None:
            raise closed_year_refusal(year, "deleted")

        # Each change goes through the ORM so the closed-year check sees it,
        # committed in bounded batches (a heavily used category can have more
        # splits than the serverless database allows in one transaction).
        # Every step is idempotent: a retry after a failure finishes the job.
        splits = (
            db.query(TransactionSplit)
            .options(joinedload(TransactionSplit.transaction))
            .filter(TransactionSplit.category_id == category_id)
            .all()
        )
        with batched_commits(db) as batch:
            for split in splits:
                split.category_id = None
                batch.changed()
            batch.changed(_remove_from_goal_exclusions(db, category_id))
            for model in (CategorizationRule, BudgetItem):
                for child in db.query(model).filter(model.category_id == category_id).all():
                    db.delete(child)
                    batch.changed()
            for bill in db.query(RecurringItem).filter(RecurringItem.category_id == category_id).all():
                bill.category_id = None
                batch.changed()
            # Collections loaded earlier may still list what was just removed.
            db.expire(cat, ["splits", "rules", "budget_items"])
            db.delete(cat)
            batch.changed()
    return None
