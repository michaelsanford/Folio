from datetime import date

from pydantic import BaseModel, Field

from app.services.ledger.search import MAX_CENTS


class ReconcileRow(BaseModel):
    id: str
    date: date
    payee: str
    raw_payee: str
    # Money in is positive, money out negative, on cards too.
    amount: float
    # In a closed year: it counts when ticked, but isn't changed.
    locked: bool


class ReconcileSummary(BaseModel):
    id: str
    statement_date: date
    statement_balance: float
    transaction_count: int


class ReconcileSheet(BaseModel):
    account_id: str
    statement_date: date
    since: date
    has_earlier: bool
    # The way the account shows it: owed is positive on a card.
    ledger_balance: float
    direction: int
    currency: str
    rows: list[ReconcileRow]
    last: ReconcileSummary | None


class ReconcileInput(BaseModel):
    statement_date: date
    statement_balance: float = Field(..., ge=-MAX_CENTS / 100, le=MAX_CENTS / 100, allow_inf_nan=False)
    since: date
    # The rows on the statement. One sheet lists at most 1,000.
    transaction_ids: list[str] = Field(..., max_length=2000)
