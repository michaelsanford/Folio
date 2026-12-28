"""Savings goals, CRA contribution limits, and emergency fund MCP tools."""
from __future__ import annotations

from datetime import date
from typing import Any

from mcp.server import MCPServer
from mcp.types import ToolAnnotations

from app.api.goals import (
    create_goal as api_create_goal,
    delete_goal as api_delete_goal,
    get_cra_limits as api_get_cra_limits,
    get_emergency_fund_suggestion as api_emergency_fund,
    get_goal as api_get_goal,
    list_goals as api_list_goals,
    update_goal as api_update_goal,
)
from app.mcp.context import mcp_db_session, run_mcp_tool
from app.models.goal import GoalType
from app.schemas.goal import GoalCreate, GoalUpdate

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)


def register_goal_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="list_goals",
        description=(
            "List household savings, net worth, debt payoff, emergency fund, and CRA contribution goals. "
            "A NET_WORTH goal's effective_current_amount is the household's net worth today; a TFSA, FHSA, RRSP "
            "or RESP one's is the year's contributions."
        ),
        annotations=READ_ONLY,
    )
    def list_goals(owner_member_id: str | None = None) -> list[dict[str, Any]]:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                return api_list_goals(owner_member_id=owner_member_id, db=db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="upsert_goal",
        description=(
            "Create or update a household goal (omit goal_id to create). type is one of "
            f"{', '.join(t.value for t in GoalType)}. NET_WORTH follows the household's net worth, so it "
            "takes no linked_account_id and ignores current_amount. Requires mcp:write."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def upsert_goal(
        goal_id: str | None = None,
        name: str | None = None,
        type: str | None = None,
        target_amount: float | None = None,
        current_amount: float | None = None,
        target_date: str | None = None,
        emergency_fund_months: int | None = None,
        excluded_category_ids: list[str] | None = None,
        linked_account_id: str | None = None,
        owner_member_id: str | None = None,
        notes: str | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True, totals=True) as (db, _principal):
                parsed_date = date.fromisoformat(target_date) if target_date else None
                parsed_type = GoalType(type.upper()) if type else None
                if goal_id:
                    fields: dict[str, Any] = {}
                    for k, v in {
                        "name": name,
                        "type": parsed_type,
                        "target_amount": target_amount,
                        "current_amount": current_amount,
                        "target_date": parsed_date,
                        "emergency_fund_months": emergency_fund_months,
                        "excluded_category_ids": excluded_category_ids,
                        "linked_account_id": linked_account_id,
                        "owner_member_id": owner_member_id,
                        "notes": notes,
                    }.items():
                        if v is not None:
                            fields[k] = v
                    return api_update_goal(goal_id=goal_id, goal_in=GoalUpdate(**fields), db=db)

                if not name or target_amount is None:
                    raise ValueError("Creating a goal requires name and target_amount.")
                return api_create_goal(
                    goal_in=GoalCreate(
                        name=name,
                        type=parsed_type or GoalType.SAVINGS,
                        target_amount=target_amount,
                        current_amount=current_amount,
                        target_date=parsed_date,
                        emergency_fund_months=emergency_fund_months,
                        excluded_category_ids=excluded_category_ids,
                        linked_account_id=linked_account_id,
                        owner_member_id=owner_member_id,
                        notes=notes,
                    ),
                    db=db,
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="delete_goal",
        description=(
            "Delete a household goal. Call with confirm=False to preview, show the user the goal, and "
            "only call with confirm=True (requires mcp:write) once they agree."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def delete_goal(goal_id: str, confirm: bool = False) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=confirm, totals=True) as (db, _principal):
                summary = api_get_goal(goal_id=goal_id, db=db)
                if not confirm:
                    return {"deleted": False, "preview": summary}
                api_delete_goal(goal_id=goal_id, db=db)
                return {"deleted": True, "goal": summary}

        return run_mcp_tool(work)

    @mcp.tool(
        name="get_cra_contribution_limits",
        description=(
            "Get Canadian TFSA and FHSA statutory contribution room and utilization per household member, "
            "RRSP contributions per member over the CRA's contribution window, and each RESP's contributions "
            "with an estimate of the basic grant. Folio doesn't know anyone's personal room here: "
            "rrsp dollar_limit is only the most anyone can add in new room."
        ),
        annotations=READ_ONLY,
    )
    def get_cra_contribution_limits(
        year: int | None = None,
        member_id: str | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                return api_get_cra_limits(year=year, member_id=member_id, db=db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="calculate_emergency_fund",
        description="Calculate a suggested emergency fund target from trailing monthly spending with optional discretionary category exclusions.",
        annotations=READ_ONLY,
    )
    def calculate_emergency_fund(
        months: int = 6,
        lookback_months: int = 6,
        excluded_category_ids: list[str] | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                excl = ",".join(excluded_category_ids) if excluded_category_ids else None
                return api_emergency_fund(
                    months=max(1, min(months, 36)),
                    lookback_months=max(1, min(lookback_months, 24)),
                    excluded_categories=excl,
                    db=db,
                )

        return run_mcp_tool(work)
