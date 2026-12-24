from datetime import datetime

from pydantic import BaseModel, Field
from app.services.categorization.engine import ClassificationTier

# Free text that is run through user-authored patterns and keyword matching on
# every request; bank payee/memo fields are far shorter than this.
MAX_CLASSIFICATION_TEXT_LENGTH = 512


class ClassificationEvaluateRequest(BaseModel):
    raw_payee: str = Field(..., max_length=MAX_CLASSIFICATION_TEXT_LENGTH, description="Raw payee string from transaction description")
    notes: str | None = Field(None, max_length=MAX_CLASSIFICATION_TEXT_LENGTH, description="Optional transaction memo/notes (e.g. Description 2)")
    amount: float | None = Field(None, description="Transaction amount")
    account_id: str | None = Field(None, max_length=64, description="Optional account ID")
    account_type: str | None = Field(None, max_length=64, description="Optional account type (e.g. CHECKING, CREDIT_CARD, MORTGAGE)")
    enable_bedrock: bool = Field(False, description="Whether to fall back to the AI model for ambiguous items")
    min_confidence: float = Field(0.70, description="Minimum confidence threshold (0.0 to 1.0)")


class ClassificationEvaluateResponse(BaseModel):
    matched: bool
    category_id: str | None = None
    category_name: str | None = None
    category_color: str | None = None
    normalized_payee: str
    confidence: float
    tier: ClassificationTier
    reason: str
    rule_id: str | None = None


class BatchClassificationRequest(BaseModel):
    transactions: list[ClassificationEvaluateRequest] = Field(..., max_length=1000)
    enable_bedrock: bool = Field(False, description="Whether to fall back to the AI model for ambiguous items")
    min_confidence: float = Field(0.70, description="Minimum confidence threshold (0.0 to 1.0)")


class BatchClassificationResponse(BaseModel):
    results: list[ClassificationEvaluateResponse]
    total: int
    matched_count: int
    tier_counts: dict[str, int]


class AutoClassifyUncategorizedRequest(BaseModel):
    threshold: float = Field(0.70, description="Minimum confidence threshold for auto-classification")
    enable_bedrock: bool = Field(False, description="Whether to fall back to the AI model for ambiguous items")
    account_id: str | None = Field(None, max_length=64, description="Optional account ID filter")
    dry_run: bool = Field(False, description="If true, returns results without committing changes to the database")


class ProposedClassification(BaseModel):
    transaction_id: str
    transaction_date: datetime
    raw_payee: str
    amount: float
    category_id: str
    category_name: str | None = None
    confidence: float
    tier: ClassificationTier
    reason: str


# Most proposals a dry run lists; the counts always cover every transaction.
MAX_PROPOSALS = 200


class AutoClassifyUncategorizedResponse(BaseModel):
    total_uncategorized: int
    classified_count: int
    tier_counts: dict[str, int]
    dry_run: bool = False
    # Dry runs only: what would be assigned, least certain first.
    proposals: list[ProposedClassification] = []
    proposals_truncated: bool = False


class ClassificationStatusResponse(BaseModel):
    bedrock_enabled: bool
    bedrock_model_id: str
    bedrock_region: str
    total_rules: int
    historical_learned_count: int
