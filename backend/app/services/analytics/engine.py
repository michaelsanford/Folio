from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from decimal import Decimal

from dateutil.relativedelta import relativedelta
from sqlalchemy import func, literal
from sqlalchemy.orm import Session
from app.core import clock
from app.models.account import LIABILITY_TYPES, Account, AccountType
from app.models.transaction import Transaction, TransactionSplit
from app.models.category import Category
from app.core.money import from_cents
from app.core.visibility import is_restricted, visible_account_ids
from app.services.fx import household_amount_cents, load_rates, unconverted
from app.services.analytics.classification import split_kind_case
from app.services.snapshots.net_worth import net_worth_series
from app.core.category_style import DEFAULT_COLOR, DEFAULT_ICON
from app.schemas.analytics import (
    NetWorthChange,
    NetWorthPoint,
    CategorySpendPoint,
    CashFlowSummary,
    PreviousCashFlow,
    SankeyNode,
    SankeyLink,
    SankeyData,
    DashboardAnalyticsResponse,
)

ASSET_TYPES = {
    AccountType.CHECKING,
    AccountType.SAVINGS,
    AccountType.HISA,
    AccountType.CASH,
    AccountType.TFSA,
    AccountType.RRSP,
    AccountType.FHSA,
    AccountType.RESP,
    AccountType.RDSP,
    AccountType.RRIF,
    AccountType.LIRA,
    AccountType.LIF,
    AccountType.IPP,
    AccountType.INVESTMENT,
    AccountType.NON_REGISTERED,
    AccountType.CRYPTO,
    AccountType.REAL_ESTATE,
    AccountType.VEHICLE_ASSET,
    AccountType.OTHER_ASSET,
}



@dataclass(frozen=True)
class MonthlyAverage:
    """Average income and spending per month, over ``months`` complete months."""

    income_cents: int
    expenses_cents: int
    months: int
    currencies: frozenset[str]


def average_monthly_cash_flow(
    db: Session,
    rates: Mapping[str, Decimal],
    months: int = 3,
    *,
    exclude_account_ids: Collection[str] = (),
    exclude_expense_slugs: Collection[str] = (),
    exclude_expense_ids: Collection[str] = (),
) -> MonthlyAverage:
    """What a typical month brings in and costs, transfers excluded.

    Looks at the last ``months`` complete calendar months, never the one in
    progress (its totals only grow until it ends). A month with no income and
    no spending recorded is one nobody imported, not a free one, so it is left
    out of the average; with no month at all, everything is zero and
    ``months`` is 0.

    Spending in the categories ``exclude_expense_slugs``, and by the transactions
    ``exclude_expense_ids``, is not counted. Their months still are: a month in
    which only bills were paid is a month, not a gap.
    """
    end = clock.now_local_naive().replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    kind = split_kind_case().label("kind")
    month = func.to_char(Transaction.transaction_date, "YYYY-MM").label("month")
    left_out = (
        Transaction.id.in_(list(exclude_expense_ids)) if exclude_expense_ids else literal(False)
    ).label("left_out")
    query = (
        db.query(
            kind,
            month,
            left_out,
            Account.currency.label("currency"),
            Category.slug.label("slug"),
            func.sum(TransactionSplit.amount_cents).label("total_cents"),
        )
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
        .join(Account, Transaction.account_id == Account.id)
        .outerjoin(Category, TransactionSplit.category_id == Category.id)
        .filter(
            Transaction.transaction_date >= end - relativedelta(months=months),
            Transaction.transaction_date < end,
        )
    )
    if exclude_account_ids:
        query = query.filter(Transaction.account_id.notin_(list(exclude_account_ids)))
    rows = [
        row
        for row in query.group_by(kind, month, left_out, Account.currency, Category.slug).all()
        if row.kind != "TRANSFER"
    ]
    counted = len({row.month for row in rows})
    income_cents = 0
    expenses_cents = 0
    for row in rows:
        total = household_amount_cents(row.total_cents or 0, row.currency, rates)
        if row.kind == "INCOME":
            income_cents += total
        elif not row.left_out and row.slug not in exclude_expense_slugs:
            expenses_cents += -total
    return MonthlyAverage(
        income_cents=round(income_cents / counted) if counted else 0,
        expenses_cents=round(expenses_cents / counted) if counted else 0,
        months=counted,
        currencies=frozenset(row.currency for row in rows),
    )


@dataclass(frozen=True)
class NetWorthNow:
    """What the household owns and owes today, in the household currency."""

    # The active accounts counted, including those left out for want of a rate.
    accounts: list[Account]
    assets_cents: int
    liabilities_cents: int

    @property
    def net_cents(self) -> int:
        return self.assets_cents - self.liabilities_cents


def net_worth_now(
    db: Session, rates: Mapping[str, Decimal], exclude_account_ids: Collection[str] = ()
) -> NetWorthNow:
    """The dashboard's net worth, over the accounts the current visibility scope holds."""
    accounts = [
        a
        for a in db.query(Account).filter(Account.is_active.is_(True)).all()
        if a.id not in exclude_account_ids
    ]

    def total(types: Collection[AccountType]) -> int:
        return sum(
            household_amount_cents(a.current_balance_cents, a.currency, rates) for a in accounts if a.type in types
        )

    return NetWorthNow(accounts, total(ASSET_TYPES), total(LIABILITY_TYPES))


def _cash_flow_rows(db: Session, start: datetime, end: datetime, excluded: Collection[str]) -> list:
    """The splits from ``start`` up to, not including, ``end``, summed by kind,
    currency and category."""
    # Aggregate in SQL rather than loading every split for the period into Python.
    kind = split_kind_case().label("kind")
    return (
        db.query(
            kind,
            Account.currency.label("currency"),
            TransactionSplit.category_id.label("category_id"),
            Category.name.label("category_name"),
            Category.color.label("category_color"),
            Category.icon.label("category_icon"),
            func.sum(TransactionSplit.amount_cents).label("total_cents"),
            # Gross volume: the two halves of a transfer net to zero, so the
            # signed sum cannot measure how much moved.
            func.sum(func.abs(TransactionSplit.amount_cents)).label("gross_cents"),
            func.max(Transaction.transaction_date).label("latest"),
        )
        .join(Transaction, TransactionSplit.transaction_id == Transaction.id)
        .join(Account, Transaction.account_id == Account.id)
        .outerjoin(Category, TransactionSplit.category_id == Category.id)
        .filter(
            Transaction.transaction_date >= start,
            Transaction.transaction_date < end,
            *([Transaction.account_id.notin_(list(excluded))] if excluded else []),
        )
        .group_by(
            kind,
            Account.currency,
            TransactionSplit.category_id,
            Category.name,
            Category.color,
            Category.icon,
        )
        .all()
    )


@dataclass
class _CashFlow:
    income_cents: int
    expenses_cents: int
    transfers_cents: int
    # Spending per category id, "uncategorized" for none.
    categories: dict[str, dict]


def _sum_cash_flow(rows: list, rates: Mapping[str, Decimal]) -> _CashFlow:
    """Exact integer cents throughout; dollars appear only in the response."""
    income_cents = 0
    expenses_cents = 0
    transfers_cents = 0
    category_spend_map: dict[str, dict] = {}

    for row in rows:
        total = household_amount_cents(row.total_cents or 0, row.currency, rates)
        if row.kind == "TRANSFER":
            # Movement between the household's own accounts is neither earned nor
            # spent. Reported separately so the volume stays visible.
            transfers_cents += household_amount_cents(row.gross_cents or 0, row.currency, rates)
            continue

        if row.kind == "INCOME":
            # Signed, so a clawback against an income category reduces income.
            income_cents += total
            continue

        # EXPENSE: stored negative, so negate to report as a positive outflow.
        # A refund posted to an expense category is positive and correctly
        # reduces the category total rather than inflating it.
        row_expense_cents = -total
        expenses_cents += row_expense_cents

        cat_id = row.category_id or "uncategorized"
        entry = category_spend_map.setdefault(
            cat_id,
            {
                "id": cat_id,
                "name": row.category_name or "Uncategorized",
                "color": row.category_color or DEFAULT_COLOR,
                "icon": row.category_icon or DEFAULT_ICON,
                "cents": 0,
            },
        )
        entry["cents"] += row_expense_cents

    return _CashFlow(income_cents, expenses_cents, transfers_cents, category_spend_map)


def _compared_period(month_start: date, today: date, latest: date | None) -> tuple[date, date]:
    """The first and last day of the month before that ``month_start``'s month
    is compared with.

    While that month is running: the same days, up to today, or to ``latest``
    (its last income or spending) when entries are dated ahead, so both figures
    cover as much of their month. Otherwise, and on its last day, all of it.
    """
    end = month_start - timedelta(days=1)
    start = end.replace(day=1)
    if (month_start.year, month_start.month) == (today.year, today.month):
        covered = max(today, latest or today)
        if (covered + timedelta(days=1)).month == covered.month:
            end = start.replace(day=min(covered.day, end.day))
    return start, end


def get_dashboard_analytics(
    db: Session,
    year: int | None = None,
    month: int | None = None,
    history_months: int = 12,
    exclude_account_ids: Collection[str] = (),
) -> DashboardAnalyticsResponse:
    """
    Computes real-time dashboard analytics including Net Worth, Cash Flow, Spend by Category, and Sankey diagram data.

    ``exclude_account_ids`` leaves those accounts out of every figure: their
    balances, their net-worth history and their transactions.
    """
    excluded = set(exclude_account_ids)
    if excluded and is_restricted():
        # Accounts the viewer sees only as totals must stay folded into the
        # aggregate: excluding the rest would isolate one of them.
        excluded &= visible_account_ids(db)
    now = clock.now_local()
    target_year = year or now.year
    target_month = month or now.month

    # 1. Accounts & Net Worth
    rates = load_rates(db)
    worth = net_worth_now(db, rates, excluded)

    history = net_worth_series(
        db, ASSET_TYPES, LIABILITY_TYPES, months=history_months, exclude_account_ids=excluded, rates=rates
    )
    # Named only to people who can see them: others' totals-only accounts are not.
    nameable = visible_account_ids(db) if history.missing or history.estimated else set()
    change = history.since_last_month
    if change is not None and not change.left_out <= nameable:
        # The chart jumps by the balance of an account left out here, so next to
        # it this figure would give away one the viewer sees only as a total.
        change = None

    # 2. Monthly Cash Flow (Transactions in target month)
    start_of_month = datetime(target_year, target_month, 1)
    if target_month == 12:
        end_of_month = datetime(target_year + 1, 1, 1)
    else:
        end_of_month = datetime(target_year, target_month + 1, 1)

    rows = _cash_flow_rows(db, start_of_month, end_of_month, excluded)

    latest = max((row.latest for row in rows if row.kind != "TRANSFER"), default=None)
    previous_start, previous_end = _compared_period(start_of_month.date(), now.date(), latest and latest.date())
    previous_rows = _cash_flow_rows(
        db,
        datetime(previous_start.year, previous_start.month, 1),
        datetime.combine(previous_end + timedelta(days=1), datetime.min.time()),
        excluded,
    )
    before = _sum_cash_flow(previous_rows, rates)

    # An inactive account still counts in the month's cash flow, so its currency does too.
    missing_rates = unconverted(
        [*(a.currency for a in worth.accounts), *(row.currency for row in [*rows, *previous_rows])], rates
    )

    flow = _sum_cash_flow(rows, rates)
    income_cents = flow.income_cents
    expenses_cents = flow.expenses_cents
    transfers_cents = flow.transfers_cents
    category_spend_map = flow.categories

    net_savings_cents = income_cents - expenses_cents
    savings_rate = round(
        (net_savings_cents / income_cents * 100.0) if income_cents > 0 else 0.0, 1
    )

    cash_flow = CashFlowSummary(
        total_income=float(from_cents(income_cents)),
        total_expenses=float(from_cents(expenses_cents)),
        total_transfers=float(from_cents(transfers_cents)),
        net_savings=float(from_cents(net_savings_cents)),
        savings_rate=savings_rate,
        previous=PreviousCashFlow(
            start=previous_start,
            end=previous_end,
            has_records=any(row.kind != "TRANSFER" for row in previous_rows),
            total_income=float(from_cents(before.income_cents)),
            total_expenses=float(from_cents(before.expenses_cents)),
            net_savings=float(from_cents(before.income_cents - before.expenses_cents)),
        ),
    )

    # Category spending breakdown (a net-negative category is a refund, not spend)
    category_spending: list[CategorySpendPoint] = []
    for cat_data in sorted(category_spend_map.values(), key=lambda x: x["cents"], reverse=True):
        if cat_data["cents"] <= 0:
            continue
        pct = (cat_data["cents"] / expenses_cents * 100.0) if expenses_cents > 0 else 0.0
        category_spending.append(
            CategorySpendPoint(
                category_id=cat_data["id"],
                category_name=cat_data["name"],
                category_color=cat_data["color"],
                category_icon=cat_data["icon"],
                amount=float(from_cents(cat_data["cents"])),
                percentage=round(pct, 1),
            )
        )

    # 3. Sankey Data Structure
    nodes: list[SankeyNode] = []
    links: list[SankeyLink] = []

    if income_cents > 0:
        nodes.append(SankeyNode(name="Total Income"))  # Node 0
        nodes.append(SankeyNode(name="Expenses"))       # Node 1
        links.append(SankeyLink(source=0, target=1, value=cash_flow.total_expenses))

        if net_savings_cents > 0:
            nodes.append(SankeyNode(name="Net Savings"))  # Node 2
            links.append(SankeyLink(source=0, target=2, value=cash_flow.net_savings))

        # Top 5 categories by spend, with the remainder rolled into "Other" so the
        # outgoing flows sum to the Expenses total instead of silently falling short.
        TOP_N = 5
        for cat_item in category_spending[:TOP_N]:
            cat_node_idx = len(nodes)
            nodes.append(SankeyNode(name=cat_item.category_name))
            links.append(SankeyLink(source=1, target=cat_node_idx, value=cat_item.amount))

        remainder = round(cash_flow.total_expenses - sum(c.amount for c in category_spending[:TOP_N]), 2)
        if remainder > 0.01:
            other_idx = len(nodes)
            nodes.append(SankeyNode(name="Other"))
            links.append(SankeyLink(source=1, target=other_idx, value=remainder))
    else:
        nodes = [SankeyNode(name="No Data")]
        links = []

    sankey = SankeyData(nodes=nodes, links=links)

    return DashboardAnalyticsResponse(
        current_net_worth=float(from_cents(worth.net_cents)),
        total_assets=float(from_cents(worth.assets_cents)),
        total_liabilities=float(from_cents(worth.liabilities_cents)),
        monthly_cash_flow=cash_flow,
        net_worth_history=[
            NetWorthPoint(date=p.label, assets=p.assets, liabilities=p.liabilities, net_worth=p.net_worth)
            for p in history.points
        ],
        net_worth_change=change and NetWorthChange(
            amount=change.amount, left_out_account_ids=sorted(change.left_out)
        ),
        net_worth_missing_account_ids=sorted(history.missing & nameable),
        net_worth_estimated_account_ids=sorted(history.estimated & nameable),
        category_spending=category_spending,
        sankey=sankey,
        unconverted_currencies=missing_rates,
    )
