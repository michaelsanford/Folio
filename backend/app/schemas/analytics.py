from pydantic import BaseModel


class NetWorthPoint(BaseModel):
    date: str
    # All None when nothing is known of the month.
    assets: float | None
    liabilities: float | None
    net_worth: float | None


class CategorySpendPoint(BaseModel):
    category_id: str
    category_name: str
    category_color: str
    category_icon: str | None = None
    amount: float
    percentage: float


class CashFlowSummary(BaseModel):
    total_income: float
    total_expenses: float
    # Movement between the household's own accounts (credit-card payments,
    # savings transfers). Excluded from income and expenses, reported so the
    # volume is visible rather than silently dropped.
    total_transfers: float = 0.0
    net_savings: float
    savings_rate: float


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
    # Accounts left out of some of those months because their balance then is
    # unknown, and assets whose past values are drawn between entered ones.
    net_worth_missing_account_ids: list[str] = []
    net_worth_estimated_account_ids: list[str] = []
    category_spending: list[CategorySpendPoint]
    sankey: SankeyData
    # Currencies of included accounts with no stored rate: those amounts are
    # left out of every figure.
    unconverted_currencies: list[str] = []
