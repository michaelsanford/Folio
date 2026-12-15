import uuid
from datetime import datetime, timezone
import enum
from sqlalchemy import Column, String, Integer, Boolean, DateTime, Enum
from sqlalchemy.orm import relationship
from app.core.category_style import DEFAULT_COLOR, DEFAULT_ICON
from app.core.database import Base


class CategoryType(str, enum.Enum):
    INCOME = "INCOME"
    EXPENSE = "EXPENSE"
    TRANSFER = "TRANSFER"


class Category(Base):
    """A flat category: no subcategories. ``color`` and ``icon`` are names from
    core/category_style.py."""

    __tablename__ = "categories"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String(100), nullable=False)
    slug = Column(String(100), nullable=False, unique=True)
    icon = Column(String(50), nullable=True, default=DEFAULT_ICON)
    color = Column(String(20), nullable=True, default=DEFAULT_COLOR)
    type = Column(Enum(CategoryType, native_enum=False), nullable=False, default=CategoryType.EXPENSE)
    is_budgeted = Column(Boolean, nullable=False, default=True)
    is_rollover = Column(Boolean, nullable=False, default=False)
    sort_order = Column(Integer, nullable=False, default=0)
    
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    # Relationships. Deleting a category deletes its rules and budget lines;
    # its splits are uncategorized first (api/categories.py delete_category).
    # Not delete-orphan: rules and budget lines are created with a bare
    # category_id, which that cascade would refuse as orphans.
    splits = relationship("TransactionSplit", back_populates="category")
    rules = relationship("CategorizationRule", back_populates="category", cascade="all")
    budget_items = relationship("BudgetItem", back_populates="category", cascade="all")
