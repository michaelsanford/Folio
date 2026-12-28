from logging import ERROR, getLogger
from contextlib import AsyncExitStack, asynccontextmanager
from ipaddress import ip_address
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from starlette.datastructures import MutableHeaders
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from app.core.config import settings, validate_production_settings, warn_ignored_s3_bucket
from app.core.logging import (
    EVENT_HTTP_5XX,
    RequestContextMiddleware,
    configure_logging,
    log_event,
)

# Before anything else logs: JSON lines at INFO with the request id.
configure_logging()

from app.core.database import SessionLocal, get_db  # noqa: E402
from app.core.db_retry import DbRetryMiddleware, is_write_conflict, write_conflict_response  # noqa: E402
from app.core.household import current_household_id  # noqa: E402
from app.core.receipt_store import ReceiptFileMissingError, ReceiptStorageError  # noqa: E402
from app.core.migrations import run_migrations  # noqa: E402
from app.core.security import (  # noqa: E402
    ORIGIN_FORBIDDEN_DETAIL,
    origin_header_valid,
)
from app.core.actor import authorize  # noqa: E402 - also registers the attribution listener
from app.core.visibility import totals_view  # noqa: E402 - also registers the visibility filter
from app.core.security_headers import build_csp, is_mcp_cross_origin_path, security_headers  # noqa: E402
from app.core.spa import mount_spa  # noqa: E402
import app.models  # noqa: F401,E402 - registers SQLAlchemy models with Base metadata

from app.api.auth import router as auth_router  # noqa: E402
from app.api.accounts import router as accounts_router  # noqa: E402
from app.api.reconciliation import router as reconciliation_router  # noqa: E402
from app.api.bootstrap import router as bootstrap_router  # noqa: E402
from app.api.categories import router as categories_router, seed_default_categories  # noqa: E402
from app.api.contribution_room import router as contribution_room_router  # noqa: E402
from app.api.transactions import router as transactions_router  # noqa: E402
from app.api.rules import router as rules_router, seed_default_rules  # noqa: E402
from app.api.ingestion import router as ingestion_router  # noqa: E402
from app.api.budgets import router as budgets_router  # noqa: E402
from app.api.analytics import router as analytics_router  # noqa: E402
from app.api.maintenance import router as maintenance_router  # noqa: E402
from app.api.investments import router as investments_router  # noqa: E402
from app.api.household import router as household_router  # noqa: E402
from app.api.goals import router as goals_router  # noqa: E402
from app.api.classification import router as classification_router  # noqa: E402
from app.api.preferences import router as preferences_router  # noqa: E402
from app.api.passkeys import router as passkeys_router  # noqa: E402
from app.api.people import router as people_router  # noqa: E402
from app.api.periods import router as periods_router  # noqa: E402
from app.api.receipts import router as receipts_router  # noqa: E402
from app.api.tags import router as tags_router  # noqa: E402
from app.services.tags import TagError  # noqa: E402
from app.api.bills import router as bills_router  # noqa: E402
from app.services.bills.service import BillError  # noqa: E402
from app.core.period_lock import PeriodClosedError  # noqa: E402 - also registers the lock listener
from app.core.closed_accounts import CLOSED_CODE, AccountClosedError  # noqa: E402 - also registers its listener

logger = getLogger("folio.app")



def seeding_needed(db: Session) -> bool:
    """Cheap check whether the default categories/rules seeders have work to do.

    Mirrors the seeders' own idempotency keys (category slug; upper-cased rule
    pattern whose category exists) with two single-column queries, so a seeded
    database does not load every category and rule as ORM objects on startup.
    """
    try:
        from app.api.categories import DEFAULT_CATEGORIES
        from app.api.rules import DEFAULT_RULES
        from app.models.category import Category
        from app.models.rule import CategorizationRule
    except ImportError:
        return True

    expected_slugs = {definition["slug"] for definition in DEFAULT_CATEGORIES}
    existing_slugs = set(db.scalars(select(Category.slug)))
    if not expected_slugs <= existing_slugs:
        return True

    patterns = {p.upper() for p in db.scalars(select(CategorizationRule.pattern)) if p}
    return any(
        rule["pattern"].upper() not in patterns and rule["category_slug"] in existing_slugs
        for rule in DEFAULT_RULES
    )


_mcp_runtime = None


def _get_mcp_runtime():
    """Lazily import and construct the MCP HTTP runtime only when enabled."""
    global _mcp_runtime
    if _mcp_runtime is None:
        from app.mcp.server import McpHttpRuntime

        _mcp_runtime = McpHttpRuntime()
    return _mcp_runtime


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Re-apply in case a server reconfigured logging after the app was imported.
    configure_logging()
    # Docker / local keep archives on disk; a bucket set there is ignored (with a warning).
    warn_ignored_s3_bucket()

    # Refuse to serve production traffic with development-grade secrets.
    problems = validate_production_settings()
    if problems:
        raise RuntimeError(
            "Refusing to start in production with unsafe configuration:\n  - "
            + "\n  - ".join(problems)
        )

    if not settings.SKIP_STARTUP_TASKS:
        # Local and Docker: bring the schema up to head. On AWS the deploy step
        # migrates and seeds; startup only refuses a database that is behind.
        run_migrations()

        if not settings.is_dsql:
            seed_defaults()

    async with AsyncExitStack() as stack:
        if settings.FOLIO_MCP_ENABLED:
            await stack.enter_async_context(_get_mcp_runtime().lifespan())
        yield


def seed_defaults_with(db: Session) -> None:
    """Add the default categories and rules that are missing (idempotent)."""
    current_household_id(db)
    db.commit()
    if seeding_needed(db):
        seed_default_categories(db)
        seed_default_rules(db)


def seed_defaults() -> None:
    db = SessionLocal()
    try:
        seed_defaults_with(db)
    finally:
        db.close()


# In production mode, disable public Swagger docs to prevent API surface scanning
is_prod = settings.is_production

app = FastAPI(
    title=settings.PROJECT_NAME,
    description="Folio - Self-hosted Personal Finance & Budgeting Engine",
    version="1.0.0",
    openapi_url=None if is_prod else f"{settings.API_V1_STR}/openapi.json",
    docs_url=None if is_prod else f"{settings.API_V1_STR}/docs",
    redoc_url=None if is_prod else f"{settings.API_V1_STR}/redoc",
    lifespan=lifespan,
)


@app.exception_handler(DBAPIError)
async def handle_database_error(request: Request, exc: DBAPIError):
    if is_write_conflict(exc):
        # Lost a race with another session: DbRetryMiddleware replays the request.
        request.state.db_conflict = True
        return write_conflict_response()
    return await handle_unhandled_exception(request, exc)


@app.exception_handler(PeriodClosedError)
async def handle_period_closed(request: Request, exc: PeriodClosedError):
    return JSONResponse(
        status_code=409,
        content={"detail": {"code": "period_closed", "message": str(exc), "year": exc.year}},
    )


@app.exception_handler(AccountClosedError)
async def handle_account_closed(request: Request, exc: AccountClosedError):
    return JSONResponse(status_code=409, content={"detail": {"code": CLOSED_CODE, "message": str(exc)}})


@app.exception_handler(TagError)
async def handle_tag_error(request: Request, exc: TagError):
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


@app.exception_handler(BillError)
async def handle_bill_error(request: Request, exc: BillError):
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


@app.exception_handler(ReceiptStorageError)
async def handle_receipt_storage(request: Request, exc: ReceiptStorageError):
    logger.warning("Receipt storage failed on %s", request.url.path, exc_info=exc)
    missing = isinstance(exc, ReceiptFileMissingError)
    message = "This file couldn't be found or read." if missing else "Receipts aren't available right now. Please try again."
    return JSONResponse(
        status_code=503, content={"detail": {"code": "receipts_unavailable", "message": message}}
    )


@app.exception_handler(Exception)
async def handle_unhandled_exception(request: Request, exc: Exception):
    """Log every unhandled error once, with its traceback; never leak details."""
    log_event(
        logger,
        ERROR,
        EVENT_HTTP_5XX,
        f"Unhandled error on {request.method} {request.url.path}",
        exc_info=(type(exc), exc, exc.__traceback__),
        status_code=500,
        method=request.method,
        path=request.url.path,
    )
    # Starlette sends this response from its outermost middleware, past
    # SecurityHeadersMiddleware, so the headers are set here.
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error"},
        headers=security_headers(request.url.path),
    )


def _build_csp() -> str:
    """Content-Security-Policy for the current settings (see core/security_headers)."""
    return build_csp()




class SecurityHeadersMiddleware:
    """Set the security headers from core/security_headers on every response.

    Pure ASGI and added outside the origin gate and CORS, so their own 403 and
    preflight responses carry the headers too. Cache-Control and the
    Content-Security-Policy are set only when the route did not set its own.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        values = security_headers(scope.get("path", ""))

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                message["headers"] = list(message.get("headers", []))
                headers = MutableHeaders(scope=message)
                for name, value in values.items():
                    # A route may set its own caching, or a stricter policy (receipt files).
                    if name in ("Cache-Control", "Content-Security-Policy") and name in headers:
                        continue
                    headers[name] = value
            await send(message)

        await self.app(scope, receive, send_with_headers)


def _is_loopback(host: str | None) -> bool:
    if not host:
        return False
    try:
        return ip_address(host).is_loopback
    except ValueError:
        return False


class OriginVerifyMiddleware:
    """Reject requests that did not come through CloudFront, on every path.

    Active only when an origin secret is configured. The single exception is the
    in-container health probe: GET/HEAD /api/health from a loopback address that
    is not a proxied Lambda invocation. The Lambda Web Adapter readiness check
    and the Docker HEALTHCHECK call it locally without the header. Proxied
    invocations also arrive from loopback (the adapter forwards them over
    localhost) but carry x-amzn-request-context, so a direct Function URL hit on
    /api/health is still rejected.
    """

    HEALTH_PATH = "/api/health"

    def __init__(self, app):
        self.app = app

    def _exempt(self, scope, headers: dict[str, str]) -> bool:
        client = scope.get("client")
        return (
            scope.get("path") == self.HEALTH_PATH
            and scope.get("method") in ("GET", "HEAD")
            and _is_loopback(client[0] if client else None)
            and "x-amzn-request-context" not in headers
        )

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not settings.FOLIO_ORIGIN_VERIFY_SECRET:
            await self.app(scope, receive, send)
            return
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        presented = {"X-Folio-Origin-Verify": headers.get("x-folio-origin-verify", "")}
        if origin_header_valid(presented) or self._exempt(scope, headers):
            await self.app(scope, receive, send)
            return
        response = JSONResponse(status_code=403, content={"detail": ORIGIN_FORBIDDEN_DETAIL})
        await response(scope, receive, send)


class McpCorsMiddleware:
    """Apply permissive, credential-free CORS strictly to public MCP/OAuth endpoints.

    ChatGPT, Claude (web/Desktop), and browser MCP inspectors call /mcp,
    /.well-known/oauth-*, /oauth/token, /oauth/register, and /oauth/revoke
    cross-origin using Authorization: Bearer tokens (never cookies).
    """

    _CORS_HEADERS = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": (
            "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID"
        ),
        "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate, MCP-Protocol-Version",
        "Access-Control-Max-Age": "600",
    }

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not settings.FOLIO_MCP_ENABLED:
            await self.app(scope, receive, send)
            return
        path = scope.get("path", "")
        if not is_mcp_cross_origin_path(path):
            await self.app(scope, receive, send)
            return
        if scope.get("method") == "OPTIONS":
            response = Response(status_code=204, headers=self._CORS_HEADERS)
            await response(scope, receive, send)
            return

        async def send_with_cors(message):
            if message["type"] == "http.response.start":
                message["headers"] = list(message.get("headers", []))
                headers = MutableHeaders(scope=message)
                for name, value in self._CORS_HEADERS.items():
                    headers[name] = value
            await send(message)

        await self.app(scope, receive, send_with_cors)


class McpEndpointMiddleware:
    """Dispatch exact /mcp and /mcp/ directly to the Streamable HTTP ASGI runtime.

    Avoids Starlette Mount's 307 trailing-slash redirect on POST /mcp, which
    causes remote MCP clients to drop Authorization headers.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("path", "") not in ("/mcp", "/mcp/"):
            await self.app(scope, receive, send)
            return
        if not settings.FOLIO_MCP_ENABLED:
            response = JSONResponse(status_code=404, content={"detail": "Not Found"})
            await response(scope, receive, send)
            return
        await _get_mcp_runtime().handle_asgi(scope, receive, send)


# Innermost: replays a request whose write lost a race with another session
# (core/db_retry.py).
app.add_middleware(DbRetryMiddleware)
# Dispatch /mcp and /mcp/ directly without a 307 trailing-slash redirect.
app.add_middleware(McpEndpointMiddleware)
# CORS configuration for the SPA/API.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"],
    allow_headers=["*"],
)
# Scoped CORS for MCP/OAuth discovery & token endpoints (outside CORSMiddleware
# so OPTIONS preflights return 204 even when CORS_ORIGINS is empty in prod).
app.add_middleware(McpCorsMiddleware)
# Added last = outermost: the request id is bound (and the request logged)
# first, then the security headers, then the origin gate.
app.add_middleware(OriginVerifyMiddleware)
app.add_middleware(SecurityHeadersMiddleware)
app.add_middleware(RequestContextMiddleware)

# Public Auth router
app.include_router(auth_router, prefix=settings.API_V1_STR)

# Protected API routers: signed in, enabled, and allowed by role (core/actor.py).
# Budgets, analytics and goals return sums: they also count accounts others
# share as "totals only" (core/visibility.py).
app.include_router(accounts_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(reconciliation_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(categories_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(transactions_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(rules_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(ingestion_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(budgets_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize), Depends(totals_view)])
app.include_router(analytics_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize), Depends(totals_view)])
app.include_router(maintenance_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(investments_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(household_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(goals_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize), Depends(totals_view)])
app.include_router(classification_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(contribution_room_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(bootstrap_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(preferences_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(passkeys_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(people_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(periods_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(tags_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(receipts_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])
app.include_router(bills_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)])

# OAuth 2.1 discovery/token/revocation and MCP access API (enabled by default;
# skipped when FOLIO_MCP_ENABLED=false).
def mount_mcp_routes(target_app: FastAPI) -> bool:
    """Register OAuth 2.1 public & authenticated MCP access routes (idempotent)."""
    if getattr(target_app.state, "mcp_routes_mounted", False):
        return False
    from app.api.oauth import api_router as oauth_api_router, public_router as oauth_public_router

    target_app.include_router(oauth_public_router)
    target_app.include_router(
        oauth_api_router, prefix=settings.API_V1_STR, dependencies=[Depends(authorize)]
    )
    # Ensure the SPA catch-all stays last if mount_spa already ran.
    spa_routes = [r for r in target_app.router.routes if getattr(r, "path", None) == "/{full_path:path}"]
    if spa_routes:
        other_routes = [r for r in target_app.router.routes if getattr(r, "path", None) != "/{full_path:path}"]
        target_app.router.routes[:] = other_routes + spa_routes
    target_app.state.mcp_routes_mounted = True
    return True


if settings.FOLIO_MCP_ENABLED:
    mount_mcp_routes(app)


@app.api_route("/api/health", methods=["GET", "HEAD"], tags=["Health"])
def health_check(db: Session = Depends(get_db)):
    """Liveness/readiness: the database must answer a trivial query.

    Auth mode is not reported here; the SPA reads it from /api/auth/status.
    """
    try:
        db.execute(text("SELECT 1")).scalar_one()
    except Exception:
        logger.exception("Health check database query failed")
        return JSONResponse(
            status_code=503,
            content={"status": "unhealthy", "service": settings.PROJECT_NAME, "database": "unavailable"},
        )
    return {
        "status": "healthy",
        "service": settings.PROJECT_NAME,
        "database": "dsql" if settings.is_dsql else "postgres",
    }


# Static SPA mounting for production single-container deployment
STATIC_DIR = Path("/app/static")
if not STATIC_DIR.exists():
    STATIC_DIR = Path(__file__).resolve().parent.parent / "static"
if not STATIC_DIR.exists():
    STATIC_DIR = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"

mount_spa(app, STATIC_DIR)
