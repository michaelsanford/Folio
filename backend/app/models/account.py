import uuid
from datetime import datetime, timezone
import enum
from sqlalchemy import Column, String, Float, Integer, Boolean, Date, DateTime, Enum, ForeignKey, Index, Table
from sqlalchemy.orm import relationship
from app.core.database import Base
from app.models.attribution import AttributedMixin
from app.core.config import settings
from app.models.money_fields import with_money


class AccountVisibility(str, enum.Enum):
    """Who may see an account (core/visibility.py). NULL in the database is HOUSEHOLD."""

    HOUSEHOLD = "HOUSEHOLD"  # everyone sees it and its transactions
    TOTALS = "TOTALS"  # others count it in household totals, without details
    PRIVATE = "PRIVATE"  # only its owners know it exists


# Which household members own an account (one or more; none is allowed).
account_owners = Table(
    "account_owners",
    Base.metadata,
    Column("account_id", String(36), ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True),
    Column("member_id", String(36), ForeignKey("household_members.id", ondelete="CASCADE"), primary_key=True),
    Index("ix_account_owners_member_id", "member_id"),
)


class LoanCompounding(str, enum.Enum):
    """How often interest is compounded on a loan.

    Canadian fixed-rate mortgages are compounded semi-annually, not in advance
    (Interest Act, s.6); US mortgages compound monthly. Using the US convention
    for a Canadian mortgage overstates interest by thousands over the term.
    """

    MONTHLY = "MONTHLY"
    SEMI_ANNUAL = "SEMI_ANNUAL"


class PaymentFrequency(str, enum.Enum):
    """How often a term loan's regular payment is made.

    The customary Canadian mortgage cadences. Regular (non-accelerated)
    frequencies spread the same amortization over more, smaller payments.
    Accelerated ones pay half (bi-weekly) or a quarter (weekly) of the monthly
    payment, which over a year adds up to one extra monthly payment and pays
    the loan off years early.
    """

    MONTHLY = "MONTHLY"  # 12 a year
    SEMI_MONTHLY = "SEMI_MONTHLY"  # 24 a year, twice a month
    BIWEEKLY = "BIWEEKLY"  # 26 a year, every second week
    ACCELERATED_BIWEEKLY = "ACCELERATED_BIWEEKLY"  # 26 a year, each half the monthly payment
    WEEKLY = "WEEKLY"  # 52 a year
    ACCELERATED_WEEKLY = "ACCELERATED_WEEKLY"  # 52 a year, each a quarter of the monthly payment


class AccountType(str, enum.Enum):
    # Banking / Cash
    CHECKING = "CHECKING"
    SAVINGS = "SAVINGS"
    HISA = "HISA"
    CASH = "CASH"

    # Registered Accounts (Canada)
    TFSA = "TFSA"
    RRSP = "RRSP"
    FHSA = "FHSA"
    RESP = "RESP"
    RDSP = "RDSP"
    RRIF = "RRIF"
    LIRA = "LIRA"
    LIF = "LIF"
    IPP = "IPP"

    # Non-Registered Investments
    INVESTMENT = "INVESTMENT"
    NON_REGISTERED = "NON_REGISTERED"
    CRYPTO = "CRYPTO"

    # Credit & Debt / Liabilities
    CREDIT_CARD = "CREDIT_CARD"
    LINE_OF_CREDIT = "LINE_OF_CREDIT"
    MORTGAGE = "MORTGAGE"
    VEHICLE_LOAN = "VEHICLE_LOAN"
    STUDENT_LOAN = "STUDENT_LOAN"
    PERSONAL_LOAN = "PERSONAL_LOAN"
    OTHER_LIABILITY = "OTHER_LIABILITY"

    # Real & Other Assets
    REAL_ESTATE = "REAL_ESTATE"
    VEHICLE_ASSET = "VEHICLE_ASSET"
    OTHER_ASSET = "OTHER_ASSET"


INVESTMENT_ACCOUNT_TYPES = {
    AccountType.INVESTMENT,
    AccountType.TFSA,
    AccountType.RRSP,
    AccountType.FHSA,
    AccountType.RESP,
    AccountType.RDSP,
    AccountType.RRIF,
    AccountType.LIRA,
    AccountType.LIF,
    AccountType.IPP,
    AccountType.NON_REGISTERED,
    AccountType.CRYPTO,
}

# Revolving credit has no maturity or original principal; its balance moves up
# and down and the lender only requires a minimum payment.
REVOLVING_TYPES = frozenset({AccountType.LINE_OF_CREDIT})

# Paid off by a schedule: they can have terms and prepayments.
TERM_LOAN_TYPES = frozenset({
    AccountType.MORTGAGE,
    AccountType.VEHICLE_LOAN,
    AccountType.STUDENT_LOAN,
    AccountType.PERSONAL_LOAN,
    AccountType.OTHER_LIABILITY,
})

# Worth what the person says; past values are ``AccountValuation`` rows.
VALUED_BY_HAND_TYPES = frozenset({
    AccountType.REAL_ESTATE,
    AccountType.VEHICLE_ASSET,
    AccountType.OTHER_ASSET,
})

# Money owed rather than owned.
LIABILITY_TYPES = frozenset({
    AccountType.CREDIT_CARD,
    AccountType.LINE_OF_CREDIT,
    AccountType.MORTGAGE,
    AccountType.VEHICLE_LOAN,
    AccountType.STUDENT_LOAN,
    AccountType.PERSONAL_LOAN,
    AccountType.OTHER_LIABILITY,
})


def balance_from_ledger_cents(account_type: "AccountType", ledger_sum_cents: int) -> int:
    """An account's balance from the sum of its transactions.

    Transactions keep cash-flow signs on every account: a card purchase is
    negative (spending) and a payment to the card is positive. A liability's
    balance, though, is the amount owed, positive while money is owed, so its
    ledger sum is negated. An overpaid card therefore shows a negative balance
    (a credit).
    """
    return -ledger_sum_cents if account_type in LIABILITY_TYPES else ledger_sum_cents


def ledger_from_balance_cents(account_type: "AccountType", balance_cents: int) -> int:
    """The inverse of ``balance_from_ledger_cents``: a balance in ledger sign."""
    return balance_from_ledger_cents(account_type, balance_cents)


@with_money(
    current_balance=False,
    credit_limit=True,
    loan_original_principal=True,
    monthly_payment=True,
    escrow_payment=True,
)
class Account(AttributedMixin, Base):
    __tablename__ = "accounts"

    id = Column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String(100), nullable=False)
    type = Column(Enum(AccountType, native_enum=False), nullable=False)
    institution = Column(String(100), nullable=True)
    account_number_mask = Column(String(20), nullable=True)
    icon = Column(String(50), nullable=True)
    color = Column(String(20), nullable=True)
    currency = Column(String(3), nullable=False, default=settings.DEFAULT_CURRENCY)
    current_balance_cents = Column(Integer, nullable=False, default=0)
    # The balance the person entered, as of the end of ``balance_anchor_date``,
    # in ledger sign (see ``balance_from_ledger_cents``). The balance is this
    # plus every transaction dated after that day, so importing part of an
    # account's history doesn't leave it at the sum of those rows. NULL: no
    # anchor, the balance is the sum of all transactions.
    balance_anchor_cents = Column(Integer, nullable=True)
    balance_anchor_date = Column(Date, nullable=True)
    
    # Credit Card specific
    credit_limit_cents = Column(Integer, nullable=True)
    
    # Loan / Mortgage specific
    interest_rate = Column(Float, nullable=True)  # Annual percentage rate, e.g. 6.5
    loan_origination_date = Column(DateTime, nullable=True)
    loan_term_months = Column(Integer, nullable=True)
    loan_original_principal_cents = Column(Integer, nullable=True)
    # The regular principal + interest payment, per payment at
    # ``payment_frequency`` (the name predates frequencies, when every loan
    # was paid monthly). NULL or 0: computed from principal, rate and term.
    monthly_payment_cents = Column(Integer, nullable=True)
    escrow_payment_cents = Column(Integer, nullable=True)  # Property tax + insurance portion, per payment
    # PaymentFrequency of a term loan's payments; NULL means MONTHLY.
    payment_frequency = Column(Enum(PaymentFrequency, native_enum=False), nullable=True)
    # Revolving lines only: minimum payment as a percentage of the outstanding
    # balance. NULL means the minimum is interest-only.
    minimum_payment_percent = Column(Float, nullable=True)
    compounding = Column(
        Enum(LoanCompounding, native_enum=False), nullable=False, default=LoanCompounding.MONTHLY
    )
    
    # AccountVisibility value; NULL means HOUSEHOLD.
    visibility = Column(String(16), nullable=True)
    is_active = Column(Boolean, nullable=False, default=True)
    # The day it was closed: net worth still counts it in the months before.
    # NULL while open, and on accounts made inactive before 0014.
    closed_on = Column(Date, nullable=True)
    # Credit cards: the day of the month the payment is due (1-31). NULL: unknown.
    payment_due_day = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at = Column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)

    # Relationships
    owners = relationship(
        "HouseholdMember", secondary=account_owners, back_populates="accounts", order_by="HouseholdMember.name"
    )
    transactions = relationship("Transaction", back_populates="account", cascade="all, delete-orphan")
    statement_files = relationship("StatementFile", back_populates="account", passive_deletes=True)
    balance_snapshots = relationship("AccountBalanceSnapshot", back_populates="account", cascade="all, delete-orphan")
    holdings = relationship("Holding", back_populates="account", cascade="all, delete-orphan")
    investment_activities = relationship("InvestmentActivity", back_populates="account", cascade="all, delete-orphan")
    terms = relationship(
        "LoanTerm",
        back_populates="account",
        order_by="LoanTerm.start_date.asc()",
        cascade="all, delete-orphan",
    )
    prepayments = relationship(
        "LoanPrepayment",
        back_populates="account",
        order_by="LoanPrepayment.effective_date.asc()",
        cascade="all, delete-orphan",
    )

    @property
    def current_term(self):
        return self.terms[-1] if self.terms else None

    @property
    def owner_member_ids(self) -> list[str]:
        return [m.id for m in self.owners]

    @property
    def owner_names(self) -> list[str]:
        return [m.name for m in self.owners]

    @property
    def effective_visibility(self) -> AccountVisibility:
        try:
            return AccountVisibility(self.visibility) if self.visibility else AccountVisibility.HOUSEHOLD
        except ValueError:
            return AccountVisibility.PRIVATE
