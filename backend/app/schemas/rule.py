from datetime import datetime
from pydantic import BaseModel, ConfigDict, Field, field_validator
from app.models.rule import RulePatternType
from app.schemas.category import CategoryResponse


def _not_blank(pattern: str | None) -> str | None:
    """A pattern of spaces would match every payee."""
    if pattern is not None and not pattern.strip():
        raise ValueError("Enter the text the rule should match.")
    return pattern


class CategorizationRuleBase(BaseModel):
    category_id: str
    priority: int = 10
    pattern_type: RulePatternType = RulePatternType.CONTAINS
    pattern: str = Field(..., min_length=1, max_length=255)
    min_amount: float | None = None
    max_amount: float | None = None
    target_account_id: str | None = None
    normalized_payee_override: str | None = Field(None, max_length=255)
    is_active: bool = True


class CategorizationRuleCreate(CategorizationRuleBase):
    _pattern = field_validator("pattern")(_not_blank)


class CategorizationRuleUpdate(BaseModel):
    category_id: str | None = None
    priority: int | None = None
    pattern_type: RulePatternType | None = None
    pattern: str | None = Field(None, max_length=255)
    min_amount: float | None = None
    max_amount: float | None = None
    target_account_id: str | None = None
    normalized_payee_override: str | None = Field(None, max_length=255)
    is_active: bool | None = None

    _pattern = field_validator("pattern")(_not_blank)


class CategorizationRuleResponse(CategorizationRuleBase):
    id: str
    created_at: datetime
    updated_at: datetime
    category: CategoryResponse | None = None

    model_config = ConfigDict(from_attributes=True)


class TestRuleMatchRequest(BaseModel):
    raw_payee: str = Field(..., max_length=512)
    amount: float | None = None
    account_id: str | None = None


class TestRuleMatchResponse(BaseModel):
    matched: bool
    matched_rule: CategorizationRuleResponse | None = None
    suggested_category_id: str | None = None
    suggested_payee: str | None = None
