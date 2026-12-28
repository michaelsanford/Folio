"""Spending and income analysis MCP tool."""
from __future__ import annotations

from datetime import date
from typing import Annotated, Any

from mcp.server import MCPServer
from mcp.types import ToolAnnotations
from pydantic import Field

from app.mcp.context import mcp_db_session, run_mcp_tool
from app.mcp.tools.tags import resolve_tags
from app.services.analytics.spending import MAX_GROUPS, Compare, GroupBy, Kind
from app.services.analytics.spending import analyze_spending as run_analysis

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)


def register_analysis_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="analyze_spending",
        description=(
            "Total spending (or income) between two dates, inclusive, grouped by category, payee, member, account, tag "
            "or month, with each group's total, transaction count and share. Use this instead of adding up "
            "search_transactions pages. Amounts are positive in the household currency; refunds reduce their group. "
            "Transfers between accounts are left out, and split transactions count toward each of their categories. "
            "A transaction with several tags counts in each, so tag groups can add up to more than the total. "
            "compare_to adds the figures for earlier dates: the same ones a year before, or as long a time just before. "
            "Groups past the limit are summed in 'other'. "
            "Covers only accounts you can see in detail (scope 'detail'): get_dashboard_summary also counts accounts "
            "other members share as totals only, so its figures can be higher."
        ),
        annotations=READ_ONLY,
    )
    def analyze_spending(
        start_date: Annotated[date, Field(description="First day, YYYY-MM-DD.")],
        end_date: Annotated[date, Field(description="Last day, YYYY-MM-DD, included.")],
        group_by: GroupBy = "category",
        kind: Kind = "expense",
        account_id: str | None = None,
        category_id: Annotated[
            str | None, Field(description="A category id, or 'uncategorized'.")
        ] = None,
        member_id: Annotated[
            str | None, Field(description="An assigned household member id, or 'unassigned'.")
        ] = None,
        tag: Annotated[str | None, Field(description="A tag's name or id.")] = None,
        compare_to: Compare | None = None,
        by_month: Annotated[bool, Field(description="Also break each group down by month.")] = False,
        limit: Annotated[int, Field(ge=1, le=MAX_GROUPS, description="Most groups to list.")] = 25,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                tag_id = None
                if tag is not None:
                    try:
                        tag_id = resolve_tags(db, [tag])[0]
                    except ValueError:
                        # The helper's message is about adding tags to a transaction.
                        raise ValueError("Tag not found. Use list_tags to see the tags.") from None
                return run_analysis(
                    db,
                    start_date,
                    end_date,
                    group_by,
                    kind=kind,
                    account_id=account_id,
                    category_id=category_id,
                    member_id=member_id,
                    tag_id=tag_id,
                    compare_to=compare_to,
                    by_month=by_month,
                    limit=limit,
                )

        return run_mcp_tool(work)
