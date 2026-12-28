"""Overview, household members, categories, and closed-year tools."""
from __future__ import annotations

from typing import Any

from mcp.server import MCPServer
from mcp.types import ToolAnnotations

from app.api.categories import list_categories as api_list_categories
from app.api.household import list_household_members as api_list_members
from app.api.periods import list_periods as api_list_periods
from app.mcp.context import mcp_db_session, run_mcp_tool, serialize_value
from app.models.category import CategoryType
from app.schemas.category import CategoryResponse
from app.schemas.household import HouseholdMemberResponse
from app.services.analytics.attention import get_attention
from app.services.analytics.engine import get_dashboard_analytics

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)


def register_overview_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="get_dashboard_summary",
        description=(
            "Get household net worth, income, spending, cash flow, top categories, and balance trend for a month "
            "(the current one by default; net worth is always today's). monthly_cash_flow.previous holds the month "
            "before for comparison, from start to end inclusive: the same days of it while the month asked for is "
            "running, otherwise all of it. has_records false means there is nothing to compare with. "
            "For how net worth moved since last month, use net_worth_change, not the difference between two "
            "net_worth_history months: an account whose earlier balance is unknown is missing from those months "
            "(net_worth_missing_account_ids), so its whole balance would look like a gain."
        ),
        annotations=READ_ONLY,
    )
    def get_dashboard_summary(
        year: int | None = None,
        month: int | None = None,
        exclude_account_ids: list[str] | None = None,
    ) -> dict[str, Any]:
        def work():
            if year is not None and not 2000 <= year <= 2100:
                raise ValueError("Year must be 2000-2100.")
            if month is not None and not 1 <= month <= 12:
                raise ValueError("Month must be 1-12.")
            if year is not None and month is None:
                raise ValueError("Choose a month as well as a year.")
            with mcp_db_session(totals=True) as (db, _principal):
                return get_dashboard_analytics(
                    db,
                    year,
                    month,
                    exclude_account_ids=exclude_account_ids or [],
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="get_needs_attention",
        description=(
            "List what is worth a look now, most pressing first: a projected cash shortfall, loan terms ending, "
            "categories over budget, bill price increases, accounts with nothing new, and uncategorized transactions."
        ),
        annotations=READ_ONLY,
    )
    def get_needs_attention() -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                return get_attention(db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="list_household_members",
        description="List all household members (id, name, role, color, avatar_icon).",
        annotations=READ_ONLY,
    )
    def list_household_members() -> list[dict[str, Any]]:
        def work():
            with mcp_db_session() as (db, _principal):
                return serialize_value(api_list_members(db=db), schema=HouseholdMemberResponse)

        return run_mcp_tool(work)

    @mcp.tool(
        name="list_categories",
        description="List transaction categories (optionally filtered by INCOME, EXPENSE, or TRANSFER).",
        annotations=READ_ONLY,
    )
    def list_categories(category_type: str | None = None) -> list[dict[str, Any]]:
        def work():
            with mcp_db_session() as (db, _principal):
                items = api_list_categories(db=db)
                if category_type:
                    wanted = CategoryType(category_type.upper())
                    items = [c for c in items if c.type == wanted]
                return serialize_value(items, schema=CategoryResponse)

        return run_mcp_tool(work)

    @mcp.tool(
        name="list_closed_years",
        description="List closed/locked tax years and the latest closed_through_year (transactions up to Dec 31 of that year are immutable).",
        annotations=READ_ONLY,
    )
    def list_closed_years() -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                return api_list_periods(db=db)

        return run_mcp_tool(work)
