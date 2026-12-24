"""Monthly envelope budget and cash flow forecast MCP tools."""
from __future__ import annotations

from datetime import date
from typing import Any

from mcp.server import MCPServer
from mcp.types import ToolAnnotations
from sqlalchemy.orm import Session, selectinload

from app.api.budgets import (
    budget_id_for,
    check_month,
    delete_budget_item as api_delete_budget_item,
    get_budget_by_month as api_get_budget,
    get_cash_flow_forecast as api_get_forecast,
    get_current_budget as api_get_current_budget,
    upsert_budget_item as api_upsert_budget_item,
)
from app.mcp.context import mcp_db_session, run_mcp_tool
from app.models.budget import Budget, BudgetItem
from app.models.category import Category
from app.schemas.budget import BudgetItemCreate

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_IDEMPOTENT = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=True, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=True, openWorldHint=False)


def _month_budget(db: Session, year: int, month: int) -> Budget | None:
    return (
        db.query(Budget)
        .options(selectinload(Budget.items))
        .filter(Budget.year == year, Budget.month == month)
        .first()
    )


def _copy_month(db: Session, source: Budget, year: int, month: int, overwrite: bool) -> dict[str, int]:
    """Copy ``source``'s targets into ``year``/``month``, in one commit."""
    target = _month_budget(db, year, month)
    if target is None:
        target = Budget(id=budget_id_for(year, month), year=year, month=month)
        db.add(target)

    # Month totals and notes only fill blanks, even when overwriting lines.
    for field in ("total_income_target_cents", "total_expense_target_cents", "notes"):
        if not getattr(target, field):
            setattr(target, field, getattr(source, field))

    existing = {item.category_id: item for item in target.items}
    counts = {"items_copied": 0, "items_kept": 0, "items_overwritten": 0}
    copied_categories: list[str] = []
    for item in source.items:
        current = existing.get(item.category_id)
        if current is not None and not overwrite:
            counts["items_kept"] += 1
            continue
        if current is None:
            target.items.append(
                BudgetItem(category_id=item.category_id, planned_amount_cents=item.planned_amount_cents)
            )
            counts["items_copied"] += 1
        else:
            current.planned_amount_cents = item.planned_amount_cents
            counts["items_overwritten"] += 1
        copied_categories.append(item.category_id)

    # As set_budget_item does: a category given a target counts as budgeted.
    for category in db.query(Category).filter(Category.id.in_(copied_categories)).all():
        category.is_budgeted = True
    db.commit()
    return counts


def register_budget_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="get_budget",
        description="Get envelope budget targets, actuals, and rollover carry-overs for a given month (give both year and month, or neither for the current month).",
        annotations=READ_ONLY,
    )
    def get_budget(year: int | None = None, month: int | None = None) -> dict[str, Any]:
        def work():
            with mcp_db_session(totals=True) as (db, _principal):
                if year is None and month is None:
                    return api_get_current_budget(db=db)
                if year is None or month is None:
                    raise ValueError("Give both year and month, or neither for the current month.")
                return api_get_budget(year=year, month=month, db=db)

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
        name="remove_budget_item",
        description=(
            "Remove a category's target from one month's budget (this also ends its rollover "
            "carry-over). Ask the user before calling. Requires mcp:write."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def remove_budget_item(year: int, month: int, category_id: str) -> dict[str, Any]:
        def work():
            check_month(year, month)
            with mcp_db_session(write=True, totals=True) as (db, _principal):
                budget = _month_budget(db, year, month)
                if budget is None or all(it.category_id != category_id for it in budget.items):
                    raise ValueError(
                        f"Nothing to remove: {year}-{month:02d} has no saved target for category {category_id}."
                    )
                return api_delete_budget_item(budget_id=budget.id, category_id=category_id, db=db)

        return run_mcp_tool(work)

    @mcp.tool(
        name="copy_budget",
        description=(
            "Copy one month's budget targets to another month. Existing targets are kept unless "
            "overwrite=True; ask the user before overwriting. Requires mcp:write."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def copy_budget(
        from_year: int,
        from_month: int,
        to_year: int,
        to_month: int,
        overwrite: bool = False,
    ) -> dict[str, Any]:
        def work():
            check_month(from_year, from_month)
            check_month(to_year, to_month)
            if (from_year, from_month) == (to_year, to_month):
                raise ValueError("Source and destination are the same month.")
            with mcp_db_session(write=True, totals=True) as (db, _principal):
                source = _month_budget(db, from_year, from_month)
                if source is None or not source.items:
                    raise ValueError(f"Nothing to copy: {from_year}-{from_month:02d} has no saved targets.")
                counts = _copy_month(db, source, to_year, to_month, overwrite)
                return {**counts, "budget": api_get_budget(year=to_year, month=to_month, db=db)}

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
