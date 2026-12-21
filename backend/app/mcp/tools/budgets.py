"""Monthly envelope budget and cash flow forecast MCP tools."""
from __future__ import annotations

from datetime import date
from typing import Any

from mcp.server import MCPServer
from mcp.types import ToolAnnotations

from app.api.budgets import (
    get_budget_by_month as api_get_budget,
    get_cash_flow_forecast as api_get_forecast,
    get_current_budget as api_get_current_budget,
    upsert_budget_item as api_upsert_budget_item,
)
from app.mcp.context import mcp_db_session, run_mcp_tool
from app.schemas.budget import BudgetItemCreate

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_IDEMPOTENT = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)


def register_budget_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="get_budget",
        description="Get envelope budget targets, actuals, and rollover carry-overs for a given month (defaults to current month).",
        annotations=READ_ONLY,
    )
    def get_budget(year: int | None = None, month: int | None = None) -> dict[str, Any]:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                if year is not None and month is not None:
                    return api_get_budget(year=year, month=month, db=db)
                return api_get_current_budget(db=db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="set_budget_item",
        description="Set the monthly budget target for a category (creates the month's budget if needed). Requires mcp:write.",
        annotations=WRITE_IDEMPOTENT,
    )
    def set_budget_item(
        year: int,
        month: int,
        category_id: str,
        planned_amount: float,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True, totals=True) as (db, _principal):
                return api_upsert_budget_item(
                    year=year,
                    month=month,
                    item_in=BudgetItemCreate(category_id=category_id, planned_amount=planned_amount),
                    db=db,
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="get_cash_flow_forecast",
        description="Project day-by-day cash flow across 7-180 days including payroll cycles and scheduled loan payments.",
        annotations=READ_ONLY,
    )
    def get_cash_flow_forecast(
        days: int = 60,
        pay_cycle: str = "BI_WEEKLY",
        pay_amount: float | None = None,
        next_pay_date: str | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                clamped_days = max(7, min(days, 180))
                parsed_date = date.fromisoformat(next_pay_date) if next_pay_date else None
                return api_get_forecast(
                    days=clamped_days,
                    pay_cycle=pay_cycle.upper(),
                    pay_amount=pay_amount,
                    next_pay_date=parsed_date,
                    db=db,
                )

        return run_mcp_tool(work)
