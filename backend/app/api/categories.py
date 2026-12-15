import re
import uuid
from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload
from app.core.batching import batched_commits
from app.core.database import get_db
from app.core.period_lock import locked_before
from app.core.visibility import unrestricted
from app.models.budget import BudgetItem
from app.models.category import Category, CategoryType
from app.models.goal import Goal
from app.models.rule import CategorizationRule
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.category import CategoryCreate, CategoryUpdate, CategoryResponse

router = APIRouter(prefix="/categories", tags=["Categories"])

# Flat: categories have no subcategories. Each has one colour and one icon
# (core/category_style.py). Seeding matches on slug, so renaming a default here
# never renames a household's existing category.
_E, _I, _T = CategoryType.EXPENSE, CategoryType.INCOME, CategoryType.TRANSFER
DEFAULT_CATEGORIES = [
    # Income
    {"name": "Salary and paycheques", "slug": "salary", "color": "green", "icon": "banknote", "type": _I},
    {"name": "Investment dividends", "slug": "investments", "color": "green", "icon": "trending-up", "type": _I},
    {"name": "Government benefits (CRA, CCB, CPP)", "slug": "government-benefits", "color": "teal", "icon": "landmark", "type": _I},
    {"name": "Other income", "slug": "other-income", "color": "green", "icon": "piggy-bank", "type": _I},
    # Housing and utilities
    {"name": "Mortgage principal", "slug": "mortgage-principal", "color": "indigo", "icon": "house", "type": _E},
    {"name": "Mortgage interest", "slug": "mortgage-interest", "color": "indigo", "icon": "percent", "type": _E},
    {"name": "Property tax and insurance", "slug": "escrow", "color": "indigo", "icon": "building-2", "type": _E},
    {"name": "Utilities", "slug": "utilities", "color": "sky", "icon": "zap", "type": _E},
    {"name": "Internet and mobile phone", "slug": "telecom", "color": "cyan", "icon": "wifi", "type": _E},
    {"name": "Home maintenance and repairs", "slug": "home-maintenance", "color": "brown", "icon": "wrench", "type": _E, "is_rollover": True},
    # Transportation
    {"name": "Vehicle loan principal", "slug": "vehicle-loan-principal", "color": "blue", "icon": "car", "type": _E},
    {"name": "Vehicle loan interest", "slug": "vehicle-loan-interest", "color": "blue", "icon": "percent", "type": _E},
    {"name": "Gas and fuel", "slug": "fuel", "color": "blue", "icon": "fuel", "type": _E},
    {"name": "Transit, tolls and rideshare", "slug": "transportation", "color": "blue", "icon": "bus", "type": _E},
    {"name": "Auto insurance", "slug": "auto-insurance", "color": "blue", "icon": "shield", "type": _E},
    {"name": "Auto maintenance and service", "slug": "auto-maintenance", "color": "blue", "icon": "wrench", "type": _E, "is_rollover": True},
    # Food and dining
    {"name": "Groceries", "slug": "groceries", "color": "olive", "icon": "shopping-cart", "type": _E},
    {"name": "Restaurants and takeout", "slug": "restaurants", "color": "magenta", "icon": "utensils", "type": _E, "is_rollover": True},
    {"name": "Coffee shops", "slug": "coffee-shops", "color": "brown", "icon": "coffee", "type": _E},
    {"name": "Fast food", "slug": "fast-food", "color": "magenta", "icon": "utensils", "type": _E},
    {"name": "Beer, wine and liquor", "slug": "alcohol-bars", "color": "plum", "icon": "party-popper", "type": _E},
    # Personal and lifestyle
    {"name": "Shopping", "slug": "shopping", "color": "violet", "icon": "shopping-bag", "type": _E, "is_rollover": True},
    {"name": "Subscriptions and streaming", "slug": "subscriptions", "color": "violet", "icon": "tv", "type": _E},
    {"name": "Health and medical", "slug": "health-medical", "color": "teal", "icon": "heart-pulse", "type": _E},
    {"name": "Childcare and daycare", "slug": "childcare", "color": "sky", "icon": "baby", "type": _E, "is_rollover": True},
    {"name": "Education and tuition", "slug": "education", "color": "indigo", "icon": "graduation-cap", "type": _E},
    {"name": "Pets and vet", "slug": "pets", "color": "brown", "icon": "paw-print", "type": _E, "is_rollover": True},
    {"name": "Travel and vacation", "slug": "travel", "color": "cyan", "icon": "plane", "type": _E, "is_rollover": True},
    {"name": "Bank fees and charges", "slug": "bank-fees", "color": "slate", "icon": "receipt-text", "type": _E},
    # Transfers
    {"name": "Credit card payment", "slug": "cc-payment", "color": "slate", "icon": "credit-card", "type": _T},
    {"name": "Account transfer", "slug": "internal-transfer", "color": "slate", "icon": "repeat", "type": _T},
]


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


def slugify(text: str) -> str:
    cleaned = re.sub(r"[^\w\s-]", "", text).strip().lower()
    return re.sub(r"[-\s]+", "-", cleaned)


@router.get("", response_model=list[CategoryResponse])
def list_categories(db: Session = Depends(get_db)):
    # Default categories are seeded at startup; a read must not write.
    return db.query(Category).order_by(Category.sort_order.asc(), Category.name.asc()).all()


@router.post("", response_model=CategoryResponse, status_code=status.HTTP_201_CREATED)
def create_category(cat_in: CategoryCreate, db: Session = Depends(get_db)):
    slug = cat_in.slug or slugify(cat_in.name)
    existing = db.query(Category).filter(Category.slug == slug).first()
    if existing:
        slug = f"{slug}-{uuid.uuid4().hex[:6]}"

    cat = Category(
        name=cat_in.name,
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
    for field, val in update_data.items():
        setattr(cat, field, val)

    db.commit()
    db.refresh(cat)
    return cat


def _remove_from_goal_exclusions(db: Session, category_id: str) -> int:
    """Drop the category from goals' comma-separated excluded categories."""
    changed = 0
    for goal in db.query(Goal).filter(Goal.excluded_category_ids.contains(category_id)):
        ids = [c.strip() for c in goal.excluded_category_ids.split(",") if c.strip()]
        if category_id in ids:
            goal.excluded_category_ids = ",".join(c for c in ids if c != category_id) or None
            changed += 1
    return changed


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
        boundary = locked_before(db)
        if boundary is not None:
            locked = db.scalar(
                select(TransactionSplit.id)
                .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
                .where(TransactionSplit.category_id == category_id, Transaction.transaction_date < boundary)
                .limit(1)
            )
            if locked is not None:
                year = boundary.year - 1
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "code": "period_closed",
                        "message": (
                            f"Transactions through {year} are closed and some use this category, "
                            "so it can't be deleted. An owner can reopen the year."
                        ),
                        "year": year,
                    },
                )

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
            # Collections loaded earlier may still list what was just removed.
            db.expire(cat, ["splits", "rules", "budget_items"])
            db.delete(cat)
            batch.changed()
    return None
