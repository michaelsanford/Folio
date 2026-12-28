"""Per-request MCP principal context, scoped DB sessions, and safe tool error mapping."""
from __future__ import annotations

import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from decimal import Decimal
from typing import Any, TypeVar

from fastapi import HTTPException
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import BaseModel
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.core.actor import reset_current_actor, set_current_actor
from app.core.database import SessionLocal, get_db
from app.core.db_retry import is_write_conflict
from app.core.closed_accounts import AccountClosedError
from app.core.period_lock import PeriodClosedError
from app.services.tags import TagError
from app.services.bills.service import BillError
from app.core.visibility import clear_viewer, set_viewer, totals_scope
from app.services.mcp.oauth_service import SCOPE_WRITE, McpPrincipal

logger = logging.getLogger("folio.mcp")
T = TypeVar("T")

_current_principal: ContextVar[McpPrincipal | None] = ContextVar("folio_mcp_principal", default=None)


def set_mcp_principal(principal: McpPrincipal | None):
    return _current_principal.set(principal)


def reset_mcp_principal(token) -> None:
    _current_principal.reset(token)


def require_mcp_principal() -> McpPrincipal:
    principal = _current_principal.get()
    if principal is None:
        raise ToolError("Unauthenticated MCP request.")
    return principal


def serialize_value(value: Any, schema: type[BaseModel] | None = None) -> Any:
    """Recursively convert Pydantic models, ORM rows (via ``schema``), Decimals, dates, and enums to JSON-safe dicts/lists."""
    if schema is not None:
        if isinstance(value, (list, tuple)):
            return [serialize_value(v, schema=schema) for v in value]
        if value is None:
            return None
        if isinstance(value, BaseModel):
            return value.model_dump(mode="json")
        return schema.model_validate(value, from_attributes=True).model_dump(mode="json")
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json")
    if isinstance(value, dict):
        return {str(k): serialize_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [serialize_value(v) for v in value]
    if isinstance(value, Decimal):
        return float(value)
    if hasattr(value, "isoformat") and callable(value.isoformat):
        return value.isoformat()
    if hasattr(value, "value"):
        return value.value
    return value


@contextmanager
def open_db_session() -> Iterator[Session]:
    """Open a DB session, honoring FastAPI's ``get_db`` override in tests."""
    from app.main import app

    override = app.dependency_overrides.get(get_db)
    if override is not None:
        result = override()
        if hasattr(result, "__next__"):
            db = next(result)
            try:
                yield db
            finally:
                try:
                    next(result)
                except StopIteration:
                    pass
            return
        yield result
        return

    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def mcp_db_session(*, write: bool = False, totals: bool = False) -> Iterator[tuple[Session, McpPrincipal]]:
    """Open a DB session bound to the active MCP principal's actor, role, and visibility."""
    principal = require_mcp_principal()
    if write and (SCOPE_WRITE not in principal.scopes or not principal.actor.can_edit):
        raise PermissionError(
            "This connection has read-only access (mcp:write scope and edit role required)."
        )

    actor_token = set_current_actor(principal.actor.user_key)
    set_viewer(
        principal.actor.member_id, unrestricted=principal.actor.local, user_key=principal.actor.user_key
    )
    try:
        with open_db_session() as db:
            try:
                if totals:
                    with totals_scope():
                        yield db, principal
                else:
                    yield db, principal
            except BaseException:
                db.rollback()
                raise
    finally:
        clear_viewer()
        reset_current_actor(actor_token)


def run_mcp_tool(fn: Callable[[], T]) -> Any:
    """Execute a tool body and map domain/security errors into safe ``ToolError`` messages.

    ``fn`` closes its database session before returning, so it must serialize ORM
    rows itself (``serialize_value(row, schema=...)``) while the session is open:
    a relationship first read here would fail after the change was saved.
    """
    try:
        return serialize_value(fn())
    except ToolError:
        raise
    except PermissionError as exc:
        raise ToolError(str(exc)) from exc
    except PeriodClosedError as exc:
        raise ToolError(f"Closed year {exc.year}: {exc}") from exc
    except (TagError, BillError) as exc:
        raise ToolError(str(exc)) from exc
    except AccountClosedError as exc:
        raise ToolError(str(exc)) from exc
    except HTTPException as exc:
        detail = exc.detail
        if isinstance(detail, dict):
            msg = detail.get("message") or str(detail)
        else:
            msg = str(detail)
        raise ToolError(msg) from exc
    except ValueError as exc:
        raise ToolError(str(exc)) from exc
    except DBAPIError as exc:
        if is_write_conflict(exc):
            raise ToolError(
                "Concurrent write conflict while saving. Please retry this tool call."
            ) from exc
        logger.exception("Database error during MCP tool call")
        raise ToolError("Database error while executing tool.") from exc
    except Exception as exc:
        logger.exception("Unexpected error during MCP tool call")
        raise ToolError("Internal error while executing tool.") from exc
