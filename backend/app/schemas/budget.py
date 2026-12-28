from datetime import datetime
from pydantic import BaseModel, Field, ConfigDict
from app.schemas.category import CategoryResponse


class BudgetItemBase(BaseModel):
    category_id: str
    planned_amount: float = 0.0


class BudgetItemCreate(BudgetItemBase):
    pass


class BudgetItemUpdate(BaseModel):
    planned_amount: float


class BudgetItemResponse(BudgetItemBase):
    id: str
    budget_id: str
    actual_amount: float = 0.0
    rollover_amount: float = 0.0
    available_amount: float = 0.0
    remaining_amount: float = 0.0
    category: CategoryResponse | None = None

    model_config = ConfigDict(from_attributes=True)


class BudgetBase(BaseModel):
    year: int = Field(..., ge=2000, le=2100)
    month: int = Field(..., ge=1, le=12)
    total_income_target: float = 0.0
    total_expense_target: float = 0.0
    notes: str | None = None


class BudgetCreate(BudgetBase):
    items: list[BudgetItemCreate] | None = None


class BudgetUpdate(BaseModel):
    total_income_target: float | None = None
    total_expense_target: float | None = None
    notes: str | None = None
    items: list[BudgetItemCreate] | None = None


class BudgetResponse(BudgetBase):
    id: str
    created_at: datetime
    updated_at: datetime
    items: list[BudgetItemResponse] = []
    total_actual_income: float = 0.0
    total_actual_expense: float = 0.0
    # Set when the month is unsaved and shows an earlier saved month's targets.
    carried_from_year: int | None = None
    carried_from_month: int | None = None
    # Currencies with no stored exchange rate: their amounts are left out of the actuals.
    unconverted_currencies: list[str] = []

    model_config = ConfigDict(from_attributes=True)


class CashFlowForecastPoint(BaseModel):
    date: str
    projected_balance: float
    daily_net: float = 0.0
    notes: list[str] = []


class CashFlowForecastEvent(BaseModel):
    """A dated payment or payday inside the forecast window."""

    date: str
    description: str
    amount: float  # always positive; event_type says which way the cash moves
    event_type: str  # INCOME, MORTGAGE, LOAN, BILL or CARD
    account_name: str | None = None


class CashFlowForecastResponse(BaseModel):
    start_date: str
    end_date: str
    days: int
    starting_balance: float
    lowest_projected_balance: float
    lowest_balance_date: str
    is_overdraft_risk: bool
    points: list[CashFlowForecastPoint]
    events: list[CashFlowForecastEvent] = []
    # Currencies with no stored exchange rate: those amounts are left out.
    unconverted_currencies: list[str] = []
    # Complete months behind the estimated pay and everyday spending; 0 when
    # there is no complete month yet and neither is estimated.
    averaged_months: int = 0
    # Names of loans whose payments could not be computed and are missing here.
    loans_not_included: list[str] = []
    # The paycheque used, and whether it is an estimate from past months.
    pay_amount: float = 0.0
    pay_is_estimate: bool = False
    next_pay_date: str | None = None
    # Everyday spending taken off each day, without the bills and loans listed.
    daily_spending: float = 0.0
    # Cards with a balance but no payment due day: paid at the month's end here.
    cards_without_due_day: list[str] = []
