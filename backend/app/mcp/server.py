"""Folio stateless Streamable HTTP MCP server & Bearer authentication wrapper."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import AsyncIterator

from mcp.server import MCPServer
from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import JSONResponse

from app.mcp.context import open_db_session, reset_mcp_principal, set_mcp_principal
from app.mcp.prompts import register_prompts
from app.mcp.resources import register_resources
from app.mcp.tools.accounts import register_account_tools
from app.mcp.tools.analysis import register_analysis_tools
from app.mcp.tools.bills import register_bill_tools
from app.mcp.tools.budgets import register_budget_tools
from app.mcp.tools.categories import register_category_tools
from app.mcp.tools.classification import register_classification_tools
from app.mcp.tools.goals import register_goal_tools
from app.mcp.tools.imports import register_import_tools
from app.mcp.tools.investments import register_investment_tools
from app.mcp.tools.overview import register_overview_tools
from app.mcp.tools.tags import register_tag_tools
from app.mcp.tools.transactions import register_transaction_tools
from app.services.mcp.oauth_service import (
    OAuthError,
    authenticate_mcp_token,
    mcp_resource_url,
    resolve_public_base_url,
    www_authenticate_header,
)

logger = logging.getLogger("folio.mcp")

SERVER_INSTRUCTIONS = (
    "Folio is a self-hosted Canadian/North American household personal finance tracker. "
    "All amounts are decimal dollars (exact cents stored server-side). "
    "Transaction signs: expenses/outflows are negative, income/inflows are positive. "
    "Liability balances (credit cards, loans, lines of credit, mortgages) are stored as positive amounts owed. "
    "Closed tax years are immutable — check list_closed_years before modifying historical transactions. "
    "Household privacy settings (PRIVATE / TOTALS / HOUSEHOLD) and role permissions (OWNER / MEMBER / VIEWER) "
    "are enforced strictly on every call. Write operations require mcp:write scope and an edit-capable role. "
    "For spending questions prefer analyze_spending over paging through search_transactions. "
    "Tools with confirm or dry_run preview by default: show the user the preview and get their agreement "
    "before calling again to apply it."
)


def create_mcp_server() -> MCPServer:
    mcp = MCPServer(
        name="Folio",
        title="Folio Personal Finance",
        description="Inspect and manage household accounts, transactions, budgets, loans, goals, CRA limits, and investments.",
        instructions=SERVER_INSTRUCTIONS,
        version="1.0.0",
    )
    register_overview_tools(mcp)
    register_account_tools(mcp)
    register_transaction_tools(mcp)
    register_tag_tools(mcp)
    register_classification_tools(mcp)
    register_category_tools(mcp)
    register_budget_tools(mcp)
    register_bill_tools(mcp)
    register_goal_tools(mcp)
    register_investment_tools(mcp)
    register_analysis_tools(mcp)
    register_import_tools(mcp)
    register_resources(mcp)
    register_prompts(mcp)
    return mcp


class McpHttpRuntime:
    """Manages a stateless Streamable HTTP session manager bound to FastAPI's lifespan.

    Recreates ``StreamableHTTPSessionManager`` per lifespan start so repeated
    test-client contexts never fail with ``run() can only be called once``.
    """

    def __init__(self) -> None:
        self.server = create_mcp_server()
        self.session_manager: StreamableHTTPSessionManager | None = None

    @asynccontextmanager
    async def lifespan(self) -> AsyncIterator[None]:
        # DNS rebinding protection is disabled here because requests arrive via
        # CloudFront + OriginVerifyMiddleware or authenticated Bearer tokens,
        # and Lambda Function URLs rewrite Host.
        security = TransportSecuritySettings(enable_dns_rebinding_protection=False)
        manager = StreamableHTTPSessionManager(
            app=self.server._lowlevel_server,
            json_response=True,
            stateless=True,
            security_settings=security,
        )
        self.session_manager = manager
        async with manager.run():
            yield
        self.session_manager = None

    async def handle_asgi(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            return

        request = Request(scope, receive)
        public_base = resolve_public_base_url(request)
        expected_resource = mcp_resource_url(public_base)

        # Strictly require Authorization: Bearer <token>.
        # Ambient folio_session cookies are intentionally ignored on /mcp.
        auth_header = request.headers.get("authorization") or ""
        if not auth_header.lower().startswith("bearer "):
            response = JSONResponse(
                status_code=401,
                content={
                    "error": "invalid_token",
                    "error_description": "Authorization: Bearer token is required for MCP access.",
                },
                headers={"WWW-Authenticate": www_authenticate_header(public_base)},
            )
            await response(scope, receive, send)
            return

        raw_token = auth_header[7:].strip()
        try:
            with open_db_session() as db:
                principal = authenticate_mcp_token(db, raw_token, expected_resource=expected_resource)
        except OAuthError as exc:
            response = JSONResponse(
                status_code=401,
                content={"error": exc.error, "error_description": exc.description},
                headers={
                    "WWW-Authenticate": www_authenticate_header(
                        public_base,
                        error=exc.error,
                        description=exc.description,
                    )
                },
            )
            await response(scope, receive, send)
            return

        manager = self.session_manager
        if manager is None:
            response = JSONResponse(
                status_code=503,
                content={"error": "server_unavailable", "error_description": "MCP runtime not initialized."},
            )
            await response(scope, receive, send)
            return

        # Rewrite path to "/" so /mcp and /mcp/ behave identically with zero 307 redirect.
        rewritten_scope = dict(scope)
        rewritten_scope["path"] = "/"
        rewritten_scope["raw_path"] = b"/"

        token = set_mcp_principal(principal)
        try:
            await manager.handle_request(rewritten_scope, receive, send)
        finally:
            reset_mcp_principal(token)
