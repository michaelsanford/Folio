"""Bill MCP tools: recurring charges."""
from __future__ import annotations

from datetime import date
from typing import Any, Literal

from app.mcp.context import mcp_db_session, run_mcp_tool
from app.schemas.bill import BillCreate, BillDecision, BillUpdate
from app.services.bills import service
from mcp.server import MCPServer
from mcp.types import ToolAnnotations

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)

Cadence = Literal["WEEKLY", "BIWEEKLY", "MONTHLY", "BIMONTHLY", "QUARTERLY", "SEMI_ANNUAL", "ANNUAL"]


def register_bill_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="list_bills",
        description=(
            "List recurring bills and subscriptions: those found in the transaction history (status FOUND), "
            "confirmed, dismissed and entered by hand (MANUAL). amount is positive: what each charge costs. "
            "Totals are in the household currency and leave out dismissed and stopped bills."
        ),
        annotations=READ_ONLY,
    )
    def list_bills() -> dict[str, Any]:
        def work():
            with mcp_db_session() as (db, _principal):
                return service.list_bills(db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="manage_bill",
        description=(
            "Add, confirm, dismiss, update or remove a bill. amount is a POSITIVE number of dollars.\n"
            "add: a bill entered by hand; needs account_id, name, amount, cadence and next_date.\n"
            "confirm / dismiss: a bill from list_bills; needs its account_id and item_key.\n"
            "update: needs bill_id; name, category_id and cadence on a confirmed bill, and also amount "
            "and next_date on one entered by hand. clear_category=true removes the category.\n"
            "remove: needs bill_id; deletes a hand-entered bill, or returns a confirmed or dismissed one "
            "to found. Requires mcp:write."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def manage_bill(
        action: Literal["add", "confirm", "dismiss", "update", "remove"],
        bill_id: str | None = None,
        account_id: str | None = None,
        item_key: str | None = None,
        name: str | None = None,
        category_id: str | None = None,
        clear_category: bool = False,
        amount: float | None = None,
        cadence: Cadence | None = None,
        next_date: str | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                fields = {
                    k: v
                    for k, v in {
                        "name": name,
                        "category_id": category_id,
                        "amount": amount,
                        "cadence": cadence,
                        "next_date": date.fromisoformat(next_date) if next_date else None,
                    }.items()
                    if v is not None
                }
                if action == "add":
                    if not account_id or not {"name", "amount", "cadence", "next_date"} <= fields.keys():
                        raise ValueError("add needs account_id, name, amount, cadence and next_date.")
                    return service.create_bill(db, BillCreate(account_id=account_id, **fields))
                if action in ("confirm", "dismiss"):
                    if not account_id or not item_key:
                        raise ValueError(f"{action} needs account_id and item_key from list_bills.")
                    status = "CONFIRMED" if action == "confirm" else "DISMISSED"
                    return service.decide_bill(
                        db, BillDecision(account_id=account_id, item_key=item_key, status=status)
                    )
                if not bill_id:
                    raise ValueError(f"{action} needs bill_id.")
                if action == "remove":
                    service.delete_bill(db, bill_id)
                    return {"removed": True, "bill_id": bill_id}
                if clear_category:
                    fields["category_id"] = None
                if not fields:
                    raise ValueError("Nothing to change: pass at least one field.")
                return service.update_bill(db, bill_id, BillUpdate(**fields))

        return run_mcp_tool(work)
