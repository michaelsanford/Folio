"""Category names: two that differ only in case, spacing or punctuation clash."""
from __future__ import annotations

import re

from sqlalchemy.orm import Session

from app.models.category import Category

BLANK_NAME_MESSAGE = "A category name needs at least one letter or number."


def slugify(text: str) -> str:
    cleaned = re.sub(r"[^\w\s-]", "", text).strip().lower()
    return re.sub(r"[-\s]+", "-", cleaned)


def clashing_category(db: Session, name: str, *, ignore_id: str | None = None) -> Category | None:
    """Another category with this name, ignoring case, spacing and punctuation.

    Compares current names: a stored slug keeps the name a category started with.
    """
    wanted = slugify(name)
    for category in db.query(Category).all():
        if category.id != ignore_id and slugify(category.name) == wanted:
            return category
    return None
