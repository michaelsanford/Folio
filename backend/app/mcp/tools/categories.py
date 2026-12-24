"""Spending category MCP tools: create, update, delete and merge."""
from __future__ import annotations

from dataclasses import asdict
from typing import Any, Literal

from mcp.server import MCPServer
from mcp.types import ToolAnnotations
from sqlalchemy.orm import Session

from app.api.categories import (
    DEFAULT_CATEGORIES,
    create_category as api_create_category,
    delete_category as api_delete_category,
    slugify,
    update_category as api_update_category,
)
from app.core.category_style import DEFAULT_COLOR, DEFAULT_ICON, CategoryColor, CategoryIcon
from app.mcp.context import mcp_db_session, run_mcp_tool, serialize_value
from app.models.category import Category
from app.schemas.category import CategoryCreate, CategoryResponse, CategoryUpdate
from app.services.categories.merge import (
    HIDDEN_ACCOUNTS_NOTE,
    category_usage,
    merge_categories as merge,
    preview_merge,
)

WRITE_SAFE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, idempotentHint=False, openWorldHint=False)
# Changes existing values in place, so it isn't "only additive".
WRITE_OVERWRITES = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=True, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, idempotentHint=False, openWorldHint=False)

CategoryKind = Literal["EXPENSE", "INCOME", "TRANSFER"]

_BUILT_IN_SLUGS = frozenset(definition["slug"] for definition in DEFAULT_CATEGORIES)
_BUILT_IN_NOTE = "This is a built-in category: Folio may add it again, empty, after a restart or update."


def _clean_name(name: str) -> str:
    cleaned = name.strip()
    if not slugify(cleaned):
        raise ValueError("A category name needs at least one letter or number.")
    return cleaned


def _notes(category: Category) -> list[str]:
    return [HIDDEN_ACCOUNTS_NOTE, *([_BUILT_IN_NOTE] if category.slug in _BUILT_IN_SLUGS else [])]


def _clashing(db: Session, name: str, *, ignore_id: str | None = None) -> Category | None:
    """Another category with this name, ignoring case, spacing and punctuation.

    Compares current names: a stored slug keeps the name a category started with.
    """
    wanted = slugify(name)
    for category in db.query(Category).all():
        if category.id != ignore_id and slugify(category.name) == wanted:
            return category
    return None


def _existing(db: Session, category_id: str) -> Category:
    category = db.query(Category).filter(Category.id == category_id).first()
    if category is None:
        raise ValueError(f"Category not found: {category_id}")
    return category


def _already_exists(category: Category) -> ValueError:
    return ValueError(f"A category like that already exists: '{category.name}' (ID {category.id}).")


def register_category_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="create_category",
        description=(
            "Create a category. Fails if one with the same name exists, giving its ID; "
            "check list_categories first. Requires mcp:write."
        ),
        annotations=WRITE_SAFE,
    )
    def create_category(
        name: str,
        type: CategoryKind = "EXPENSE",
        color: CategoryColor = DEFAULT_COLOR,
        icon: CategoryIcon = DEFAULT_ICON,
        is_budgeted: bool = True,
        is_rollover: bool = False,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                cleaned = _clean_name(name)
                clash = _clashing(db, cleaned)
                if clash is not None:
                    raise _already_exists(clash)
                return serialize_value(
                    api_create_category(
                        cat_in=CategoryCreate(
                            name=cleaned,
                            type=type,
                            color=color,
                            icon=icon,
                            is_budgeted=is_budgeted,
                            is_rollover=is_rollover,
                        ),
                        db=db,
                    ),
                    schema=CategoryResponse,
                )

        return run_mcp_tool(work)

    @mcp.tool(
        name="update_category",
        description=(
            "Change a category; only the fields you pass change. Changing type changes how its past "
            "transactions are reported, so ask the user first. Requires mcp:write."
        ),
        annotations=WRITE_OVERWRITES,
    )
    def update_category(
        category_id: str,
        name: str | None = None,
        type: CategoryKind | None = None,
        color: CategoryColor | None = None,
        icon: CategoryIcon | None = None,
        is_budgeted: bool | None = None,
        is_rollover: bool | None = None,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=True) as (db, _principal):
                changes: dict[str, Any] = {
                    field: value
                    for field, value in {
                        "type": type,
                        "color": color,
                        "icon": icon,
                        "is_budgeted": is_budgeted,
                        "is_rollover": is_rollover,
                    }.items()
                    if value is not None
                }
                _existing(db, category_id)
                if name is not None:
                    changes["name"] = _clean_name(name)
                    clash = _clashing(db, changes["name"], ignore_id=category_id)
                    if clash is not None:
                        raise _already_exists(clash)
                if not changes:
                    raise ValueError("Nothing to change: pass at least one field.")
                return serialize_value(api_update_category(category_id=category_id, cat_in=CategoryUpdate(**changes), db=db), schema=CategoryResponse)

        return run_mcp_tool(work)

    @mcp.tool(
        name="delete_category",
        description=(
            "Delete a category: its transactions become uncategorized and its rules and budget lines "
            "are deleted. Call with confirm=False to preview, show the user the counts, and only call "
            "with confirm=True (requires mcp:write) once they agree."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def delete_category(category_id: str, confirm: bool = False) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=confirm) as (db, _principal):
                category = _existing(db, category_id)
                usage = asdict(category_usage(db, category_id))
                result = {
                    "category": {"id": category.id, "name": category.name},
                    **usage,
                    "notes": _notes(category),
                }
                if confirm:
                    api_delete_category(category_id=category_id, db=db)
                return {"deleted": confirm, **result}

        return run_mcp_tool(work)

    @mcp.tool(
        name="merge_categories",
        description=(
            "Move a category's transactions, rules, budget lines (same-month amounts are added) and "
            "goal exclusions into another of the same type, then delete it. The target keeps its own "
            "is_budgeted and is_rollover; if they differ from the source's, point that out. Call with confirm=False to "
            "preview, show the user the counts, and only call with confirm=True (requires mcp:write) "
            "once they agree. This cannot be undone."
        ),
        annotations=WRITE_DESTRUCTIVE,
    )
    def merge_categories(
        source_category_id: str,
        target_category_id: str,
        confirm: bool = False,
    ) -> dict[str, Any]:
        def work():
            with mcp_db_session(write=confirm) as (db, _principal):
                result = preview_merge(db, source_category_id, target_category_id)
                result["notes"] = _notes(_existing(db, source_category_id))
                if confirm:
                    merge(db, source_category_id, target_category_id)
                return {"merged": confirm, **result}

        return run_mcp_tool(work)
