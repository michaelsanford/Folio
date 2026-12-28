from datetime import datetime
from pydantic import BaseModel, Field, ConfigDict, field_validator
from app.core.category_style import (
    CATEGORY_COLORS,
    CATEGORY_ICONS,
    DEFAULT_COLOR,
    DEFAULT_ICON,
    CategoryColor,
    CategoryIcon,
)
from app.models.category import CategoryType


class CategoryBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    icon: CategoryIcon = DEFAULT_ICON
    color: CategoryColor = DEFAULT_COLOR
    type: CategoryType = CategoryType.EXPENSE
    is_budgeted: bool = True
    is_rollover: bool = False
    sort_order: int = 0


class CategoryCreate(CategoryBase):
    slug: str | None = None  # Auto-generated if not supplied


class CategoryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    slug: str | None = None
    icon: CategoryIcon | None = None
    color: CategoryColor | None = None
    type: CategoryType | None = None
    is_budgeted: bool | None = None
    is_rollover: bool | None = None
    sort_order: int | None = None


class CategoryResponse(CategoryBase):
    id: str
    slug: str
    created_at: datetime
    updated_at: datetime

    model_config = ConfigDict(from_attributes=True)

    # A stored value outside the design system's lists (written before
    # migration 0003, or by hand) reads as the default rather than failing.
    @field_validator("color", mode="before")
    @classmethod
    def _known_color(cls, value: object) -> object:
        return value if value in CATEGORY_COLORS else DEFAULT_COLOR

    @field_validator("icon", mode="before")
    @classmethod
    def _known_icon(cls, value: object) -> object:
        return value if value in CATEGORY_ICONS else DEFAULT_ICON


class CategoryUsageResponse(BaseModel):
    """What uses a category, as far as the person can see."""

    transactions: int
    categorization_rules: int
    budget_lines: int
    goals: int
    bills: int
    # The latest closed year, when a transaction in a closed year uses it.
    blocked_by_closed_year: int | None
    # A built-in category may be added again, empty, after a restart.
    built_in: bool
    # Says what the counts leave out; always sent (services/categories/merge.py).
    note: str


class MergeCategorySummary(BaseModel):
    id: str
    name: str
    is_budgeted: bool
    is_rollover: bool


class MergePreviewResponse(CategoryUsageResponse):
    source: MergeCategorySummary
    target: MergeCategorySummary
    # Months where both have a budget line, so the amounts are added.
    budget_lines_combined: int


class CategoryMergeRequest(BaseModel):
    target_id: str
