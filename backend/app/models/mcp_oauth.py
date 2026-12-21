"""OAuth 2.1 clients, authorization codes, and MCP bearer tokens (OAuth + PAT).

Intentionally has no foreign key to ``app_users`` so local passphrase mode
(``user_key = "owner"``, which does not require an ``app_users`` row) works
identically to Cognito mode, matching ``user_preferences``.
"""
from datetime import datetime, timezone

from sqlalchemy import JSON, Boolean, Column, DateTime, String

from app.core.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class OAuthClient(Base):
    __tablename__ = "oauth_clients"

    # UUID for Dynamic Client Registration (RFC 7591), or HTTPS URL for CIMD.
    client_id = Column(String(512), primary_key=True)
    client_name = Column(String(200), nullable=False)
    redirect_uris = Column(JSON, nullable=False)
    token_endpoint_auth_method = Column(String(32), nullable=False, default="none")
    client_secret_hash = Column(String(64), nullable=True)
    is_cimd = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=_utcnow, nullable=False)
    last_used_at = Column(DateTime, nullable=True)


class OAuthAuthCode(Base):
    __tablename__ = "oauth_auth_codes"

    # SHA-256 hex digest of the opaque single-use authorization code.
    code_hash = Column(String(64), primary_key=True)
    client_id = Column(String(512), nullable=False, index=True)
    user_key = Column(String(128), nullable=False)
    redirect_uri = Column(String(1024), nullable=False)
    scopes = Column(String(255), nullable=False)
    code_challenge = Column(String(128), nullable=False)
    code_challenge_method = Column(String(16), nullable=False, default="S256")
    resource = Column(String(512), nullable=True)
    expires_at = Column(DateTime, nullable=False)
    consumed_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=_utcnow, nullable=False)


class McpToken(Base):
    __tablename__ = "mcp_tokens"

    id = Column(String(36), primary_key=True)
    # SHA-256 hex digest of the raw bearer or refresh token.
    token_hash = Column(String(64), nullable=False, unique=True, index=True)
    # Safe display prefix (e.g. "folio_pat_a1b2c3") shown in Profile -> AI & MCP.
    token_prefix = Column(String(16), nullable=False)
    # "oauth_access" | "oauth_refresh" | "pat"
    token_kind = Column(String(16), nullable=False)
    # Groups rotated OAuth access/refresh tokens so replay revokes the whole family.
    family_id = Column(String(36), nullable=True, index=True)
    user_key = Column(String(128), nullable=False, index=True)
    client_id = Column(String(512), nullable=True)
    label = Column(String(120), nullable=False)
    scopes = Column(String(255), nullable=False)
    resource = Column(String(512), nullable=True)
    expires_at = Column(DateTime, nullable=True)
    last_used_at = Column(DateTime, nullable=True)
    revoked_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=_utcnow, nullable=False)
