from datetime import date

from pydantic import BaseModel


class NetWorthPoint(BaseModel):
    date: str
    # All None when nothing is known of the month.
    assets: float | None
    liabilities: float | None
    net_worth: float | None


class NetWorthChange(BaseModel):
    """Today's net worth against last month's end, over the accounts known at both."""

    amount: float
    # Accounts with no known balance last month, so not in ``amount``.
    left_out_account_ids: list[str] = []


class CategorySpendPoint(BaseModel):
    category_id: str
    category_name: str
    category_color: str
    category_icon: str | None = None
    amount: float
    percentage: float


class PreviousCashFlow(BaseModel):
    """The month before, over the same days; the whole month once this one is over.

    While this month is running, the days reach its latest income or spending
    when that is dated after today. ``start`` and ``end`` are inclusive.
    """

    start: date
    end: date
    # False when that period has no income or spending at all: nothing to compare with.
    has_records: bool
    total_income: float
    total_expenses: float
    net_savings: float


class CashFlowSummary(BaseModel):
    total_income: float
    total_expenses: float
    # Movement between the household's own accounts (credit-card payments,
    # savings transfers). Excluded from income and expenses, reported so the
    # volume is visible rather than silently dropped.
    total_transfers: float = 0.0
    net_savings: float
    savings_rate: float
    previous: PreviousCashFlow | None = None


class SankeyNode(BaseModel):
    name: str


class SankeyLink(BaseModel):
    source: int  # Index into nodes
    target: int
    value: float


class SankeyData(BaseModel):
    nodes: list[SankeyNode]
    links: list[SankeyLink]


class DashboardAnalyticsResponse(BaseModel):
    current_net_worth: float
    total_assets: float
    total_liabilities: float
    monthly_cash_flow: CashFlowSummary
    net_worth_history: list[NetWorthPoint]
    # None when there is nothing to compare with.
    net_worth_change: NetWorthChange | None = None
    # Accounts left out of some of those months because their balance then is
    # unknown, and assets whose past values are drawn between entered ones.
    net_worth_missing_account_ids: list[str] = []
    net_worth_estimated_account_ids: list[str] = []
    category_spending: list[CategorySpendPoint]
    sankey: SankeyData
    # Currencies of included accounts with no stored rate: those amounts are
    # left out of every figure.
    unconverted_currencies: list[str] = []
