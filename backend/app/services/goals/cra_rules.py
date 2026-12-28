import re
from collections import defaultdict
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from decimal import Decimal

from dateutil.relativedelta import relativedelta
from sqlalchemy import func
from sqlalchemy.orm import Session, aliased, selectinload

from app.core import clock
from app.core.category_style import DEFAULT_COLOR
from app.core.money import from_cents
from app.core.visibility import visible_account_ids
from app.models.account import Account, AccountType
from app.models.category import Category, CategoryType
from app.models.household import HouseholdMember
from app.models.investment import InvestmentActivity, InvestmentActivityType
from app.models.transaction import Transaction, TransactionSplit
from app.schemas.goal import (
    CraLimitInfo,
    CraRespInfo,
    CraRrspInfo,
    CraSummaryResponse,
    EmergencyFundCalcResponse,
    EmergencyFundCategoryBreakdown,
)
from app.services.analytics.classification import split_kind_case
from app.services.fx import household_amount_cents, load_rates, unconverted

# Official CRA annual statutory contribution limits
TFSA_ANNUAL_LIMITS = {
    **dict.fromkeys(range(2009, 2013), 5000.0),
    **dict.fromkeys(range(2013, 2015), 5500.0),
    2015: 10000.0,
    **dict.fromkeys(range(2016, 2019), 5500.0),
    **dict.fromkeys(range(2019, 2023), 6000.0),
    2023: 6500.0,
    2024: 7000.0,
    2025: 7000.0,
    2026: 7000.0,
    2027: 7500.0,
}

FHSA_ANNUAL_LIMIT = 8000.0
FHSA_LIFETIME_LIMIT = 40000.0
# Unused FHSA room carries forward, up to one year's worth.
FHSA_MAX_CARRY_FORWARD = 8000.0


def tfsa_limit_for(year: int) -> float:
    """The TFSA dollar limit of ``year``: none before 2009, when it began, and
    the newest published one for years past the table."""
    if year < min(TFSA_ANNUAL_LIMITS):
        return 0.0
    return TFSA_ANNUAL_LIMITS.get(year, TFSA_ANNUAL_LIMITS[max(TFSA_ANNUAL_LIMITS)])


# The most new room a year can add. A person's own limit also depends on their
# earned income and pension, which Folio doesn't know.
RRSP_DOLLAR_LIMITS = {
    2020: 27230.0,
    2021: 27830.0,
    2022: 29210.0,
    2023: 30780.0,
    2024: 31560.0,
    2025: 32490.0,
    2026: 33810.0,
    2027: 35390.0,
    2028: 36390.0,
}

# Per child, across all of their RESPs.
RESP_LIFETIME_LIMIT = 50000.0
# The basic Canada Education Savings Grant: 20% of the year's contributions.
CESG_PERCENT = 20
CESG_ANNUAL_CENTS = 500_00


def rrsp_limit_for(year: int) -> float | None:
    """The RRSP dollar limit of ``year``: unknown before the table starts, the
    newest published one past its end."""
    if year < min(RRSP_DOLLAR_LIMITS):
        return None
    return RRSP_DOLLAR_LIMITS.get(year, RRSP_DOLLAR_LIMITS[max(RRSP_DOLLAR_LIMITS)])


def rrsp_deadline(year: int) -> date:
    """The last day in ``year`` to contribute for the year before: the 60th day,
    moved to Monday when it falls on a weekend."""
    day = date(year, 1, 1) + timedelta(days=59)
    if day.weekday() >= 5:
        day += timedelta(days=7 - day.weekday())
    return day


def rrsp_window(year: int) -> tuple[date, date]:
    """The first and last day whose RRSP contributions count for ``year``."""
    return rrsp_deadline(year) + timedelta(days=1), rrsp_deadline(year + 1)


def rrsp_contribution_year(day: date) -> int:
    """The year whose window holds ``day``."""
    return day.year - 1 if day <= rrsp_deadline(day.year) else day.year


def plan_window(plan: AccountType, year: int) -> tuple[date, date]:
    return rrsp_window(year) if plan == AccountType.RRSP else (date(year, 1, 1), date(year, 12, 31))


def calculate_emergency_fund(
    db: Session,
    months: int = 6,
    lookback_months: int = 6,
    excluded_category_ids: list[str] | None = None,
) -> EmergencyFundCalcResponse:
    """
    Computes household emergency fund target based on trailing actual expenditures.
    Supports hypothetical discretionary exclusions (e.g., removing Dining, Shopping,
    and Travel to model a lean survival emergency fund).

    Counts the last ``lookback_months`` complete months: the one in progress
    would add spending without adding a month to divide by. What is spending
    is decided as on the dashboard (``split_kind_case``), so transfers and
    income are left out; a category refunded more than it cost is too.
    """
    excluded_set = set(excluded_category_ids or [])
    end = clock.now_local_naive().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    kind = split_kind_case().label("kind")

    rows = [
        row
        for row in db.query(
            kind,
            Account.currency.label("currency"),
            TransactionSplit.category_id.label("category_id"),
            Category.name.label("name"),
            Category.color.label("color"),
            func.sum(TransactionSplit.amount_cents).label("total_cents"),
        )
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
        .join(Account, Transaction.account_id == Account.id)
        .outerjoin(Category, TransactionSplit.category_id == Category.id)
        .filter(
            Transaction.transaction_date >= end - relativedelta(months=lookback_months),
            Transaction.transaction_date < end,
        )
        .group_by(kind, Account.currency, TransactionSplit.category_id, Category.name, Category.color)
        .all()
        if row.kind == "EXPENSE"
    ]
    rates = load_rates(db)
    spent_by_category: dict[tuple[str | None, str | None, str | None], int] = defaultdict(int)
    for row in rows:
        # Expenses are negative cents; report them as positive spending.
        spent_by_category[(row.category_id, row.name, row.color)] -= household_amount_cents(
            row.total_cents or 0, row.currency, rates
        )

    categories_breakdown: list[EmergencyFundCategoryBreakdown] = []
    included_cents = 0
    total_spent_cents = 0

    for (cat_id, cat_name, cat_color), spent_cents in spent_by_category.items():
        if spent_cents <= 0:
            continue
        total_spent_cents += spent_cents
        is_excl = (cat_id in excluded_set) if cat_id else False

        if not is_excl:
            included_cents += spent_cents

        spent_dollars = float(from_cents(spent_cents))
        monthly_avg = round(spent_dollars / float(lookback_months), 2)

        categories_breakdown.append(
            EmergencyFundCategoryBreakdown(
                category_id=cat_id or "uncategorized",
                category_name=cat_name or "Uncategorized Expenses",
                category_color=cat_color or DEFAULT_COLOR,
                total_spent=spent_dollars,
                monthly_average=monthly_avg,
                is_excluded=is_excl,
            )
        )

    categories_breakdown.sort(key=lambda c: c.total_spent, reverse=True)

    included_dollars = float(from_cents(included_cents))
    monthly_fixed = round(included_dollars / float(lookback_months), 2)
    suggested = round(monthly_fixed * float(months), 2)
    total_spent_dollars = float(from_cents(total_spent_cents))

    avg_total = round(total_spent_dollars / float(lookback_months), 2) if lookback_months > 0 else 0.0
    return EmergencyFundCalcResponse(
        months=months,
        lookback_months=lookback_months,
        monthly_fixed_expense=monthly_fixed,
        suggested_target=suggested,
        total_spent_in_period=total_spent_dollars,
        categories=categories_breakdown,
        months_selected=months,
        monthly_average_included_expense=monthly_fixed,
        suggested_target_amount=suggested,
        monthly_average_total_expense=avg_total,
        category_breakdown=categories_breakdown,
        excluded_category_ids=list(excluded_set),
        unconverted_currencies=unconverted((row.currency for row in rows), rates),
    )


# How the money that a registered account earns is worded on a statement, for
# rows nobody has categorized yet.
_EARNED_IN_ACCOUNT = re.compile(
    r"\b(div|dividends?|dividendes?|interest|int[ée]r[êe]ts?|distributions?|coupon|drip|reinvest\w*"
    r"|sell|sold|sale|vente|matur\w*|redemption|redeemed|rachat|refund|rebate)\b",
    re.IGNORECASE,
)

# An activity typed in by hand and the statement row for it can be a few days apart.
_SAME_EVENT = timedelta(days=5)


# Government money paid into an RESP, as statements word it: not a contribution.
_GOVERNMENT_GRANT = re.compile(
    r"\b(cesg|scee|clb|bec|qesi|iqee|iqée|bctesg|grants?|subventions?|learning bonds?"
    r"|bons? d(?:['’ ])[ée]tudes?)\b",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class _Contribution:
    account_id: str
    day: date
    cents: int


def contributions(db: Session, account_ids: Collection[str], through: date, *, resp: bool = False) -> list[_Contribution]:
    """Money put into these accounts (one person's, all of one type) up to ``through``.

    An account is tracked by its transactions, by its investment activity, or
    by both, so the same deposit can be recorded twice. Every positive
    transaction is judged once:

    - linked as a transfer from another of ``account_ids``: moving money
      between your own accounts of one type is not a contribution;
    - matched by a CONTRIBUTION activity (same account and amount, a few days
      apart): a contribution, and the activity is not counted again;
    - otherwise the parts left uncategorized or filed as a transfer are, so a
      deposit counts whether or not it was linked or categorized. Dividends,
      interest and other income or expense categories are not, nor is an
      uncategorized row that matches a recorded sale or dividend or is worded
      like one.

    CONTRIBUTION activities with no transaction of their own are added.

    With ``resp``, deposits and activities worded as a government grant are
    left out.
    """
    ids = list(account_ids)
    last_moment = datetime.combine(through + _SAME_EVENT, time.max)
    partner = aliased(Transaction)
    rows = (
        db.query(
            Transaction.id,
            Transaction.account_id,
            Transaction.transaction_date,
            Transaction.raw_payee,
            Transaction.amount_cents,
            partner.account_id.label("from_account_id"),
            TransactionSplit.amount_cents.label("split_cents"),
            TransactionSplit.category_id,
            Category.type.label("category_type"),
        )
        .outerjoin(partner, partner.id == Transaction.transfer_transaction_id)
        .outerjoin(TransactionSplit, TransactionSplit.transaction_id == Transaction.id)
        .outerjoin(Category, TransactionSplit.category_id == Category.id)
        .filter(
            Transaction.account_id.in_(ids),
            Transaction.amount_cents > 0,
            Transaction.transaction_date <= last_moment,
        )
        .order_by(Transaction.transaction_date, Transaction.id)
        .all()
    )
    by_transaction: dict[str, list] = {}
    for row in rows:
        by_transaction.setdefault(row.id, []).append(row)

    # Recorded activity still to be matched with a transaction, oldest first.
    deposits: dict[tuple[str, int], list[date]] = defaultdict(list)
    earnings: dict[tuple[str, int], list[date]] = defaultdict(list)
    grants: dict[tuple[str, int], list[date]] = defaultdict(list)
    for account_id, kind, day, cents, notes in (
        db.query(
            InvestmentActivity.account_id,
            InvestmentActivity.type,
            InvestmentActivity.trade_date,
            InvestmentActivity.amount_cents,
            InvestmentActivity.notes,
        )
        .filter(
            InvestmentActivity.account_id.in_(ids),
            InvestmentActivity.amount_cents > 0,
            InvestmentActivity.trade_date <= through + _SAME_EVENT,
        )
        .order_by(InvestmentActivity.trade_date)
    ):
        if kind == InvestmentActivityType.CONTRIBUTION:
            granted = resp and _GOVERNMENT_GRANT.search(notes or "")
            (grants if granted else deposits)[(account_id, cents)].append(day)
        elif kind in (InvestmentActivityType.DIVIDEND, InvestmentActivityType.SELL):
            earnings[(account_id, cents)].append(day)

    def take(pending: dict[tuple[str, int], list[date]], account_id: str, cents: int, day: date) -> bool:
        days = pending.get((account_id, cents), [])
        match = next((d for d in days if abs(d - day) <= _SAME_EVENT), None)
        if match is None:
            return False
        days.remove(match)
        return True

    found: list[_Contribution] = []
    for splits in by_transaction.values():
        txn = splits[0]
        day = txn.transaction_date.date()
        if resp and (
            take(grants, txn.account_id, txn.amount_cents, day) or _GOVERNMENT_GRANT.search(txn.raw_payee or "")
        ):
            take(deposits, txn.account_id, txn.amount_cents, day)  # the same money, recorded as an activity
            continue
        recorded = take(deposits, txn.account_id, txn.amount_cents, day)
        if txn.from_account_id in ids:
            continue
        if recorded or txn.from_account_id is not None:
            cents = txn.amount_cents
        else:
            earned = take(earnings, txn.account_id, txn.amount_cents, day) or bool(
                _EARNED_IN_ACCOUNT.search(txn.raw_payee or "")
            )
            cents = 0
            for split in splits:
                if split.category_type == CategoryType.TRANSFER or (split.category_type is None and not earned):
                    # A transaction without splits is one uncategorized amount.
                    cents += split.split_cents if split.split_cents is not None else txn.amount_cents
        if cents > 0:
            found.append(_Contribution(txn.account_id, day, cents))
    found += [
        _Contribution(account_id, day, cents)
        for (account_id, cents), days in deposits.items()
        for day in days
    ]
    return [c for c in found if c.day <= through]


def _household_dollars(
    contributions: Collection[_Contribution],
    currency_of: Mapping[str, str | None],
    rates: Mapping[str, Decimal],
) -> float:
    return float(
        from_cents(sum(household_amount_cents(c.cents, currency_of[c.account_id], rates) for c in contributions))
    )


def first_owner(account: Account) -> str | None:
    """Whose room an account uses: registered accounts are individual."""
    owner_ids = account.owner_member_ids
    return owner_ids[0] if owner_ids else None


class ContributionBook:
    """The registered accounts of some plans and what went into them, each
    loaded once however many goals or cards ask."""

    def __init__(self, db: Session, plans: Collection[AccountType], through: date):
        self.db = db
        self.through = through
        self.accounts = (
            db.query(Account).options(selectinload(Account.owners)).filter(Account.type.in_(list(plans))).all()
            if plans
            else []
        )
        self._groups: dict[tuple[AccountType, str | None], list[_Contribution]] = {}

    def of(self, plan: AccountType) -> list[Account]:
        return [a for a in self.accounts if a.type == plan]

    def _group(self, account: Account) -> tuple[AccountType, str | None]:
        # Transfers within a group aren't contributions: one person's accounts
        # of a plan, or any two RESPs.
        return account.type, None if account.type == AccountType.RESP else first_owner(account)

    def cents(self, accounts: Collection[Account], start: date, end: date, rates: Mapping[str, Decimal]) -> int:
        """What went into ``accounts`` from ``start`` to ``end``, in household cents."""
        wanted = {a.id: a.currency for a in accounts}
        total = 0
        for group in {self._group(a) for a in accounts}:
            if group not in self._groups:
                ids = [a.id for a in self.accounts if self._group(a) == group]
                self._groups[group] = contributions(self.db, ids, self.through, resp=group[0] == AccountType.RESP)
            total += sum(
                household_amount_cents(c.cents, wanted[c.account_id], rates)
                for c in self._groups[group]
                if c.account_id in wanted and start <= c.day <= end
            )
        return total


def _resp_summary(
    db: Session,
    year: int,
    member_id: str | None,
    rates: Mapping[str, Decimal],
) -> tuple[list[CraRespInfo], list[str | None]]:
    """Each RESP the person may see, and the currencies of those listed.

    Rows name an account, so others' "totals only" ones are left out even
    where sums would count them.
    """
    visible = visible_account_ids(db)
    accounts = [
        a
        for a in db.query(Account).options(selectinload(Account.owners)).filter(Account.type == AccountType.RESP).all()
        if a.id in visible
    ]
    if not accounts:
        return [], []
    start, end = date(year, 1, 1), date(year, 12, 31)
    lifetime = contributions(db, [a.id for a in accounts], end, resp=True)
    by_account: dict[str, list[_Contribution]] = defaultdict(list)
    for c in lifetime:
        by_account[c.account_id].append(c)
    rows: list[CraRespInfo] = []
    currencies: list[str | None] = []
    for account in sorted(accounts, key=lambda a: (a.name, a.id)):
        if member_id and member_id not in account.owner_member_ids:
            continue
        this_year = [c for c in by_account[account.id] if c.day >= start]
        if not this_year and not account.is_active:
            continue
        cents = sum(household_amount_cents(c.cents, account.currency, rates) for c in this_year)
        total = _household_dollars(by_account[account.id], {account.id: account.currency}, rates)
        currencies.append(account.currency)
        rows.append(
            CraRespInfo(
                account_id=account.id,
                account_name=account.name,
                owner_member_ids=account.owner_member_ids,
                contributed=float(from_cents(cents)),
                lifetime_contributions=total,
                lifetime_limit=RESP_LIFETIME_LIMIT,
                # Not proof of an excess: a family plan has a limit per child.
                exceeds_lifetime_amount=total > RESP_LIFETIME_LIMIT,
                estimated_grant=float(from_cents(min(round(cents * CESG_PERCENT / 100), CESG_ANNUAL_CENTS))),
                more_for_full_grant=float(from_cents(max(0, CESG_ANNUAL_CENTS * 100 // CESG_PERCENT - cents))),
            )
        )
    return rows, currencies


def get_cra_contribution_summary(
    db: Session,
    year: int | None = None,
    member_id: str | None = None,
) -> CraSummaryResponse:
    """
    A year's contributions against CRA statutory limits for TFSA and FHSA accounts,
    with what went into RRSPs (over the CRA's window) and RESPs.

    Room is personal, so each member's is worked out on its own and the
    household figures are the sums over the members who have such an account.

    Folio does not know anyone's carried-forward room. Contributing more than
    the year's amount (``exceeds_annual_amount``) is therefore not proof of an
    over-contribution; ``is_over_limit`` is only set when no carry-forward
    could cover it, which happens with the FHSA alone (its carry-forward and
    lifetime total are capped).
    """
    target_year = year or clock.today().year
    year_start = date(target_year, 1, 1)
    year_end = date(target_year, 12, 31)
    tfsa_annual_limit = tfsa_limit_for(target_year)
    rrsp_year = year or rrsp_contribution_year(clock.today())
    rrsp_start, rrsp_end = rrsp_window(rrsp_year)

    # Closed accounts too: what went into one this year used up room.
    q = (
        db.query(Account)
        .options(selectinload(Account.owners))
        .filter(Account.type.in_([AccountType.TFSA, AccountType.FHSA, AccountType.RRSP]))
    )
    if member_id:
        q = q.filter(Account.owners.any(HouseholdMember.id == member_id))
    registered_accounts = q.all()

    members = {m.id: m for m in db.query(HouseholdMember).all()}
    rates = load_rates(db)
    currency_of = {a.id: a.currency for a in registered_accounts}

    # Group accounts by (account_type, owner). TFSA and FHSA room is personal,
    # so a registered account counts against its first owner.
    grouped: dict[tuple[AccountType, str | None], list[Account]] = {}
    for acc in registered_accounts:
        owner_ids = acc.owner_member_ids
        key = (acc.type, member_id if member_id else (owner_ids[0] if owner_ids else None))
        grouped.setdefault(key, []).append(acc)

    limits_info: list[CraLimitInfo] = []
    rrsp_info: list[CraRrspInfo] = []

    for (acc_type, owner_id), acc_list in grouped.items():
        is_rrsp = acc_type == AccountType.RRSP
        start, end = (rrsp_start, rrsp_end) if is_rrsp else (year_start, year_end)
        lifetime = contributions(db, [a.id for a in acc_list], end)
        this_year = [c for c in lifetime if c.day >= start]
        if not this_year and not any(a.is_active for a in acc_list):
            continue
        ytd_dollars = _household_dollars(this_year, currency_of, rates)
        member_name = members[owner_id].name if owner_id and owner_id in members else "Household"

        if is_rrsp:
            rrsp_info.append(
                CraRrspInfo(
                    owner_member_id=owner_id,
                    owner_member_name=member_name,
                    contributed=ytd_dollars,
                    year=rrsp_year,
                    dollar_limit=rrsp_limit_for(rrsp_year),
                    window_start=rrsp_start,
                    window_end=rrsp_end,
                )
            )
        elif acc_type == AccountType.TFSA:
            limits_info.append(
                CraLimitInfo(
                    account_type="TFSA",
                    annual_limit=tfsa_annual_limit,
                    year_to_date_contributions=ytd_dollars,
                    remaining_annual_room=max(0.0, round(tfsa_annual_limit - ytd_dollars, 2)),
                    exceeds_annual_amount=ytd_dollars > tfsa_annual_limit,
                    is_over_limit=False,
                    notes=f"{target_year} Statutory TFSA annual room: ${tfsa_annual_limit:,.0f} CAD.",
                    owner_member_id=owner_id,
                    owner_member_name=member_name,
                )
            )
        else:
            lifetime_dollars = _household_dollars(lifetime, currency_of, rates)
            remaining = min(FHSA_ANNUAL_LIMIT - ytd_dollars, FHSA_LIFETIME_LIMIT - lifetime_dollars)
            limits_info.append(
                CraLimitInfo(
                    account_type="FHSA",
                    annual_limit=FHSA_ANNUAL_LIMIT,
                    year_to_date_contributions=ytd_dollars,
                    remaining_annual_room=max(0.0, round(remaining, 2)),
                    exceeds_annual_amount=ytd_dollars > FHSA_ANNUAL_LIMIT,
                    is_over_limit=ytd_dollars > FHSA_ANNUAL_LIMIT + FHSA_MAX_CARRY_FORWARD
                    or lifetime_dollars > FHSA_LIFETIME_LIMIT,
                    lifetime_limit=FHSA_LIFETIME_LIMIT,
                    total_lifetime_contributions=lifetime_dollars,
                    notes=f"{target_year} Statutory FHSA annual room: ${FHSA_ANNUAL_LIMIT:,.0f} CAD ($40k lifetime).",
                    owner_member_id=owner_id,
                    owner_member_name=member_name,
                )
            )

    def totals(account_type: str, annual_limit: float) -> tuple[float, float, float]:
        """(contributed, remaining, limit) over everyone with such an account;
        one person's untouched room when nobody has one."""
        rows = [info for info in limits_info if info.account_type == account_type]
        if not rows:
            return 0.0, annual_limit, annual_limit
        return (
            round(sum(info.year_to_date_contributions for info in rows), 2),
            round(sum(info.remaining_annual_room for info in rows), 2),
            annual_limit * len(rows),
        )

    resp_info, resp_currencies = _resp_summary(db, target_year, member_id, rates)

    tfsa_contributed, tfsa_remaining, tfsa_total_limit = totals("TFSA", tfsa_annual_limit)
    fhsa_contributed, fhsa_remaining, fhsa_total_limit = totals("FHSA", FHSA_ANNUAL_LIMIT)

    return CraSummaryResponse(
        year=target_year,
        tax_year=target_year,
        tfsa_annual_limit=tfsa_annual_limit,
        fhsa_annual_limit=FHSA_ANNUAL_LIMIT,
        fhsa_lifetime_limit=FHSA_LIFETIME_LIMIT,
        tfsa_total_limit=tfsa_total_limit,
        fhsa_total_limit=fhsa_total_limit,
        tfsa_contributed=tfsa_contributed,
        tfsa_remaining_room=tfsa_remaining,
        fhsa_contributed=fhsa_contributed,
        fhsa_remaining_room=fhsa_remaining,
        notes=f"{target_year} Canadian Statutory CRA Limits: TFSA ${tfsa_annual_limit:,.0f}/yr; FHSA ${FHSA_ANNUAL_LIMIT:,.0f}/yr.",
        limits=limits_info,
        unconverted_currencies=unconverted([*currency_of.values(), *resp_currencies], rates),
        rrsp_year=rrsp_year,
        rrsp_annual_limit=rrsp_limit_for(rrsp_year),
        rrsp_window_start=rrsp_start,
        rrsp_window_end=rrsp_end,
        rrsp=rrsp_info,
        resp_lifetime_limit=RESP_LIFETIME_LIMIT,
        resp=resp_info,
    )
