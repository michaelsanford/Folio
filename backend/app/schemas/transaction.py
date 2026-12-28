from datetime import datetime
from pydantic import BaseModel, Field, ConfigDict
from app.core.config import settings
from app.models.transaction import TransactionStatus
from app.schemas.category import CategoryResponse
from app.schemas.tag import TagChip

MAX_TAGS = 20


class TransactionSplitBase(BaseModel):
    category_id: str | None = None
    amount: float
    memo: str | None = None


class TransactionSplitCreate(TransactionSplitBase):
    pass


class TransactionSplitResponse(TransactionSplitBase):
    id: str
    transaction_id: str
    category: CategoryResponse | None = None

    model_config = ConfigDict(from_attributes=True)


class TransactionBase(BaseModel):
    account_id: str
    transaction_date: datetime
    posted_date: datetime | None = None
    raw_payee: str = Field(..., min_length=1, max_length=255)
    normalized_payee: str | None = None
    amount: float  # Negative for debit/expense, Positive for credit/income
    currency: str = settings.DEFAULT_CURRENCY
    status: TransactionStatus = TransactionStatus.CLEARED
    notes: str | None = None
    assigned_member_id: str | None = None


class TransactionCreate(TransactionBase):
    # Must add up to ``amount``; leave out (or send []) for one uncategorized split.
    splits: list[TransactionSplitCreate] | None = None
    tag_ids: list[str] | None = Field(None, max_length=MAX_TAGS)


class TransactionUpdate(BaseModel):
    account_id: str | None = None
    transaction_date: datetime | None = None
    posted_date: datetime | None = None
    raw_payee: str | None = None
    normalized_payee: str | None = None
    amount: float | None = None
    currency: str | None = None
    status: TransactionStatus | None = None
    notes: str | None = None
    assigned_member_id: str | None = None
    # Replaces every split; must add up to the (new) amount. [] leaves one
    # uncategorized split. Left out while the amount changes, a single split
    # follows the new amount. Transfers are paired with POST /link-transfer.
    splits: list[TransactionSplitCreate] | None = None
    # Replaces every tag; [] removes them. Left out (or null), they stay.
    tag_ids: list[str] | None = Field(None, max_length=MAX_TAGS)
    # Needed to change the amount, date or account of a reconciled transaction,
    # which then stops being reconciled.
    confirm_reconciled: bool = False


class TransactionResponse(TransactionBase):
    id: str
    import_hash: str | None = None
    transfer_transaction_id: str | None = None
    statement_file_id: str | None = None
    created_at: datetime
    updated_at: datetime
    # User keys of who added and last changed it (names: bootstrap ``people``).
    created_by: str | None = None
    updated_by: str | None = None
    splits: list[TransactionSplitResponse] = []
    tags: list[TagChip] = []
    receipt_count: int = 0

    model_config = ConfigDict(from_attributes=True)


class TransactionListResponse(BaseModel):
    total: int
    items: list[TransactionResponse]
    page: int
    page_size: int


class BatchCategorizeRequest(BaseModel):
    transaction_ids: list[str]
    # At least one of a category, tags to add or tags to remove.
    category_id: str | None = None
    add_tag_ids: list[str] = Field(default_factory=list, max_length=MAX_TAGS)
    remove_tag_ids: list[str] = Field(default_factory=list, max_length=MAX_TAGS)
    normalized_payee: str | None = Field(None, max_length=255)
    create_rule: bool = False
    rule_pattern: str | None = None


class TransferLinkRequest(BaseModel):
    source_transaction_id: str
    target_transaction_id: str
