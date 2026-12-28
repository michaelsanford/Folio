"""Tag MCP tools, and how the transaction tools name tags."""
from __future__ import annotations

from sqlalchemy.orm import Session

from app.core.household import current_household_id
from app.mcp.context import mcp_db_session, run_mcp_tool
from app.models.tag import Tag
from app.services import tags
from mcp.server import MCPServer
from mcp.types import ToolAnnotations

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)


def resolve_tags(db: Session, values: list[str], *, create_missing: bool = False) -> list[str]:
    """Tag ids for names or ids. New tags are flushed, to commit with their transaction."""
    existing = tags.list_tags(db)
    by_id = {t.id: t.id for t in existing}
    by_key = {t.name_key: t.id for t in existing}
    found: list[str] = []
    unknown: list[tuple[str, str]] = []
    for value in values:
        if value in by_id:
            found.append(value)
            continue
        name, key = tags.clean_name(value)
        if key in by_key:
            found.append(by_key[key])
        else:
            unknown.append((name, key))
    if unknown and not create_missing:
        names = ", ".join(f"'{name}'" for name, _ in unknown)
        raise ValueError(f"No tag called {names}. Use list_tags, or set create_missing_tags=true.")
    for name, key in unknown:
        if key not in by_key:
            tag = Tag(household_id=current_household_id(db), name=name, name_key=key)
            db.add(tag)
            db.flush()
            by_key[key] = tag.id
        found.append(by_key[key])
    return list(dict.fromkeys(found))


def register_tag_tools(mcp: MCPServer) -> None:
    @mcp.tool(
        name="list_tags",
        description="List the household's transaction tags, with how many visible transactions carry each.",
        annotations=READ_ONLY,
    )
    def list_tags() -> dict:
        def work():
            with mcp_db_session() as (db, _principal):
                counts = tags.transaction_counts(db)
                return {
                    "tags": [
                        {"id": t.id, "name": t.name, "color": t.color, "transaction_count": counts.get(t.id, 0)}
                        for t in tags.list_tags(db)
                    ]
                }

        return run_mcp_tool(work)
