"""Read-only MCP resources exposing key Folio household context."""
from __future__ import annotations

import json

from mcp.server import MCPServer

from app.api.accounts import list_accounts as api_list_accounts
from app.api.budgets import get_current_budget as api_get_current_budget
from app.api.categories import list_categories as api_list_categories
from app.api.goals import get_cra_limits as api_get_cra_limits
from app.mcp.context import mcp_db_session, run_mcp_tool, serialize_value
from app.schemas.account import AccountResponse
from app.schemas.category import CategoryResponse
from app.services.analytics.engine import get_dashboard_analytics


def _json_dumps(data) -> str:
    return json.dumps(data, indent=2, default=str)


def register_resources(mcp: MCPServer) -> None:
    @mcp.resource(
        "folio://overview",
        name="Household Overview",
        description="Current month net worth, income, spending, cash flow, and top categories.",
        mime_type="application/json",
    )
    def resource_overview() -> str:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                return get_dashboard_analytics(db, None, None, exclude_account_ids=[])

        return _json_dumps(run_mcp_tool(work))

    @mcp.resource(
        "folio://accounts",
        name="Household Accounts",
        description="All visible household accounts (liability balances are positive amounts owed).",
        mime_type="application/json",
    )
    def resource_accounts() -> str:
        def work():
            with mcp_db_session() as (db, _principal):
                return serialize_value(api_list_accounts(db=db), schema=AccountResponse)

        return _json_dumps(run_mcp_tool(work))

    @mcp.resource(
        "folio://categories",
        name="Categories",
        description="Household transaction categories (INCOME, EXPENSE, TRANSFER).",
        mime_type="application/json",
    )
    def resource_categories() -> str:
        def work():
            with mcp_db_session() as (db, _principal):
                return serialize_value(api_list_categories(db=db), schema=CategoryResponse)

        return _json_dumps(run_mcp_tool(work))

    @mcp.resource(
        "folio://budget/current",
        name="Current Month Budget",
        description="Current month envelope budget targets, actuals, and rollovers.",
        mime_type="application/json",
    )
    def resource_current_budget() -> str:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                return api_get_current_budget(db=db)

        return _json_dumps(run_mcp_tool(work))

    @mcp.resource(
        "folio://cra-limits",
        name="CRA Contribution Limits",
        description="Canadian TFSA and FHSA limits and room by household member, with RRSP and RESP contributions.",
        mime_type="application/json",
    )
    def resource_cra_limits() -> str:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                # Named: the endpoint's defaults are FastAPI markers, not None.
                return api_get_cra_limits(year=None, member_id=None, db=db)

        return _json_dumps(run_mcp_tool(work))
