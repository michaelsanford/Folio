"""Tests for Folio's built-in OAuth 2.1 Authorization Server, DCR, CIMD, and PATs."""
from __future__ import annotations

import base64
import hashlib
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.database import get_db
from app.core.security import require_auth
from app.main import app, mount_mcp_routes
from app.models.app_user import AppRole, AppUser, AppUserStatus
from app.models.mcp_oauth import McpToken
from app.services.mcp import oauth_service


def _pkce_pair(verifier: str = "a" * 64) -> tuple[str, str]:
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    return verifier, challenge


@pytest.fixture
def mcp_client(db_session, monkeypatch):
    monkeypatch.setattr(settings, "FOLIO_MCP_ENABLED", True)
    monkeypatch.setattr(settings, "FOLIO_PUBLIC_URL", "")
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")
    oauth_service.reset_dcr_limiter()
    mount_mcp_routes(app)

    def override_get_db():
        yield db_session

    def override_require_auth():
        return {"sub": "test-owner"}

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[require_auth] = override_require_auth
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()
        oauth_service.reset_dcr_limiter()


def test_discovery_metadata_endpoints_and_forwarded_host(mcp_client, monkeypatch):
    r1 = mcp_client.get("/.well-known/oauth-protected-resource")
    assert r1.status_code == 200
    body1 = r1.json()
    assert body1["resource"] == "http://testserver/mcp"
    assert body1["authorization_servers"] == ["http://testserver"]
    assert body1["bearer_methods_supported"] == ["header"]
    assert r1.headers["Cross-Origin-Resource-Policy"] == "cross-origin"

    r2 = mcp_client.get("/.well-known/oauth-protected-resource/mcp")
    assert r2.status_code == 200
    assert r2.json() == body1

    # Behind CloudFront with origin-verify secret, X-Forwarded-Host produces https URLs.
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "edge-secret")
    r3 = mcp_client.get(
        "/.well-known/oauth-authorization-server",
        headers={"X-Folio-Origin-Verify": "edge-secret", "X-Forwarded-Host": "d123.cloudfront.net"},
    )
    assert r3.status_code == 200
    as_meta = r3.json()
    assert as_meta["issuer"] == "https://d123.cloudfront.net"
    assert as_meta["authorization_endpoint"] == "https://d123.cloudfront.net/oauth/authorize"
    assert as_meta["token_endpoint"] == "https://d123.cloudfront.net/oauth/token"
    assert as_meta["registration_endpoint"] == "https://d123.cloudfront.net/oauth/register"
    assert as_meta["revocation_endpoint"] == "https://d123.cloudfront.net/oauth/revoke"
    assert as_meta["code_challenge_methods_supported"] == ["S256"]
    assert as_meta["client_id_metadata_document_supported"] is False

    # OpenID configuration alias matches AS metadata.
    r4 = mcp_client.get(
        "/.well-known/openid-configuration",
        headers={"X-Folio-Origin-Verify": "edge-secret", "X-Forwarded-Host": "d123.cloudfront.net"},
    )
    assert r4.status_code == 200
    assert r4.json()["issuer"] == as_meta["issuer"]

    # Explicit FOLIO_PUBLIC_URL overrides forwarded headers.
    monkeypatch.setattr(settings, "FOLIO_PUBLIC_URL", "https://folio.example.com")
    r5 = mcp_client.get(
        "/.well-known/oauth-protected-resource",
        headers={"X-Folio-Origin-Verify": "edge-secret", "X-Forwarded-Host": "other.cloudfront.net"},
    )
    assert r5.status_code == 200
    assert r5.json()["resource"] == "https://folio.example.com/mcp"


def test_dcr_validation_and_rate_limiting(mcp_client):
    # Invalid redirect URI rejected (non-loopback HTTP & wildcard).
    bad_res = mcp_client.post(
        "/oauth/register",
        json={"client_name": "Bad", "redirect_uris": ["http://evil.example.com/cb"]},
    )
    assert bad_res.status_code == 400
    wild_res = mcp_client.post(
        "/oauth/register",
        json={"client_name": "Wild", "redirect_uris": ["https://*.example.com/cb"]},
    )
    assert wild_res.status_code == 400

    # Valid HTTPS & RFC 8252 loopback URIs succeed.
    res = mcp_client.post(
        "/oauth/register",
        json={
            "client_name": "Claude Desktop",
            "redirect_uris": [
                "https://claude.ai/api/mcp/auth_callback",
                "http://127.0.0.1:43210/callback",
            ],
            "token_endpoint_auth_method": "none",
        },
    )
    assert res.status_code == 201
    data = res.json()
    assert data["client_id"].startswith("folio_cli_")
    assert data["client_name"] == "Claude Desktop"
    assert "client_secret" not in data

    # Rate limit trips after 20 registrations from the same IP in one window.
    for _ in range(18):
        mcp_client.post(
            "/oauth/register",
            json={"client_name": "Loop", "redirect_uris": ["https://example.com/cb"]},
        )
    over_limit_res = mcp_client.post(
        "/oauth/register",
        json={"client_name": "OverLimit", "redirect_uris": ["https://example.com/cb"]},
    )
    assert over_limit_res.status_code == 429


def test_unregistered_url_client_id_rejected_without_outbound_fetch(db_session):
    for url_client_id in [
        "https://metadata.attacker.example/client.json",
        "https://169.254.169.254/latest/meta-data/",
        "https://chatgpt.com/oauth-client.json",
    ]:
        with pytest.raises(oauth_service.OAuthError) as exc_info:
            oauth_service.resolve_or_fetch_client(db_session, url_client_id)
        assert exc_info.value.error == "invalid_client"


def test_full_oauth_pkce_flow_rotation_replay_and_revoke(mcp_client, db_session):
    reg = mcp_client.post(
        "/oauth/register",
        json={
            "client_name": "ChatGPT Connector",
            "redirect_uris": ["https://chatgpt.com/connector_platform_oauth_redirect"],
            "token_endpoint_auth_method": "none",
        },
    ).json()
    cid = reg["client_id"]
    redirect_uri = reg["redirect_uris"][0]
    verifier, challenge = _pkce_pair("v" * 64)

    # Authorize context returns client metadata and allowed scopes.
    ctx_res = mcp_client.get(
        "/api/oauth/authorize/context",
        params={
            "response_type": "code",
            "client_id": cid,
            "redirect_uri": redirect_uri,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "scope": "mcp:read mcp:write",
            "resource": "http://testserver/mcp",
            "state": "xyz123",
        },
    )
    assert ctx_res.status_code == 200
    ctx = ctx_res.json()
    assert ctx["client_name"] == "ChatGPT Connector"
    assert ctx["requested_scopes"] == ["mcp:read", "mcp:write"]
    assert ctx["can_grant_write"] is True

    # Deny returns access_denied.
    deny_res = mcp_client.post(
        "/api/oauth/authorize/decision",
        json={
            "approved": False,
            "client_id": cid,
            "redirect_uri": redirect_uri,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "granted_scopes": ["mcp:read"],
            "state": "xyz123",
        },
    )
    assert deny_res.status_code == 200
    assert "error=access_denied" in deny_res.json()["redirect_to"]

    # Approve mints single-use authorization code.
    approve_res = mcp_client.post(
        "/api/oauth/authorize/decision",
        json={
            "approved": True,
            "client_id": cid,
            "redirect_uri": redirect_uri,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "granted_scopes": ["mcp:read", "mcp:write"],
            "resource": "http://testserver/mcp",
            "state": "xyz123",
        },
    )
    assert approve_res.status_code == 200
    redirect_to = approve_res.json()["redirect_to"]
    qs = parse_qs(urlsplit(redirect_to).query)
    code = qs["code"][0]
    assert qs["state"][0] == "xyz123"

    # Bad PKCE verifier fails without consuming the code.
    bad_tok = mcp_client.post(
        "/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": cid,
            "code_verifier": "w" * 64,
        },
    )
    assert bad_tok.status_code == 400
    assert bad_tok.json()["error"] == "invalid_grant"

    # Good exchange succeeds.
    tok_res = mcp_client.post(
        "/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": cid,
            "code_verifier": verifier,
            "resource": "http://testserver/mcp",
        },
    )
    assert tok_res.status_code == 200
    tok = tok_res.json()
    assert tok["access_token"].startswith("folio_oat_")
    assert tok["refresh_token"].startswith("folio_ort_")
    assert tok["token_type"] == "Bearer"
    assert tok["scope"] == "mcp:read mcp:write"
    assert tok_res.headers["Cache-Control"] == "no-store"

    # Raw token is never stored in DB (only SHA-256 hash).
    assert db_session.query(McpToken).filter(McpToken.token_hash == tok["access_token"]).first() is None
    assert db_session.query(McpToken).filter(McpToken.token_hash == oauth_service.hash_token(tok["access_token"])).first() is not None

    # Refresh token rotation works and invalidates old refresh token.
    rot_res = mcp_client.post(
        "/oauth/token",
        data={
            "grant_type": "refresh_token",
            "refresh_token": tok["refresh_token"],
            "client_id": cid,
        },
    )
    assert rot_res.status_code == 200
    tok2 = rot_res.json()
    assert tok2["access_token"] != tok["access_token"]
    assert tok2["refresh_token"] != tok["refresh_token"]

    # Replaying the revoked old refresh token immediately revokes the whole family!
    replay_res = mcp_client.post(
        "/oauth/token",
        data={
            "grant_type": "refresh_token",
            "refresh_token": tok["refresh_token"],
            "client_id": cid,
        },
    )
    assert replay_res.status_code == 400
    with pytest.raises(oauth_service.OAuthError):
        oauth_service.authenticate_mcp_token(db_session, tok2["access_token"])

    # Code replay also fails.
    replay_res = mcp_client.post(
        "/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": cid,
            "code_verifier": verifier,
        },
    )
    assert replay_res.status_code == 400

    # RFC 7009 revoke always returns 200.
    revoke_res = mcp_client.post("/oauth/revoke", data={"token": tok2["refresh_token"]})
    assert revoke_res.status_code == 200


def test_pat_lifecycle_and_viewer_write_restriction(mcp_client, db_session):
    # Owner creates a read+write PAT (raw token returned once).
    create_res = mcp_client.post(
        "/api/mcp/tokens",
        json={"label": "Antigravity Laptop", "scopes": ["mcp:read", "mcp:write"], "expires_in_days": 30},
    )
    assert create_res.status_code == 201
    created = create_res.json()
    assert created["token"].startswith("folio_pat_")
    assert created["scopes"] == ["mcp:read", "mcp:write"]

    # Listing returns prefix only, never the raw token.
    access = mcp_client.get("/api/mcp/access").json()
    assert len(access["tokens"]) == 1
    assert "token" not in access["tokens"][0]
    assert access["tokens"][0]["token_prefix"] == created["token_prefix"]

    # Revoking immediately rejects authentication.
    del_res = mcp_client.delete(f"/api/mcp/tokens/{created['id']}")
    assert del_res.status_code == 204
    with pytest.raises(oauth_service.OAuthError):
        oauth_service.authenticate_mcp_token(db_session, created["token"])

    # VIEWER user cannot mint a mcp:write PAT.
    viewer = AppUser(
        user_key="cognito:viewer-1",
        email="viewer@example.com",
        display_name="Viewer",
        role=AppRole.VIEWER.value,
        status=AppUserStatus.ACTIVE.value,
        created_at=datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=1),
    )
    db_session.add(viewer)
    db_session.commit()

    app.dependency_overrides[require_auth] = lambda: {"sub": "viewer-1", "token_use": "access", "client_id": "test"}
    viewer_write_res = mcp_client.post(
        "/api/mcp/tokens",
        json={"label": "Try Write", "scopes": ["mcp:read", "mcp:write"]},
    )
    assert viewer_write_res.status_code == 403

    read_pat = mcp_client.post(
        "/api/mcp/tokens",
        json={"label": "Viewer Read", "scopes": ["mcp:read"]},
    )
    assert read_pat.status_code == 201
    assert read_pat.json()["scopes"] == ["mcp:read"]


def test_pat_expiration_date_picker_and_validation(mcp_client):
    # Custom YYYY-MM-DD date resolves to end-of-day in household timezone (UTC ISO).
    custom_res = mcp_client.post(
        "/api/mcp/tokens",
        json={
            "label": "Custom Date PAT",
            "scopes": ["mcp:read"],
            "expires_in_days": None,
            "expires_at": "2027-06-15",
        },
    )
    assert custom_res.status_code == 201
    custom_exp = custom_res.json()["expires_at"]
    assert custom_exp is not None
    assert custom_exp.startswith(("2027-06-15", "2027-06-16"))

    # Past date is rejected.
    past_res = mcp_client.post(
        "/api/mcp/tokens",
        json={
            "label": "Past PAT",
            "scopes": ["mcp:read"],
            "expires_in_days": None,
            "expires_at": "2020-01-01",
        },
    )
    assert past_res.status_code == 400

    # Invalid date string is rejected.
    bad_res = mcp_client.post(
        "/api/mcp/tokens",
        json={
            "label": "Invalid Date PAT",
            "scopes": ["mcp:read"],
            "expires_in_days": None,
            "expires_at": "not-a-date",
        },
    )
    assert bad_res.status_code == 400

    # No expiration creates a non-expiring token.
    never_res = mcp_client.post(
        "/api/mcp/tokens",
        json={
            "label": "Never Expires PAT",
            "scopes": ["mcp:read"],
            "expires_in_days": None,
            "expires_at": None,
        },
    )
    assert never_res.status_code == 201
    assert never_res.json()["expires_at"] is None


def _cache_behaviors() -> dict[str, str]:
    """CloudFront path pattern -> behavior body, in template order."""
    template = (Path(__file__).resolve().parents[2] / "template.yaml").read_text(encoding="utf-8")
    section = template.split("        CacheBehaviors:\n", 1)[1].split("\n      Tags:", 1)[0]
    parts = re.split(r"^          - PathPattern: (\S+)\s*$", section, flags=re.MULTILINE)
    return dict(zip(parts[1::2], parts[2::2], strict=True))


def test_cloudfront_forwards_public_host_on_every_oauth_route():
    behaviors = _cache_behaviors()
    for pattern in ("/mcp", "/mcp/*", "/oauth/*", "/.well-known/*", "/api/oauth/*"):
        assert "FolioMcpHostHeaderFunction.FunctionARN" in behaviors[pattern], pattern
        assert "OriginRequestPolicyId: !Ref FolioMcpOriginRequestPolicy" in behaviors[pattern], pattern
    # CloudFront uses the first match, so the specific path must come first.
    order = list(behaviors)
    assert order.index("/api/oauth/*") < order.index("/api/*")


def test_oauth_flow_behind_cloudfront_uses_the_public_resource(mcp_client, monkeypatch):
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "edge-secret")
    mcp_client.headers.update(
        {"X-Folio-Origin-Verify": "edge-secret", "X-Forwarded-Host": "d123.cloudfront.net"}
    )
    resource = mcp_client.get("/.well-known/oauth-protected-resource").json()["resource"]
    assert resource == "https://d123.cloudfront.net/mcp"

    redirect_uri = "http://localhost:53682/callback"
    reg = mcp_client.post(
        "/oauth/register",
        json={
            "client_name": "Claude Code",
            "redirect_uris": [redirect_uri],
            "token_endpoint_auth_method": "none",
        },
    )
    assert reg.status_code == 201
    cid = reg.json()["client_id"]
    verifier, challenge = _pkce_pair("c" * 64)
    request = {
        "client_id": cid,
        "redirect_uri": redirect_uri,
        "code_challenge": challenge,
        "resource": resource,
    }

    context = mcp_client.get("/api/oauth/authorize/context", params=request)
    assert context.status_code == 200
    assert context.json()["resource"] == resource

    decision = mcp_client.post(
        "/api/oauth/authorize/decision",
        json={**request, "approved": True, "granted_scopes": ["mcp:read"]},
    )
    assert decision.status_code == 200
    code = parse_qs(urlsplit(decision.json()["redirect_to"]).query)["code"][0]

    token = mcp_client.post(
        "/oauth/token",
        data={
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": redirect_uri,
            "client_id": cid,
            "code_verifier": verifier,
            "resource": resource,
        },
    )
    assert token.status_code == 200

    listing = mcp_client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
        headers={
            "Authorization": f"Bearer {token.json()['access_token']}",
            "Accept": "application/json, text/event-stream",
        },
    )
    assert listing.status_code == 200
    assert listing.json()["result"]["tools"]

    # A token request for some other server is still refused.
    refused = mcp_client.get(
        "/api/oauth/authorize/context",
        params={**request, "resource": "https://evil.example.com/mcp"},
    )
    assert refused.status_code == 400
    assert refused.json()["error"] == "invalid_target"
