"""How the household compares with typical Canadian families ("Where you stand").

Runs in the *totals* scope, like the rest of the dashboard. Net worth and the
debt share are totals and count every account that scope holds. The other rows
are one kind of account each, so they would give away what an account seen only
as a total is, or what it holds: they count accounts seen in detail alone, and
``partial`` says that some were left out.
"""
from collections.abc import Collection, Mapping
from decimal import Decimal
from typing import get_args

from dateutil.relativedelta import relativedelta
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core import clock
from app.core.money import from_cents
from app.core.visibility import visible_account_ids
from app.models.account import Account, AccountType
from app.models.category import Category
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.comparison import (
    AgeGroup,
    ComparisonMeasure,
    ComparisonResponse,
    ComparisonRow,
    FamilyType,
    Region,
    RowKey,
)
from app.services.analytics.engine import MonthlyAverage, average_monthly_cash_flow, net_worth_now
from app.services.comparison import published
from app.services.fx import household_amount_cents, load_rates, unconverted
from app.services.loans.amortization import monthly_periodic_rate

# The account types behind each of the survey's items.
ROW_TYPES: dict[RowKey, frozenset[AccountType]] = {
    "home": frozenset({AccountType.REAL_ESTATE}),
    "mortgage": frozenset({AccountType.MORTGAGE}),
    # The survey's line is "RRSPs, RRIFs, LIRAs and other". An individual
    # pension plan (IPP) is an employer's pension there, not part of it.
    "rrsp": frozenset({AccountType.RRSP, AccountType.RRIF, AccountType.LIRA, AccountType.LIF}),
    "tfsa": frozenset({AccountType.TFSA}),
    "cash": frozenset({AccountType.CHECKING, AccountType.SAVINGS, AccountType.HISA, AccountType.CASH}),
}

MORTGAGE_PRINCIPAL = "mortgage-principal"
MORTGAGE_INTEREST = "mortgage-interest"
VEHICLE_LOAN_SLUGS = ("vehicle-loan-principal", "vehicle-loan-interest")

SAVING_RATE_MONTHS = 12
# A vehicle-loan payment within this many months counts as still paying it.
RECENT_MONTHS = 3

AGE_GROUPS: tuple[AgeGroup, ...] = get_args(AgeGroup)


def _mortgage_interest_cents(mortgages: Collection[Account], rates: Mapping[str, Decimal]) -> int | None:
    """About a month's interest on what is owed now; None when it can't be told."""
    total = 0
    for loan in mortgages:
        term = loan.current_term
        annual_rate = term.interest_rate if term else loan.interest_rate
        if annual_rate is None:
            return None
        compounding = (term.compounding if term else None) or loan.compounding
        owed = max(0, household_amount_cents(loan.current_balance_cents, loan.currency, rates))
        total += round(owed * monthly_periodic_rate(annual_rate, compounding))
    return total if mortgages else None


def _paid_into_cents(
    db: Session, rates: Mapping[str, Decimal], months: int, mortgages: Collection[Account]
) -> int:
    """What arrives on the mortgages' own ledgers in an average month: payments
    recorded on both sides, which cancel out and so aren't in spending."""
    if not mortgages:
        return 0
    end = clock.now_local_naive().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    rows = (
        db.query(Account.currency, func.sum(TransactionSplit.amount_cents))
        .join(Transaction, Transaction.account_id == Account.id)
        .join(TransactionSplit, TransactionSplit.transaction_id == Transaction.id)
        .filter(
            Account.id.in_([a.id for a in mortgages]),
            TransactionSplit.amount_cents > 0,
            Transaction.transaction_date >= end - relativedelta(months=SAVING_RATE_MONTHS),
            Transaction.transaction_date < end,
        )
        .group_by(Account.currency)
        .all()
    )
    return round(sum(household_amount_cents(cents, currency, rates) for currency, cents in rows) / months)


def _saved_in_payments_cents(
    db: Session, rates: Mapping[str, Decimal], average: MonthlyAverage, mortgages: Collection[Account]
) -> int:
    """What to add to an average month's net savings for mortgage payments.

    Repaying principal is saving in the published rate, and spending in Folio.
    Often the whole payment is filed as principal (the default rules can't tell
    the parts apart) or as a transfer to the loan, and its interest is not
    saving. So the interest the loan costs, less what is filed as interest, is
    taken out. When nothing is filed as interest and no loan can tell how much
    it is, no part of the payments counts as saved.

    Only mortgages seen in detail are in ``mortgages``: an estimate from any
    other would reveal its balance.
    """

    def filed_under(slug: str) -> int:
        others = average_monthly_cash_flow(db, rates, SAVING_RATE_MONTHS, exclude_expense_slugs=(slug,))
        return max(0, average.expenses_cents - others.expenses_cents)

    principal = filed_under(MORTGAGE_PRINCIPAL)
    paid = principal + _paid_into_cents(db, rates, average.months, mortgages)
    if not paid:
        return 0
    interest_filed = filed_under(MORTGAGE_INTEREST)
    interest_due = _mortgage_interest_cents(mortgages, rates)
    if interest_due is None:
        return principal if interest_filed else 0
    return principal - min(paid, max(0, interest_due - interest_filed))


def _untracked(db: Session, accounts: Collection[Account]) -> list[str]:
    """A vehicle, or its loan, that the records point to but no account holds."""
    types = {a.type for a in accounts}
    has_loan, has_vehicle = AccountType.VEHICLE_LOAN in types, AccountType.VEHICLE_ASSET in types
    if has_loan and has_vehicle:
        return []
    paying = has_loan or (
        db.query(TransactionSplit.id)
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
        .join(Category, TransactionSplit.category_id == Category.id)
        .filter(
            Category.slug.in_(VEHICLE_LOAN_SLUGS),
            TransactionSplit.amount_cents < 0,
            Transaction.transaction_date >= clock.now_local_naive() - relativedelta(months=RECENT_MONTHS),
        )
        .first()
        is not None
    )
    if not paying:
        return []
    return [name for name, held in (("vehicle", has_vehicle), ("vehicle_loan", has_loan)) if not held]


def get_comparison(db: Session, age_group: AgeGroup, region: Region, family_type: FamilyType) -> ComparisonResponse:
    rates = load_rates(db)
    now = net_worth_now(db, rates)
    in_detail = visible_account_ids(db)
    detailed = [a for a in now.accounts if a.id in in_detail]
    partial = len(detailed) < len(now.accounts)

    yours_cents: dict[RowKey, int] = {"net_worth": now.net_cents}
    for key, types in ROW_TYPES.items():
        yours_cents[key] = sum(
            household_amount_cents(a.current_balance_cents, a.currency, rates) for a in detailed if a.type in types
        )

    typical = published.typical_amounts(region, age_group, family_type)
    rows = [
        ComparisonRow(
            key=key,
            yours=float(from_cents(cents)),
            typical=typical[key].median,
            holders_percentage=typical[key].holders_percentage,
            less_reliable=typical[key].less_reliable,
        )
        for key, cents in yours_cents.items()
    ]

    older = AGE_GROUPS[AGE_GROUPS.index(age_group) + 1 :]
    next_age_group = older[0] if older else None

    debt_share = round(now.liabilities_cents / now.assets_cents * 100, 1) if now.assets_cents > 0 else None

    average = average_monthly_cash_flow(db, rates, SAVING_RATE_MONTHS)
    saving_rate = None
    if average.income_cents > 0:
        mortgages = [a for a in detailed if a.type == AccountType.MORTGAGE]
        saved = average.income_cents - average.expenses_cents
        saved += _saved_in_payments_cents(db, rates, average, mortgages)
        saving_rate = round(saved / average.income_cents * 100, 1)
    cash_months = None
    if average.expenses_cents > 0:
        cash_months = round(max(0, yours_cents["cash"]) / average.expenses_cents, 1)

    typical_debt_share, debt_share_source = published.typical_debt_share(age_group)
    typical_saving_rate, saving_rate_source = published.typical_saving_rate()
    return ComparisonResponse(
        age_group=age_group,
        region=region,
        family_type=family_type,
        source=published.survey_source(),
        rows=rows,
        next_age_group=next_age_group,
        next_typical_net_worth=(
            published.typical_amounts(region, next_age_group, family_type)["net_worth"].median
            if next_age_group
            else None
        ),
        debt_share=ComparisonMeasure(yours=debt_share, typical=typical_debt_share, source=debt_share_source),
        saving_rate=ComparisonMeasure(yours=saving_rate, typical=typical_saving_rate, source=saving_rate_source),
        saving_rate_months=average.months,
        cash_months=cash_months,
        # What is missing can't be told apart from what is only seen as a total.
        untracked=[] if partial else _untracked(db, detailed),
        partial=partial,
        unconverted_currencies=unconverted([*(a.currency for a in now.accounts), *average.currencies], rates),
    )
