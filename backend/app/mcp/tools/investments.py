"""Investment portfolio, performance, quote refresh, and activity MCP tools."""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Literal

from mcp.server import MCPServer
from mcp.types import ToolAnnotations

from app.api.investments import (
    _require_investment_account,
    create_activity as api_create_activity,
    create_holding as api_create_holding,
    delete_holding as api_delete_holding,
    get_performance as api_get_performance,
    list_activities as api_list_activities,
    list_holdings as api_list_holdings,
)
from app.core import clock
from app.core.money import from_cents
from app.mcp.context import mcp_db_session, run_mcp_tool
from app.models.investment import AssetClass, Holding, InvestmentActivityType
from app.schemas.investment import HoldingCreate, InvestmentActivityCreate, LotCreate
from app.services.investments.performance import open_quantity, value_holdings
from app.services.investments.quote_fetcher import update_quotes_for_securities
from app.services.investments.securities import find_security

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_SAFE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
WRITE_EXTERNAL = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=True)


def register_investment_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="get_investment_portfolio",
        description="List investment holdings, quantities, prices, market values, cost basis, and unrealized gains. price, previous_close and day_change are per unit in price_currency; every other amount is in the account's currency. When is_priced is false, market_value is the cost: there is no price, or no exchange rate for missing_rate.",
        annotations=READ_ONLY,
    )
    def get_investment_portfolio(account_id: str | None = None) -> list[dict[str, Any]]:
        def work():
            with mcp_db_session() as (db, _principal):
                return api_list_holdings(account_id=account_id, as_of=None, db=db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="get_investment_performance",
        description="Get time-weighted return (TWR), money-weighted return (XIRR), contributions, and growth for an investment account. A return is null when the records don't show what the account held or was worth on a date it depends on. Purchases that no recorded contribution, sale or dividend covers count in the returns as money put in that day: implied_contributions is their total, not included in contributions. net_invested_basis says what net_invested is: RECORDED (contributions less withdrawals), WITH_PURCHASES (plus those purchases) or COST (nothing on record, so what the holdings cost).",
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
        description="Record an investment activity (CONTRIBUTION, WITHDRAWAL, BUY, SELL, DIVIDEND, or FEE). amount is signed: money into the account is positive (CONTRIBUTION, DIVIDEND, SELL), money out is negative (WITHDRAWAL, BUY, FEE). Requires mcp:write.",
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

    @mcp.tool(
        name="list_investment_activities",
        description=(
            "List recorded investment activity (contributions, buys, sells, dividends, fees), newest first, "
            "optionally for one account, one activity_type, one symbol, or a trade date range (inclusive). "
            "Returns at most limit rows (max 500); truncated=true means older matches were left out."
        ),
        annotations=READ_ONLY,
    )
    def list_investment_activities(
        account_id: str | None = None,
        start_date: str | None = None,
        end_date: str | None = None,
        activity_type: str | None = None,
        symbol: str | None = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        def work():
            start = date.fromisoformat(start_date) if start_date else None
            end = date.fromisoformat(end_date) if end_date else None
            kind = InvestmentActivityType(activity_type.upper()) if activity_type else None
            with mcp_db_session() as (db, _principal):
                wanted = None
                if symbol:
                    # "XEQT" is stored as the listing it means, XEQT.TO.
                    security = find_security(db, symbol)
                    wanted = {symbol.strip().upper(), *([security.symbol] if security else [])}
                rows = [
                    a
                    for a in api_list_activities(account_id=account_id, db=db)
                    if (start is None or a.trade_date >= start)
                    and (end is None or a.trade_date <= end)
                    and (kind is None or a.type == kind)
                    and (wanted is None or a.symbol in wanted)
                ]
            cap = max(1, min(limit, 500))
            return {
                "activities": rows[:cap],
                "total_count": len(rows),
                "truncated": len(rows) > cap,
            }

        return run_mcp_tool(work)

    @mcp.tool(
        name="upsert_holding",
        description=(
            "Add a position to an investment account, or change one it already holds. quantity is units and "
            "cost_basis is the TOTAL paid for them (not per unit). If the account already holds the symbol the "
            "call fails unless on_existing says what to do: 'add_lot' adds these units on top of the position "
            "(a new purchase; calling twice adds them twice); 'replace' sets the position to exactly this "
            "quantity and cost_basis, discarding its existing lots and their purchase history. Ask the user "
            "which they mean. price, only if the user gave one, is the price of one unit in price_currency (default: "
            "the account's currency); it is saved as today's manual quote for that "
            "security (shared by every account holding it). cost_basis and fee are in the account's currency. "
            "Updates the account balance; records no investment activity. Requires mcp:write."
        ),
        annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
    )
    def upsert_holding(
        account_id: str,
        symbol: str,
        quantity: float,
        cost_basis: float,
        trade_date: str | None = None,
        fee: float = 0.0,
        name: str | None = None,
        asset_class: str | None = None,
        price: float | None = None,
        price_currency: str | None = None,
        on_existing: Literal["error", "add_lot", "replace"] = "error",
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                payload = HoldingCreate(
                    account_id=account_id,
                    symbol=symbol,
                    name=name,
                    asset_class=AssetClass(asset_class.upper()) if asset_class else AssetClass.EQUITY,
                    lots=[
                        LotCreate(
                            trade_date=date.fromisoformat(trade_date) if trade_date else clock.today(),
                            quantity=Decimal(str(quantity)),
                            cost_basis=Decimal(str(cost_basis)),
                            fee=Decimal(str(fee)),
                            # Without a date it says what is held today, not when it was bought.
                            is_snapshot=trade_date is None,
                        )
                    ],
                    price=Decimal(str(price)) if price is not None else None,
                    price_source="MANUAL" if price is not None else None,
                    price_currency=price_currency,
                )
                account = _require_investment_account(db, account_id)
                security = find_security(db, payload.symbol, account.currency)
                existing = (
                    db.query(Holding)
                    .filter(Holding.account_id == account_id, Holding.security_id == security.id)
                    .first()
                    if security
                    else None
                )
                if existing is not None:
                    if on_existing == "error":
                        raise ValueError(
                            f"This account already holds {security.symbol} "
                            f"({open_quantity(existing):f} units, holding_id {existing.id}). Nothing was changed. "
                            "Pass on_existing='add_lot' to add these units to it, or 'replace' to overwrite it."
                        )
                    if on_existing == "replace":
                        existing.lots.clear()  # delete-orphan; committed together with the new lot
                result = api_create_holding(payload=payload, db=db).model_dump(mode="json")
                if existing is None:
                    result["action"] = "created"
                else:
                    result["action"] = "replaced" if on_existing == "replace" else "lot_added"
                return result

        return run_mcp_tool(work)

    @mcp.tool(
        name="delete_holding",
        description=(
            "Delete a holding and all its lots. Without confirm=true it only returns a preview of the holding "
            "and changes nothing; show that to the user before confirming. Records no sale. Updates the "
            "account balance; once its last holding is deleted, the balance follows the account's "
            "transactions again, so check it and set it with upsert_account if needed. Deleting requires mcp:write."
        ),
        annotations=ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False),
    )
    def delete_holding(holding_id: str, confirm: bool = False) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=confirm) as (db, _principal):
                holding = db.query(Holding).filter(Holding.id == holding_id).first()
                if holding is None:
                    raise ValueError("Holding not found")
                value = value_holdings(db, [holding])[0]
                summary = {
                    "holding_id": holding.id,
                    "account_id": holding.account_id,
                    "symbol": value["symbol"],
                    "name": value["name"],
                    "quantity": str(value["quantity"]),
                    "cost_basis": float(from_cents(value["cost_basis_cents"])),
                    "market_value": float(from_cents(value["market_value_cents"])),
                    "lot_count": len(holding.lots),
                    "is_last_holding": db.query(Holding).filter(Holding.account_id == holding.account_id).count() == 1,
                }
                if not confirm:
                    return {"deleted": False, "preview": summary}
                api_delete_holding(holding_id=holding_id, db=db)
                return {"deleted": True, "holding": summary}

        return run_mcp_tool(work)
