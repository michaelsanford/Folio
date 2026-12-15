from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.account import LoanCompounding, PaymentFrequency
from app.models.loan_term import PrepaymentType


class LoanTermBase(BaseModel):
    start_date: date | None = None
    balance_as_of_date: date
    balance_as_of: float = Field(..., ge=0)
    next_payment_date: date | None = None
    interest_rate: float = Field(..., ge=0, le=100)
    compounding: LoanCompounding | None = None
    payment_frequency: PaymentFrequency = PaymentFrequency.MONTHLY
    payment: float | None = Field(None, gt=0)
    escrow: float | None = Field(None, ge=0)
    term_months: int = Field(..., ge=1, le=480)
    amortization_months: int | None = Field(None, ge=1, le=480)

    @field_validator("payment_frequency", mode="before")
    @classmethod
    def _default_frequency(cls, value):
        return value or PaymentFrequency.MONTHLY


class LoanTermCreate(LoanTermBase):
    update_account_balance: bool = False

    @model_validator(mode="after")
    def _validate_term(self):
        if self.start_date is None:
            self.start_date = self.balance_as_of_date
        if self.balance_as_of_date < self.start_date:
            raise ValueError("balance_as_of_date cannot be before start_date")
        if self.balance_as_of > 0 and self.payment is None and self.amortization_months is None:
            raise ValueError("Provide either payment or amortization_months")
        return self


class LoanTermUpdate(BaseModel):
    start_date: date | None = None
    balance_as_of_date: date | None = None
    balance_as_of: float | None = Field(None, ge=0)
    next_payment_date: date | None = None
    interest_rate: float | None = Field(None, ge=0, le=100)
    compounding: LoanCompounding | None = None
    payment_frequency: PaymentFrequency | None = None
    payment: float | None = Field(None, gt=0)
    escrow: float | None = Field(None, ge=0)
    term_months: int | None = Field(None, ge=1, le=480)
    amortization_months: int | None = Field(None, ge=1, le=480)
    update_account_balance: bool = False


class LoanTermResponse(BaseModel):
    id: str
    account_id: str
    start_date: date
    balance_as_of_date: date
    balance_as_of: float
    next_payment_date: date | None = None
    interest_rate: float
    compounding: LoanCompounding | None = None
    payment_frequency: PaymentFrequency = PaymentFrequency.MONTHLY
    payment: float | None = None
    escrow: float | None = None
    term_months: int
    amortization_months: int | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    created_by: str | None = None
    updated_by: str | None = None

    model_config = ConfigDict(from_attributes=True)

    @field_validator("payment_frequency", mode="before")
    @classmethod
    def _default_frequency(cls, value):
        return value or PaymentFrequency.MONTHLY


class LoanRenewalDraft(BaseModel):
    start_date: date
    balance_as_of_date: date
    balance_as_of: float
    next_payment_date: date | None = None
    interest_rate: float
    compounding: LoanCompounding
    payment_frequency: PaymentFrequency
    payment: float | None = None
    escrow: float | None = None
    term_months: int
    amortization_months: int | None = None


class LoanTermSummary(BaseModel):
    id: str
    start_date: str
    maturity_date: str
    balance_as_of_date: str
    balance_as_of: float
    interest_rate: float
    compounding: str
    payment_frequency: str
    payment: float
    escrow: float
    term_months: int
    amortization_months: int | None = None
    interest_in_term: float


class LoanPrepaymentCreate(BaseModel):
    type: PrepaymentType
    amount: float = Field(..., gt=0)
    effective_date: date
    end_date: date | None = None
    note: str | None = Field(None, max_length=200)

    @model_validator(mode="after")
    def _validate_dates(self):
        if self.type == PrepaymentType.LUMP_SUM:
            self.end_date = None
        elif self.end_date is not None and self.end_date < self.effective_date:
            raise ValueError("end_date cannot be before effective_date")
        return self


class LoanPrepaymentUpdate(BaseModel):
    type: PrepaymentType | None = None
    amount: float | None = Field(None, gt=0)
    effective_date: date | None = None
    end_date: date | None = None
    note: str | None = Field(None, max_length=200)


class LoanPrepaymentResponse(BaseModel):
    id: str
    account_id: str
    type: PrepaymentType
    amount: float
    effective_date: date
    end_date: date | None = None
    note: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None
    created_by: str | None = None
    updated_by: str | None = None

    model_config = ConfigDict(from_attributes=True)


class AmortizationScheduleRow(BaseModel):
    period: int
    payment_date: str
    payment: float
    principal: float
    interest: float
    escrow: float
    total_payment: float
    remaining_balance: float
    row_type: Literal["PAYMENT", "LUMP_SUM"] = "PAYMENT"
    extra_principal: float = 0.0
    term_id: str | None = None
    note: str | None = None


class AmortizationScheduleResponse(BaseModel):
    account_id: str
    account_name: str
    original_principal: float | None
    current_balance: float
    interest_rate: float
    compounding: str = "MONTHLY"
    loan_term_months: int | None
    # Principal + interest per payment, at ``payment_frequency``.
    payment: float
    payment_frequency: str = "MONTHLY"
    payments_per_year: int = 12
    # ``payment`` as a monthly figure (payment x payments_per_year / 12), for budgets.
    monthly_payment: float
    # Escrow per payment.
    escrow_payment: float
    total_interest: float
    total_cost: float
    payoff_date: str | None
    schedule: list[AmortizationScheduleRow]
    # Revolving lines project the minimum payment instead of amortizing to zero.
    is_revolving: bool = False
    minimum_payment_percent: float | None = None
    # Today-first & checkpoint provenance
    today_balance: float | None = None
    balance_as_of_date: str | None = None
    balance_as_of: float | None = None
    term_start_date: str | None = None
    term_maturity_date: str | None = None
    remaining_interest: float = 0.0
    remaining_payments: int = 0
    total_prepayments: float = 0.0
    baseline_payoff_date: str | None = None
    interest_saved_by_prepayments: float = 0.0
    months_saved_by_prepayments: int = 0
    negative_amortization: bool = False
    terms: list[LoanTermSummary] = []
    prepayments: list[LoanPrepaymentResponse] = []


class LoanSplitSuggestion(BaseModel):
    principal_amount: float
    interest_amount: float
    escrow_amount: float
    principal_category_id: str | None = None
    interest_category_id: str | None = None
    escrow_category_id: str | None = None


class LoanPaymentEstimate(BaseModel):
    """A loan's regular payment and first period's interest, before it is saved."""

    # Principal + interest per payment at ``payment_frequency``; None without an amortization.
    payment: float | None = None
    # Interest charged on the principal over the first payment period.
    first_period_interest: float
    payments_per_year: int
