"""Built-in OAuth 2.1 Authorization Server, DCR clients, and PAT management.

Designed to work with ChatGPT, Claude (web/Desktop/Code), and Antigravity/Gemini
without modifying the Cognito User Pool or introducing a Hosted UI domain.
Clients register via RFC 7591 Dynamic Client Registration (``/oauth/register``)
or authenticate with Personal Access Tokens (``folio_pat_...``); outbound CIMD
metadata fetching is intentionally disabled to eliminate SSRF exposure.
All secrets (auth codes, access tokens, refresh tokens, PATs, client secrets)
are stored strictly as SHA-256 hex digests.
"""
from __future__ import annotations

import base64
import hashlib
import logging
import re
import secrets
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from fastapi import HTTPException, Request, status
from sqlalchemy import case, delete, exists, func, or_, select, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session, aliased

from app.core.actor import COGNITO_PREFIX, Actor
from app.core.clock import household_zone
from app.core.config import settings
from app.core.db_retry import is_write_conflict, retry_on_conflict
from app.core.rate_limit import SlidingWindowLimiter
from app.models.app_user import AppRole, AppUser, AppUserStatus
from app.models.mcp_oauth import McpToken, OAuthAuthCode, OAuthClient

logger = logging.getLogger("folio.mcp.oauth")

SCOPE_READ = "mcp:read"
SCOPE_WRITE = "mcp:write"
ALL_SCOPES: tuple[str, ...] = (SCOPE_READ, SCOPE_WRITE)

TOKEN_KIND_OAUTH_ACCESS = "oauth_access"
TOKEN_KIND_OAUTH_REFRESH = "oauth_refresh"
TOKEN_KIND_PAT = "pat"

PREFIX_ACCESS = "folio_oat_"
PREFIX_REFRESH = "folio_ort_"
PREFIX_PAT = "folio_pat_"
PREFIX_AUTH_CODE = "folio_oac_"

DCR_MAX_REDIRECT_URIS = 10
DCR_MAX_ACTIVE_CLIENTS = 200
# A registration nobody approved within this time was abandoned, or was spam.
DCR_UNAUTHORIZED_TTL = timedelta(hours=1)
# How long a token row outlives its grant. Until it goes, its client stays
# registered, so an assistant that lapsed or was disconnected can reconnect.
DEAD_TOKEN_RETENTION = timedelta(days=30)
CLEANUP_BATCH = 500
CLEANUP_INTERVAL_SECONDS = 3600
LAST_USED_THROTTLE = timedelta(minutes=5)

_HOST_RE = re.compile(r"^[A-Za-z0-9.\[\]-]+(?::[0-9]{1,5})?$")
# Host names, IPv4 or bracketed IPv6, with an optional port. Nothing else may
# appear where the consent screen reads the destination: no user info, no
# percent-encoding.
_REDIRECT_AUTHORITY_RE = re.compile(r"(?:[A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])(?::[0-9]{1,5})?")
# Printable ASCII except the backslash, which browsers read as a slash.
_REDIRECT_CHARS_RE = re.compile(r"[!-\[\]-~]+")
_dcr_limiter = SlidingWindowLimiter(max_attempts=20, window_seconds=3600)
# When the next cleanup is due, on the monotonic clock.
_cleanup = {"due": 0.0}


class OAuthError(Exception):
    """RFC 6749 error serialized directly to ``{"error", "error_description"}``."""

    def __init__(self, error: str, description: str, status_code: int = 400):
        super().__init__(description)
        self.error = error
        self.description = description
        self.status_code = status_code


@dataclass(frozen=True)
class McpPrincipal:
    actor: Actor
    scopes: frozenset[str]
    token_id: str
    label: str

    @property
    def can_write(self) -> bool:
        return SCOPE_WRITE in self.scopes and self.actor.can_edit


def _busy_error() -> OAuthError:
    return OAuthError(
        "temporarily_unavailable",
        "The server was busy and nothing was saved. Please try again.",
        status_code=503,
    )


def _save_with_retry(db: Session, work: Callable[[], None]) -> None:
    """Run ``work()`` (read, change and commit) again after a write conflict.

    ``/oauth/*`` is outside ``DbRetryMiddleware``, so these routes retry here.
    When every attempt loses, the caller gets a 503, never a false success.
    The ``/api`` functions below use a plain ``db.commit()`` instead: the
    middleware replays their whole request.
    """
    try:
        retry_on_conflict(db, work)
    except DBAPIError as exc:
        if not is_write_conflict(exc):
            raise
        raise _busy_error() from exc


def _utcnow() -> datetime:
    """Naive UTC timestamp matching Folio's SQLAlchemy ``DateTime`` columns."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def hash_token(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def mint_opaque_token(prefix: str) -> tuple[str, str, str]:
    """Return ``(raw_token, sha256_hex, safe_display_prefix)``."""
    raw = f"{prefix}{secrets.token_urlsafe(32)}"
    return raw, hash_token(raw), raw[:16]


def verify_pkce_s256(verifier: str, challenge: str) -> bool:
    if not verifier or not challenge or not (43 <= len(verifier) <= 128):
        return False
    try:
        digest = hashlib.sha256(verifier.encode("ascii")).digest()
    except UnicodeEncodeError:
        return False
    computed = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return secrets.compare_digest(computed, challenge)


def normalize_resource(url: str | None) -> str | None:
    if not url:
        return None
    cleaned = url.strip()
    if not cleaned:
        return None
    return cleaned.rstrip("/")


def resolve_public_base_url(request: Request) -> str:
    """Canonical external origin for OAuth metadata & ``WWW-Authenticate``."""
    if settings.FOLIO_PUBLIC_URL:
        return settings.FOLIO_PUBLIC_URL.rstrip("/")

    forwarded_host = (request.headers.get("x-forwarded-host") or "").split(",")[0].strip()
    if settings.FOLIO_ORIGIN_VERIFY_SECRET and forwarded_host and _HOST_RE.fullmatch(forwarded_host):
        return f"https://{forwarded_host}"

    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    scheme = forwarded_proto if forwarded_proto in ("http", "https") else request.url.scheme
    if forwarded_host and _HOST_RE.fullmatch(forwarded_host):
        return f"{scheme}://{forwarded_host}"

    return str(request.base_url).rstrip("/")


def mcp_resource_url(public_base: str) -> str:
    return f"{public_base.rstrip('/')}/mcp"


def protected_resource_metadata(public_base: str) -> dict[str, Any]:
    base = public_base.rstrip("/")
    return {
        "resource": mcp_resource_url(base),
        "authorization_servers": [base],
        "scopes_supported": list(ALL_SCOPES),
        "bearer_methods_supported": ["header"],
        "resource_name": settings.PROJECT_NAME,
    }


def authorization_server_metadata(public_base: str) -> dict[str, Any]:
    base = public_base.rstrip("/")
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/oauth/authorize",
        "token_endpoint": f"{base}/oauth/token",
        "registration_endpoint": f"{base}/oauth/register",
        "revocation_endpoint": f"{base}/oauth/revoke",
        "response_types_supported": ["code"],
        "response_modes_supported": ["query"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "revocation_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "scopes_supported": list(ALL_SCOPES),
        "client_id_metadata_document_supported": False,
    }


def www_authenticate_header(public_base: str, *, error: str | None = None, description: str | None = None, scope: str = SCOPE_READ) -> str:
    meta_url = f"{public_base.rstrip('/')}/.well-known/oauth-protected-resource"
    parts = [f'resource_metadata="{meta_url}"', f'scope="{scope}"']
    if error:
        parts.insert(0, f'error="{error}"')
    if description:
        safe_desc = description.replace('"', "'")[:160]
        parts.append(f'error_description="{safe_desc}"')
    return "Bearer " + ", ".join(parts)


def validate_redirect_uri(uri: str) -> bool:
    """Allow HTTPS redirect URIs or RFC 8252 loopback HTTP URIs.

    Only what every browser and ``urlsplit`` read the same way passes, so the
    host shown on the consent screen is where the browser really goes.
    """
    if not isinstance(uri, str) or len(uri) > 1024 or "*" in uri or not _REDIRECT_CHARS_RE.fullmatch(uri):
        return False
    try:
        parsed = urlsplit(uri)
    except ValueError:
        return False
    if parsed.fragment or not parsed.hostname or not _REDIRECT_AUTHORITY_RE.fullmatch(parsed.netloc):
        return False
    if parsed.scheme == "https":
        return True
    return parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "localhost", "::1")


def resolve_or_fetch_client(db: Session, client_id: str) -> OAuthClient:
    if not client_id or len(client_id) > 512:
        raise OAuthError("invalid_client", "Missing or invalid client_id.")
    client = db.get(OAuthClient, client_id)
    if client is None:
        raise OAuthError("invalid_client", "Unknown client_id. Register via /oauth/register.")
    return client


def _has_live_grant(now: datetime):
    """Whether an OAuthClient still has access, or is about to collect it."""
    token = exists().where(
        McpToken.client_id == OAuthClient.client_id,
        McpToken.revoked_at.is_(None),
        or_(McpToken.expires_at.is_(None), McpToken.expires_at > now),
    )
    code = exists().where(
        OAuthAuthCode.client_id == OAuthClient.client_id,
        OAuthAuthCode.consumed_at.is_(None),
        OAuthAuthCode.expires_at > now,
    )
    return or_(token, code)


def _make_room_for_client(db: Session, now: datetime) -> None:
    """Drop abandoned registrations; at the cap, the oldest one without access.

    Registration is open to anyone, so refusing at the cap would let a stranger
    block new connections. Clients nobody ever approved go before those whose
    access lapsed, and one with a live grant is never dropped.
    """
    dynamic = OAuthClient.is_cimd.is_(False)
    ever_authorized = exists().where(McpToken.client_id == OAuthClient.client_id)
    live = _has_live_grant(now)
    db.execute(
        delete(OAuthClient)
        .where(dynamic, OAuthClient.created_at < now - DCR_UNAUTHORIZED_TTL, ~ever_authorized, ~live)
        .execution_options(synchronize_session=False)
    )
    count = db.scalar(select(func.count()).select_from(OAuthClient).where(dynamic)) or 0
    excess = count - DCR_MAX_ACTIVE_CLIENTS + 1
    if excess <= 0:
        return
    evicted = db.scalars(
        select(OAuthClient.client_id)
        .where(dynamic, ~live)
        .order_by(case((ever_authorized, 1), else_=0), OAuthClient.created_at)
        .limit(excess)
    ).all()
    if len(evicted) < excess:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Dynamic client registration limit reached.",
        )
    db.execute(
        delete(OAuthClient)
        .where(OAuthClient.client_id.in_(evicted))
        .execution_options(synchronize_session=False)
    )


def delete_dead_tokens(db: Session, limit: int = CLEANUP_BATCH) -> int:
    """Delete up to ``limit`` token rows, and as many codes, that no longer do anything.

    A rotated refresh token stays for as long as anything in its family works:
    seeing it again means it was copied, and is what revokes the family.
    """
    now = _utcnow()
    before = now - DEAD_TOKEN_RETENTION
    relative = aliased(McpToken)
    family_is_live = exists().where(
        relative.family_id == McpToken.family_id,
        relative.revoked_at.is_(None),
        or_(relative.expires_at.is_(None), relative.expires_at > now),
    )
    tokens = db.scalars(
        select(McpToken.id)
        .where(
            or_(McpToken.revoked_at < before, McpToken.expires_at < before),
            or_(McpToken.token_kind != TOKEN_KIND_OAUTH_REFRESH, ~family_is_live),
        )
        .limit(limit)
    ).all()
    codes = db.scalars(
        select(OAuthAuthCode.code_hash).where(OAuthAuthCode.expires_at < before).limit(limit)
    ).all()
    if tokens:
        db.execute(delete(McpToken).where(McpToken.id.in_(tokens)).execution_options(synchronize_session=False))
    if codes:
        db.execute(
            delete(OAuthAuthCode)
            .where(OAuthAuthCode.code_hash.in_(codes))
            .execution_options(synchronize_session=False)
        )
    db.commit()
    return len(tokens) + len(codes)


def _clean_up_now_and_then(db: Session) -> None:
    """Best effort, at most hourly per process, after a request that saved its own work."""
    if time.monotonic() < _cleanup["due"]:
        return
    _cleanup["due"] = time.monotonic() + CLEANUP_INTERVAL_SECONDS
    try:
        delete_dead_tokens(db)
    except DBAPIError:
        db.rollback()
        logger.info("Token cleanup skipped", exc_info=True)


def register_dynamic_client(db: Session, payload: dict[str, Any], client_ip: str) -> dict[str, Any]:
    allowed, retry_after = _dcr_limiter.check(client_ip)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many client registrations. Try again later.",
            headers={"Retry-After": str(retry_after)},
        )
    _dcr_limiter.record_failure(client_ip)

    redirect_uris = payload.get("redirect_uris")
    if (
        not isinstance(redirect_uris, list)
        or not (1 <= len(redirect_uris) <= DCR_MAX_REDIRECT_URIS)
        or not all(isinstance(u, str) and validate_redirect_uri(u) for u in redirect_uris)
    ):
        raise OAuthError("invalid_redirect_uri", "redirect_uris must be 1-10 HTTPS or loopback HTTP URIs.")

    client_name = str(payload.get("client_name") or "MCP Client").strip()[:200] or "MCP Client"
    auth_method = str(payload.get("token_endpoint_auth_method") or "none").strip()
    if auth_method not in ("none", "client_secret_post", "client_secret_basic"):
        auth_method = "none"

    client_id = f"folio_cli_{uuid.uuid4().hex}"
    client_secret: str | None = None
    secret_hash: str | None = None
    if auth_method in ("client_secret_post", "client_secret_basic"):
        client_secret = f"folio_cs_{secrets.token_urlsafe(32)}"
        secret_hash = hash_token(client_secret)

    now = _utcnow()

    def save() -> None:
        _make_room_for_client(db, now)
        db.add(OAuthClient(
            client_id=client_id,
            client_name=client_name,
            redirect_uris=redirect_uris,
            token_endpoint_auth_method=auth_method,
            client_secret_hash=secret_hash,
            is_cimd=False,
            created_at=now,
            last_used_at=now,
        ))
        db.commit()

    _save_with_retry(db, save)
    _clean_up_now_and_then(db)

    response: dict[str, Any] = {
        "client_id": client_id,
        "client_id_issued_at": int(now.replace(tzinfo=timezone.utc).timestamp()),
        "client_name": client_name,
        "redirect_uris": redirect_uris,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "token_endpoint_auth_method": auth_method,
        "scope": " ".join(ALL_SCOPES),
    }
    if client_secret is not None:
        response["client_secret"] = client_secret
        response["client_secret_expires_at"] = 0
    return response


def reset_dcr_limiter() -> None:
    """Clear the in-process DCR rate limiter and cleanup timer (used by tests)."""
    _dcr_limiter.clear()
    _cleanup["due"] = 0.0


def parse_scopes(raw_scope: str | None) -> list[str]:
    if not raw_scope:
        return [SCOPE_READ]
    requested = [s.strip() for s in raw_scope.split() if s.strip() in ALL_SCOPES]
    # Keep canonical ordering and always include mcp:read.
    result = [SCOPE_READ]
    if SCOPE_WRITE in requested:
        result.append(SCOPE_WRITE)
    return result


def validate_authorize_params(
    db: Session,
    *,
    response_type: str,
    client_id: str,
    redirect_uri: str,
    code_challenge: str,
    code_challenge_method: str,
    scope: str | None,
    resource: str | None,
    public_base: str,
) -> tuple[OAuthClient, list[str], str | None]:
    if response_type != "code":
        raise OAuthError("unsupported_response_type", "Only response_type=code is supported.")
    client = resolve_or_fetch_client(db, client_id)
    # Checked again here: a client may have registered before the rules got stricter.
    if redirect_uri not in (client.redirect_uris or []) or not validate_redirect_uri(redirect_uri):
        raise OAuthError("invalid_redirect_uri", "redirect_uri is not registered for this client, or is not allowed.")
    if code_challenge_method != "S256":
        raise OAuthError("invalid_request", "PKCE code_challenge_method must be S256.")
    if not code_challenge or not (43 <= len(code_challenge) <= 128):
        raise OAuthError("invalid_request", "Missing or invalid PKCE code_challenge.")

    norm_resource = normalize_resource(resource)
    expected = normalize_resource(mcp_resource_url(public_base))
    if norm_resource and norm_resource != expected:
        raise OAuthError("invalid_target", f"Unsupported resource identifier; expected {expected}.")

    return client, parse_scopes(scope), norm_resource


def build_authorize_context(
    db: Session,
    actor: Actor,
    *,
    response_type: str,
    client_id: str,
    redirect_uri: str,
    code_challenge: str,
    code_challenge_method: str,
    scope: str | None,
    resource: str | None,
    state: str | None,
    public_base: str,
) -> dict[str, Any]:
    client, requested_scopes, norm_resource = validate_authorize_params(
        db,
        response_type=response_type,
        client_id=client_id,
        redirect_uri=redirect_uri,
        code_challenge=code_challenge,
        code_challenge_method=code_challenge_method,
        scope=scope,
        resource=resource,
        public_base=public_base,
    )
    # validate_redirect_uri leaves nothing but host[:port] here.
    redirect_host = urlsplit(redirect_uri).netloc.lower()
    return {
        "client_id": client.client_id,
        "client_name": client.client_name,
        "is_cimd": bool(client.is_cimd),
        "redirect_uri": redirect_uri,
        "redirect_host": redirect_host,
        "requested_scopes": requested_scopes,
        "can_grant_write": actor.can_edit,
        "resource": norm_resource or mcp_resource_url(public_base),
        "state": state,
        "user_label": actor.display_name or actor.email or "Household owner",
        "user_role": actor.role,
    }


def _append_query_params(uri: str, params: dict[str, str]) -> str:
    parts = urlsplit(uri)
    existing = dict(parse_qsl(parts.query, keep_blank_values=True))
    existing.update(params)
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(existing), ""))


def decide_authorization(
    db: Session,
    actor: Actor,
    *,
    approved: bool,
    response_type: str,
    client_id: str,
    redirect_uri: str,
    code_challenge: str,
    code_challenge_method: str,
    granted_scopes: list[str],
    resource: str | None,
    state: str | None,
    public_base: str,
) -> str:
    client, _requested, norm_resource = validate_authorize_params(
        db,
        response_type=response_type,
        client_id=client_id,
        redirect_uri=redirect_uri,
        code_challenge=code_challenge,
        code_challenge_method=code_challenge_method,
        scope=" ".join(granted_scopes),
        resource=resource,
        public_base=public_base,
    )
    if not approved:
        params: dict[str, str] = {"error": "access_denied"}
        if state:
            params["state"] = state
        return _append_query_params(redirect_uri, params)

    effective_scopes = [SCOPE_READ]
    if SCOPE_WRITE in granted_scopes and actor.can_edit:
        effective_scopes.append(SCOPE_WRITE)

    raw_code, code_hash, _prefix = mint_opaque_token(PREFIX_AUTH_CODE)
    now = _utcnow()
    row = OAuthAuthCode(
        code_hash=code_hash,
        client_id=client.client_id,
        user_key=actor.user_key,
        redirect_uri=redirect_uri,
        scopes=" ".join(effective_scopes),
        code_challenge=code_challenge,
        code_challenge_method="S256",
        resource=norm_resource,
        expires_at=now + timedelta(seconds=settings.MCP_AUTH_CODE_TTL_SECONDS),
        consumed_at=None,
        created_at=now,
    )
    client.last_used_at = now
    db.add(row)
    db.commit()

    params = {"code": raw_code}
    if state:
        params["state"] = state
    return _append_query_params(redirect_uri, params)


def _verify_client_auth(client: OAuthClient, client_secret: str | None) -> None:
    if client.token_endpoint_auth_method == "none":
        return
    if not client_secret or not client.client_secret_hash:
        raise OAuthError("invalid_client", "Client authentication required.", status_code=401)
    if not secrets.compare_digest(hash_token(client_secret), client.client_secret_hash):
        raise OAuthError("invalid_client", "Invalid client credentials.", status_code=401)


def _resolve_user_actor(db: Session, user_key: str) -> Actor:
    if not user_key.startswith(COGNITO_PREFIX):
        # The local passphrase owner, who only exists while the passphrase is
        # the way to sign in. A token left from before the move to individual
        # sign-ins must not keep full access to everyone's accounts.
        if settings.is_cognito_enabled:
            raise OAuthError("invalid_grant", "This sign-in is no longer valid here.")
        row = db.get(AppUser, user_key)
        if row is not None and row.status == AppUserStatus.DISABLED.value:
            raise OAuthError("invalid_grant", "This account has been disabled.")
        return Actor(
            user_key=user_key,
            role=AppRole.OWNER.value,
            status=AppUserStatus.ACTIVE.value,
            display_name=row.display_name if row else None,
            member_id=row.member_id if row else None,
            local=True,
        )
    row = db.get(AppUser, user_key)
    if row is None:
        raise OAuthError("invalid_grant", "User account no longer exists.")
    if row.status == AppUserStatus.DISABLED.value:
        raise OAuthError("invalid_grant", "This account has been disabled.")
    return Actor(
        user_key=row.user_key,
        role=row.role,
        status=row.status,
        email=row.email,
        display_name=row.display_name,
        member_id=row.member_id,
        local=False,
    )


def _issue_oauth_token_pair(
    db: Session,
    *,
    client: OAuthClient,
    user_key: str,
    scopes: str,
    resource: str | None,
    family_id: str,
) -> dict[str, Any]:
    now = _utcnow()
    raw_access, access_hash, access_prefix = mint_opaque_token(PREFIX_ACCESS)
    raw_refresh, refresh_hash, refresh_prefix = mint_opaque_token(PREFIX_REFRESH)
    access_ttl = settings.MCP_ACCESS_TOKEN_TTL_SECONDS
    refresh_ttl = timedelta(days=settings.MCP_REFRESH_TOKEN_TTL_DAYS)

    access_row = McpToken(
        id=str(uuid.uuid4()),
        token_hash=access_hash,
        token_prefix=access_prefix,
        token_kind=TOKEN_KIND_OAUTH_ACCESS,
        family_id=family_id,
        user_key=user_key,
        client_id=client.client_id,
        label=client.client_name[:120],
        scopes=scopes,
        resource=resource,
        expires_at=now + timedelta(seconds=access_ttl),
        last_used_at=None,
        revoked_at=None,
        created_at=now,
    )
    refresh_row = McpToken(
        id=str(uuid.uuid4()),
        token_hash=refresh_hash,
        token_prefix=refresh_prefix,
        token_kind=TOKEN_KIND_OAUTH_REFRESH,
        family_id=family_id,
        user_key=user_key,
        client_id=client.client_id,
        label=client.client_name[:120],
        scopes=scopes,
        resource=resource,
        expires_at=now + refresh_ttl,
        last_used_at=None,
        revoked_at=None,
        created_at=now,
    )
    client.last_used_at = now
    db.add(access_row)
    db.add(refresh_row)
    return {
        "access_token": raw_access,
        "token_type": "Bearer",
        "expires_in": access_ttl,
        "refresh_token": raw_refresh,
        "scope": scopes,
    }


def _revoke_family(db: Session, family_id: str) -> None:
    """Revoke and commit every live token of one connected app."""
    now = _utcnow()
    db.execute(
        update(McpToken)
        .where(McpToken.family_id == family_id, McpToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    db.commit()


def _commit_exchange(db: Session, already_spent: Callable[[], bool], spent_message: str) -> None:
    """Commit a code or refresh token exchange, without running it again.

    Rerunning after losing to another exchange of the same grant would look
    like a replay and revoke the tokens the winner just received. The loser is
    told the grant is spent; when the conflict was about something else and the
    grant is still unused, it is told to try again.
    """
    try:
        db.commit()
    except DBAPIError as exc:
        db.rollback()
        if not is_write_conflict(exc):
            raise
        if already_spent():
            raise OAuthError("invalid_grant", spent_message) from exc
        raise _busy_error() from exc


def _revoke_tokens_from_code(db: Session, code_hash: str) -> None:
    """RFC 6749 §10.5 replay mitigation: revoke tokens issued right after this code was used."""
    row = db.get(OAuthAuthCode, code_hash)
    if row is not None and row.consumed_at is not None:
        db.execute(
            update(McpToken)
            .where(
                McpToken.client_id == row.client_id,
                McpToken.user_key == row.user_key,
                McpToken.created_at >= row.consumed_at - timedelta(seconds=5),
                McpToken.revoked_at.is_(None),
            )
            .values(revoked_at=_utcnow())
        )
    db.commit()


def exchange_authorization_code(
    db: Session,
    *,
    code: str,
    redirect_uri: str,
    client_id: str,
    code_verifier: str,
    client_secret: str | None,
    resource: str | None,
) -> dict[str, Any]:
    if not code or not code_verifier or not client_id:
        raise OAuthError("invalid_request", "Missing code, client_id, or code_verifier.")

    code_hash = hash_token(code)
    row = db.get(OAuthAuthCode, code_hash)
    if row is None:
        raise OAuthError("invalid_grant", "Invalid authorization code.")

    now = _utcnow()
    if row.consumed_at is not None:
        _save_with_retry(db, lambda: _revoke_tokens_from_code(db, code_hash))
        raise OAuthError("invalid_grant", "Authorization code has already been used.")

    if row.expires_at <= now:
        raise OAuthError("invalid_grant", "Authorization code has expired.")
    if row.client_id != client_id:
        raise OAuthError("invalid_grant", "Authorization code was issued to a different client.")
    if row.redirect_uri != redirect_uri:
        raise OAuthError("invalid_grant", "redirect_uri mismatch.")

    client = resolve_or_fetch_client(db, client_id)
    _verify_client_auth(client, client_secret)

    if not verify_pkce_s256(code_verifier, row.code_challenge):
        raise OAuthError("invalid_grant", "PKCE code_verifier failed verification.")

    norm_resource = normalize_resource(resource)
    if row.resource and norm_resource and norm_resource != row.resource:
        raise OAuthError("invalid_target", "resource does not match authorization request.")

    actor = _resolve_user_actor(db, row.user_key)
    effective_scopes = parse_scopes(row.scopes)
    if not actor.can_edit and SCOPE_WRITE in effective_scopes:
        effective_scopes.remove(SCOPE_WRITE)

    row.consumed_at = now
    payload = _issue_oauth_token_pair(
        db,
        client=client,
        user_key=row.user_key,
        scopes=" ".join(effective_scopes),
        resource=row.resource or norm_resource,
        family_id=str(uuid.uuid4()),
    )

    def already_spent() -> bool:
        current = db.get(OAuthAuthCode, code_hash)
        return current is None or current.consumed_at is not None

    _commit_exchange(db, already_spent, "Authorization code has already been used.")
    _clean_up_now_and_then(db)
    return payload


def exchange_refresh_token(
    db: Session,
    *,
    refresh_token: str,
    client_id: str | None,
    client_secret: str | None,
    scope: str | None,
) -> dict[str, Any]:
    if not refresh_token:
        raise OAuthError("invalid_request", "Missing refresh_token.")

    row = db.scalar(
        select(McpToken).where(
            McpToken.token_hash == hash_token(refresh_token),
            McpToken.token_kind == TOKEN_KIND_OAUTH_REFRESH,
        )
    )
    if row is None:
        raise OAuthError("invalid_grant", "Invalid refresh token.")

    now = _utcnow()
    if row.revoked_at is not None:
        # Refresh token replay detected: revoke entire rotation family immediately.
        if row.family_id:
            family_id = row.family_id
            _save_with_retry(db, lambda: _revoke_family(db, family_id))
        raise OAuthError("invalid_grant", "Refresh token has been revoked.")

    if row.expires_at is not None and row.expires_at <= now:
        raise OAuthError("invalid_grant", "Refresh token has expired.")

    effective_client_id = client_id or row.client_id or ""
    if row.client_id and effective_client_id != row.client_id:
        raise OAuthError("invalid_grant", "refresh_token belongs to a different client.")

    client = resolve_or_fetch_client(db, effective_client_id)
    _verify_client_auth(client, client_secret)

    actor = _resolve_user_actor(db, row.user_key)
    granted = parse_scopes(row.scopes)
    if scope:
        narrowed = parse_scopes(scope)
        granted = [s for s in narrowed if s in granted] or [SCOPE_READ]
    if not actor.can_edit and SCOPE_WRITE in granted:
        granted.remove(SCOPE_WRITE)

    row.revoked_at = now
    payload = _issue_oauth_token_pair(
        db,
        client=client,
        user_key=row.user_key,
        scopes=" ".join(granted),
        resource=row.resource,
        family_id=row.family_id or str(uuid.uuid4()),
    )
    row_id = row.id

    def already_spent() -> bool:
        current = db.get(McpToken, row_id)
        return current is None or current.revoked_at is not None

    _commit_exchange(db, already_spent, "Refresh token has been revoked.")
    _clean_up_now_and_then(db)
    return payload


def revoke_token(db: Session, raw_token: str) -> None:
    if not raw_token:
        return

    def revoke() -> None:
        row = db.scalar(select(McpToken).where(McpToken.token_hash == hash_token(raw_token)))
        if row is None:
            return
        if row.token_kind == TOKEN_KIND_OAUTH_REFRESH and row.family_id:
            _revoke_family(db, row.family_id)
        elif row.revoked_at is None:
            row.revoked_at = _utcnow()
            db.commit()

    _save_with_retry(db, revoke)


def authenticate_mcp_token(
    db: Session,
    raw_token: str,
    expected_resource: str | None = None,
) -> McpPrincipal:
    if not raw_token:
        raise OAuthError("invalid_token", "Missing bearer token.", status_code=401)
    row = db.scalar(
        select(McpToken).where(
            McpToken.token_hash == hash_token(raw_token),
            McpToken.token_kind.in_([TOKEN_KIND_OAUTH_ACCESS, TOKEN_KIND_PAT]),
        )
    )
    now = _utcnow()
    if row is None or row.revoked_at is not None:
        raise OAuthError("invalid_token", "Invalid or revoked access token.", status_code=401)
    if row.expires_at is not None and row.expires_at <= now:
        raise OAuthError("invalid_token", "Access token has expired.", status_code=401)

    norm_expected = normalize_resource(expected_resource)
    if row.resource and norm_expected and normalize_resource(row.resource) != norm_expected:
        raise OAuthError("invalid_token", "Token is not valid for this resource.", status_code=401)

    try:
        actor = _resolve_user_actor(db, row.user_key)
    except OAuthError as exc:
        raise OAuthError("invalid_token", exc.description, status_code=401) from exc

    effective = set(parse_scopes(row.scopes))
    if not actor.can_edit:
        effective.discard(SCOPE_WRITE)

    # Throttle last_used_at updates to limit Aurora DSQL write amplification.
    if row.last_used_at is None or (now - row.last_used_at) >= LAST_USED_THROTTLE:
        row.last_used_at = now
        try:
            db.commit()
        except DBAPIError as exc:
            db.rollback()
            if not is_write_conflict(exc):
                logger.warning("Failed updating MCP token last_used_at", exc_info=True)

    return McpPrincipal(
        actor=actor,
        scopes=frozenset(effective),
        token_id=row.id,
        label=row.label,
    )


def list_user_mcp_access(db: Session, user_key: str) -> dict[str, Any]:
    now = _utcnow()
    rows = db.scalars(
        select(McpToken)
        .where(
            McpToken.user_key == user_key,
            McpToken.revoked_at.is_(None),
        )
        .order_by(McpToken.created_at.desc())
    ).all()

    pats: list[dict[str, Any]] = []
    grants_by_family: dict[str, dict[str, Any]] = {}

    for row in rows:
        if row.expires_at is not None and row.expires_at <= now:
            continue
        if row.token_kind == TOKEN_KIND_PAT:
            pats.append(
                {
                    "id": row.id,
                    "label": row.label,
                    "token_prefix": row.token_prefix,
                    "scopes": parse_scopes(row.scopes),
                    "created_at": row.created_at.replace(tzinfo=timezone.utc).isoformat(),
                    "expires_at": (
                        row.expires_at.replace(tzinfo=timezone.utc).isoformat()
                        if row.expires_at
                        else None
                    ),
                    "last_used_at": (
                        row.last_used_at.replace(tzinfo=timezone.utc).isoformat()
                        if row.last_used_at
                        else None
                    ),
                }
            )
        elif row.family_id:
            existing = grants_by_family.get(row.family_id)
            if existing is None:
                grants_by_family[row.family_id] = {
                    "family_id": row.family_id,
                    "client_id": row.client_id,
                    "client_name": row.label,
                    "scopes": parse_scopes(row.scopes),
                    "created_at": row.created_at.replace(tzinfo=timezone.utc).isoformat(),
                    "last_used_at": (
                        row.last_used_at.replace(tzinfo=timezone.utc).isoformat()
                        if row.last_used_at
                        else None
                    ),
                }
            elif row.last_used_at:
                iso = row.last_used_at.replace(tzinfo=timezone.utc).isoformat()
                if not existing["last_used_at"] or iso > existing["last_used_at"]:
                    existing["last_used_at"] = iso

    return {
        "grants": list(grants_by_family.values()),
        "tokens": pats,
    }


def _parse_pat_expiration(
    expires_at_raw: str | None,
    expires_in_days: int | None,
    now: datetime,
) -> datetime | None:
    raw = (expires_at_raw or "").strip()
    if raw:
        try:
            if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw):
                target_day = date.fromisoformat(raw)
                local_eod = datetime(
                    target_day.year,
                    target_day.month,
                    target_day.day,
                    23,
                    59,
                    59,
                    tzinfo=household_zone(),
                )
                parsed = local_eod.astimezone(timezone.utc).replace(tzinfo=None)
            else:
                dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
                parsed = dt.astimezone(timezone.utc).replace(tzinfo=None) if dt.tzinfo else dt
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid expiration date.") from exc

        if parsed <= now:
            raise HTTPException(status_code=400, detail="Expiration date must be in the future.")
        if parsed > now + timedelta(days=3650):
            raise HTTPException(
                status_code=400,
                detail="Expiration date cannot be more than 10 years in the future.",
            )
        return parsed

    if expires_in_days is not None:
        if expires_in_days < 1 or expires_in_days > 3650:
            raise HTTPException(status_code=400, detail="expires_in_days must be between 1 and 3650.")
        return now + timedelta(days=expires_in_days)

    return None


def create_pat(
    db: Session,
    actor: Actor,
    *,
    label: str,
    scopes: list[str],
    expires_in_days: int | None = 90,
    expires_at: str | None = None,
) -> dict[str, Any]:
    clean_label = label.strip()[:120]
    if not clean_label:
        raise HTTPException(status_code=400, detail="Token label is required.")

    effective = [SCOPE_READ]
    if SCOPE_WRITE in scopes:
        if not actor.can_edit:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail={"code": "read_only", "message": "View-only users cannot create write-enabled tokens."},
            )
        effective.append(SCOPE_WRITE)

    raw, token_hash, prefix = mint_opaque_token(PREFIX_PAT)
    now = _utcnow()
    expires_at_dt = _parse_pat_expiration(expires_at, expires_in_days, now)

    row = McpToken(
        id=str(uuid.uuid4()),
        token_hash=token_hash,
        token_prefix=prefix,
        token_kind=TOKEN_KIND_PAT,
        family_id=None,
        user_key=actor.user_key,
        client_id=None,
        label=clean_label,
        scopes=" ".join(effective),
        resource=None,
        expires_at=expires_at_dt,
        last_used_at=None,
        revoked_at=None,
        created_at=now,
    )
    db.add(row)
    db.commit()

    return {
        "id": row.id,
        "token": raw,
        "token_prefix": row.token_prefix,
        "label": row.label,
        "scopes": effective,
        "created_at": row.created_at.replace(tzinfo=timezone.utc).isoformat(),
        "expires_at": row.expires_at.replace(tzinfo=timezone.utc).isoformat() if row.expires_at else None,
        "last_used_at": None,
    }


def revoke_user_token(db: Session, user_key: str, token_id: str) -> None:
    row = db.scalar(
        select(McpToken).where(
            McpToken.id == token_id,
            McpToken.user_key == user_key,
            McpToken.token_kind == TOKEN_KIND_PAT,
        )
    )
    if row is None:
        raise HTTPException(status_code=404, detail="Token not found.")
    if row.revoked_at is None:
        row.revoked_at = _utcnow()
        db.commit()


def revoke_user_grant_family(db: Session, user_key: str, family_id: str) -> None:
    rows = db.scalars(
        select(McpToken).where(
            McpToken.family_id == family_id,
            McpToken.user_key == user_key,
        )
    ).all()
    if not rows:
        raise HTTPException(status_code=404, detail="Connected app grant not found.")
    now = _utcnow()
    for row in rows:
        if row.revoked_at is None:
            row.revoked_at = now
    db.commit()


def revoke_all_user_access(db: Session, user_key: str) -> None:
    """Revoke a person's AI tokens and connected apps, codes not yet exchanged
    included. The caller commits, so this lands with the change that called for it."""
    now = _utcnow()
    db.execute(
        update(McpToken)
        .where(
            McpToken.user_key == user_key,
            McpToken.revoked_at.is_(None),
            or_(McpToken.expires_at.is_(None), McpToken.expires_at > now),
        )
        .values(revoked_at=now)
    )
    db.execute(
        update(OAuthAuthCode)
        .where(
            OAuthAuthCode.user_key == user_key,
            OAuthAuthCode.consumed_at.is_(None),
            OAuthAuthCode.expires_at > now,
        )
        .values(expires_at=now)
    )
