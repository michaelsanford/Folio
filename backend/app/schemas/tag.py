from pydantic import BaseModel, ConfigDict

from app.core.category_style import CategoryColor


class TagChip(BaseModel):
    """A tag as it appears on a transaction."""

    id: str
    name: str
    color: str | None = None

    model_config = ConfigDict(from_attributes=True)


class TagCreate(BaseModel):
    name: str
    color: CategoryColor | None = None


class TagUpdate(BaseModel):
    name: str | None = None
    # Sent as null to clear it; left out to keep it.
    color: CategoryColor | None = None


class TagResponse(TagChip):
    transaction_count: int = 0
