"""Investment portfolio, performance, quote refresh, and activity MCP tools."""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any

from mcp.server import MCPServer
from mcp.types import ToolAnnotations

from app.api.investments import (
    create_activity as api_create_activity,
    get_performance as api_get_performance,
    list_holdings as api_list_holdings,
)
from app.mcp.context import mcp_db_session, run_mcp_tool
from app.models.investment import InvestmentActivityType
from app.schemas.investment import InvestmentActivityCreate
from app.services.investments.quote_fetcher import update_quotes_for_securities

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_SAFE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
WRITE_EXTERNAL = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=True)


def register_investment_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="get_investment_portfolio",
        description="List investment holdings, quantities, prices, market values, cost basis, and unrealized gains.",
        annotations=READ_ONLY,
    )
    def get_investment_portfolio(account_id: str | None = None) -> list[dict[str, Any]]:
        def work():
            with mcp_db_session() as (db, _principal):
                return api_list_holdings(account_id=account_id, as_of=None, db=db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="get_investment_performance",
        description="Get time-weighted return (TWR), money-weighted return (XIRR), contributions, and growth for an investment account.",
        annotations=READ_ONLY,
    )
    def get_investment_performance(account_id: str, as_of: str | None = None) -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                parsed = date.fromisoformat(as_of) if as_of else None
                return api_get_performance(account_id=account_id, as_of=parsed, db=db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="refresh_market_quotes",
        description="Fetch delayed market quotes (TSX/US/crypto) and Bank of Canada USD/CAD FX rate and revalue investment accounts. Requires mcp:write.",
        annotations=WRITE_EXTERNAL,
    )
    def refresh_market_quotes(symbols: list[str] | None = None) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                return update_quotes_for_securities(db, symbols=symbols or None)

        return run_mcp_tool(work)

    @mcp.tool(
        name="record_investment_activity",
        description="Record an investment activity (CONTRIBUTION, WITHDRAWAL, BUY, SELL, DIVIDEND, FEE, etc.). Requires mcp:write.",
        annotations=WRITE_SAFE,
    )
    def record_investment_activity(
        account_id: str,
        activity_type: str,
        trade_date: str,
        amount: float,
        symbol: str | None = None,
        quantity: float | None = None,
        fee: float = 0.0,
        notes: str | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                payload = InvestmentActivityCreate(
                    account_id=account_id,
                    type=InvestmentActivityType(activity_type.upper()),
                    trade_date=date.fromisoformat(trade_date),
                    amount=Decimal(str(amount)),
                    symbol=symbol,
                    quantity=Decimal(str(quantity)) if quantity is not None else None,
                    fee=Decimal(str(fee)),
                    notes=notes,
                )
                return api_create_activity(payload=payload, db=db)

        return run_mcp_tool(work)
