from datetime import date, datetime
from pydantic import BaseModel, Field, ConfigDict
from app.models.goal import GoalType


class GoalBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=150)
    type: GoalType = Field(default=GoalType.SAVINGS)
    target_amount: float = Field(..., gt=0, description="Target amount in dollars")
    current_amount: float | None = Field(default=None, description="Starting / manual current amount in dollars")
    target_date: date | None = None
    emergency_fund_months: int | None = Field(default=None, ge=1, le=36)
    excluded_category_ids: list[str] | None = None
    linked_account_id: str | None = None
    owner_member_id: str | None = None
    notes: str | None = None


class GoalCreate(GoalBase):
    pass


class GoalUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=150)
    type: GoalType | None = None
    target_amount: float | None = Field(default=None, gt=0)
    current_amount: float | None = None
    target_date: date | None = None
    emergency_fund_months: int | None = Field(default=None, ge=1, le=36)
    excluded_category_ids: list[str] | None = None
    linked_account_id: str | None = None
    owner_member_id: str | None = None
    notes: str | None = None


class GoalResponse(BaseModel):
    id: str
    name: str
    type: GoalType
    target_amount: float
    current_amount: float | None = None
    effective_current_amount: float
    progress_percentage: float
    # The linked account's currency when it has no exchange rate, so its balance isn't counted.
    unconverted_currency: str | None = None
    target_date: date | None = None
    emergency_fund_months: int | None = None
    excluded_category_ids: list[str] | None = None
    linked_account_id: str | None = None
    owner_member_id: str | None = None
    notes: str | None = None
    # For the contribution goal types: the year counted, its first and last day,
    # whose accounts (None: everyone's), and whether there was any account to
    # count. Without one, the amount typed in is shown.
    tracks_contributions: bool = False
    tracked_year: int | None = None
    tracked_start: date | None = None
    tracked_end: date | None = None
    tracked_member_id: str | None = None
    created_at: datetime
    updated_at: datetime
    # User keys of who added and last changed it (names: bootstrap ``people``).
    created_by: str | None = None
    updated_by: str | None = None

    model_config = ConfigDict(from_attributes=True)


class EmergencyFundCategoryBreakdown(BaseModel):
    category_id: str
    category_name: str
    category_color: str | None = None
    total_spent: float
    monthly_average: float
    is_excluded: bool = False


class EmergencyFundCalcRequest(BaseModel):
    months: int = Field(6, ge=1, le=36)
    lookback_months: int = Field(6, ge=1, le=24)
    excluded_category_ids: list[str] = []


class EmergencyFundCalcResponse(BaseModel):
    months: int
    lookback_months: int
    monthly_fixed_expense: float
    suggested_target: float
    total_spent_in_period: float
    categories: list[EmergencyFundCategoryBreakdown] = []

    # Frontend compatibility aliases
    months_selected: int = 0
    monthly_average_included_expense: float = 0.0
    suggested_target_amount: float = 0.0
    monthly_average_total_expense: float = 0.0
    category_breakdown: list[EmergencyFundCategoryBreakdown] = []
    excluded_category_ids: list[str] = []
    # Currencies with no stored exchange rate: their spending is left out.
    unconverted_currencies: list[str] = []


class CraLimitInfo(BaseModel):
    account_type: str
    annual_limit: float
    year_to_date_contributions: float
    remaining_annual_room: float
    # More than this year's amount went in. Carried-forward room, which Folio
    # doesn't know, may still cover it.
    exceeds_annual_amount: bool = False
    # Over even with the most room anyone could have carried forward.
    is_over_limit: bool
    lifetime_limit: float | None = None
    total_lifetime_contributions: float | None = None
    notes: str
    owner_member_id: str | None = None
    owner_member_name: str | None = None


class CraRrspInfo(BaseModel):
    owner_member_id: str | None = None
    owner_member_name: str | None = None
    year: int
    contributed: float
    # The most new room the year can add for anyone, not this person's room.
    dollar_limit: float | None = None
    window_start: date
    window_end: date


class CraRespInfo(BaseModel):
    account_id: str
    account_name: str
    owner_member_ids: list[str] = []
    contributed: float
    # Only what Folio has recorded: others may contribute for the same child.
    lifetime_contributions: float
    lifetime_limit: float
    exceeds_lifetime_amount: bool = False
    estimated_grant: float
    more_for_full_grant: float


class CraSummaryResponse(BaseModel):
    year: int
    tax_year: int = 2026
    tfsa_annual_limit: float = 7000.0
    fhsa_annual_limit: float = 8000.0
    fhsa_lifetime_limit: float = 40000.0
    # One person's limit times the people with such an account.
    tfsa_total_limit: float = 7000.0
    fhsa_total_limit: float = 8000.0
    tfsa_contributed: float = 0.0
    tfsa_remaining_room: float = 7000.0
    fhsa_contributed: float = 0.0
    fhsa_remaining_room: float = 8000.0
    notes: str = ""
    limits: list[CraLimitInfo] = []
    # Currencies with no stored exchange rate: those contributions are left out.
    unconverted_currencies: list[str] = []
    rrsp_year: int | None = None
    rrsp_annual_limit: float | None = None
    rrsp_window_start: date | None = None
    rrsp_window_end: date | None = None
    rrsp: list[CraRrspInfo] = []
    resp_lifetime_limit: float = 50000.0
    resp: list[CraRespInfo] = []
