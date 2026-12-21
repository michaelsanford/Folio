"""Security, CORS, role, privacy, closed-year, and feature-flag tests for Folio MCP."""
from __future__ import annotations

import json
from datetime import date, datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.database import get_db
from app.core.security import COOKIE_NAME, require_auth
from app.main import app, mount_mcp_routes
from app.models.account import Account, AccountType, AccountVisibility
from app.models.app_user import AppRole, AppUser, AppUserStatus
from app.models.household import HouseholdMember
from app.models.period_closure import PeriodClosure
from app.models.transaction import Transaction
from app.services.mcp.oauth_service import create_pat

MCP_HEADERS = {
    "Accept": "application/json, text/event-stream",
    "Content-Type": "application/json",
}


@pytest.fixture
def sec_client(db_session, monkeypatch):
    monkeypatch.setattr(settings, "FOLIO_MCP_ENABLED", True)
    monkeypatch.setattr(settings, "FOLIO_PUBLIC_URL", "")
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")
    mount_mcp_routes(app)

    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(app) as client:
            yield client, db_session
    finally:
        app.dependency_overrides.clear()


def test_cors_preflight_and_corp_in_production_mode(sec_client, monkeypatch):
    client, _db = sec_client
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    assert settings.CORS_ORIGINS == []

    # OPTIONS preflight succeeds even with empty CORS_ORIGINS in prod!
    pre = client.options(
        "/mcp",
        headers={
            "Origin": "https://chatgpt.com",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
        },
    )
    assert pre.status_code == 204
    assert pre.headers["Access-Control-Allow-Origin"] == "*"
    assert "Access-Control-Allow-Credentials" not in pre.headers
    assert "MCP-Protocol-Version" in pre.headers["Access-Control-Allow-Headers"]
    assert "WWW-Authenticate" in pre.headers["Access-Control-Expose-Headers"]
    assert pre.headers["Cross-Origin-Resource-Policy"] == "cross-origin"

    # Discovery endpoint allows cross-origin reads too.
    disc = client.get("/.well-known/oauth-protected-resource", headers={"Origin": "https://claude.ai"})
    assert disc.status_code == 200
    assert disc.headers["Access-Control-Allow-Origin"] == "*"
    assert disc.headers["Cross-Origin-Resource-Policy"] == "cross-origin"

    # Normal /api routes stay same-origin (never polluted by MCP CORS).
    api_resp = client.get("/api/accounts")
    assert api_resp.status_code == 401
    assert api_resp.headers["Cross-Origin-Resource-Policy"] == "same-origin"
    assert "Access-Control-Allow-Origin" not in api_resp.headers


def test_unauthenticated_and_ambient_cookie_rejected_on_mcp(sec_client):
    client, _db = sec_client
    res = client.post("/mcp", headers=MCP_HEADERS, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    assert res.status_code == 401
    assert 'resource_metadata="http://testserver/.well-known/oauth-protected-resource"' in res.headers["WWW-Authenticate"]
    assert res.headers["Access-Control-Allow-Origin"] == "*"

    # Ambient folio_session cookie MUST NOT authenticate /mcp calls.
    res_cookie = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Cookie": f"{COOKIE_NAME}=some-browser-session-jwt"},
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
    )
    assert res_cookie.status_code == 401


def test_disabled_user_and_readonly_scope_blocked(sec_client):
    client, db = sec_client
    app.dependency_overrides[require_auth] = lambda: {"sub": "test-owner"}

    # Read-only PAT cannot call write tools.
    ro_token = client.post(
        "/api/mcp/tokens",
        json={"label": "RO Token", "scopes": ["mcp:read"]},
    ).json()["token"]
    write_attempt = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {ro_token}"},
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": "upsert_account",
                "arguments": {"name": "Blocked", "type": "CHECKING"},
            },
        },
    )
    assert write_attempt.status_code == 200
    assert write_attempt.json()["result"]["isError"] is True
    assert "read-only" in write_attempt.text.lower()

    # Disabled user is rejected immediately even with an unexpired token.
    user = AppUser(
        user_key="cognito:u-disabled",
        email="gone@example.com",
        display_name="Gone",
        role=AppRole.MEMBER.value,
        status=AppUserStatus.ACTIVE.value,
        created_at=datetime.now(timezone.utc).replace(tzinfo=None),
    )
    db.add(user)
    db.commit()
    from app.core.actor import Actor
    pat = create_pat(
        db,
        Actor(user_key=user.user_key, role=user.role, status=user.status, local=False),
        label="Member PAT",
        scopes=["mcp:read"],
        expires_in_days=30,
    )["token"]

    user.status = AppUserStatus.DISABLED.value
    db.commit()
    blocked = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {pat}"},
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
    )
    assert blocked.status_code == 401


def test_multimember_privacy_closed_year_and_attribution(sec_client):
    client, db = sec_client
    michael = HouseholdMember(name="Michael", color="#111111", avatar_icon="user")
    sarah = HouseholdMember(name="Sarah", color="#222222", avatar_icon="user")
    db.add_all([michael, sarah])
    db.flush()

    m_user = AppUser(
        user_key="cognito:michael",
        email="m@example.com",
        display_name="Michael",
        role=AppRole.OWNER.value,
        status=AppUserStatus.ACTIVE.value,
        member_id=michael.id,
        created_at=datetime.now(timezone.utc).replace(tzinfo=None),
    )
    s_user = AppUser(
        user_key="cognito:sarah",
        email="s@example.com",
        display_name="Sarah",
        role=AppRole.MEMBER.value,
        status=AppUserStatus.ACTIVE.value,
        member_id=sarah.id,
        created_at=datetime.now(timezone.utc).replace(tzinfo=None),
    )
    db.add_all([m_user, s_user])

    shared_acct = Account(name="Joint Checking", type=AccountType.CHECKING, current_balance=1000.0)
    shared_acct.owners = [michael, sarah]
    priv_acct = Account(
        name="Michael Secret",
        type=AccountType.SAVINGS,
        current_balance=5000.0,
        visibility=AccountVisibility.PRIVATE.value,
    )
    priv_acct.owners = [michael]
    totals_acct = Account(
        name="Michael Totals Only",
        type=AccountType.SAVINGS,
        current_balance=3000.0,
        visibility=AccountVisibility.TOTALS.value,
    )
    totals_acct.owners = [michael]
    db.add_all([shared_acct, priv_acct, totals_acct])
    db.flush()

    db.add(Transaction(
        account_id=totals_acct.id,
        transaction_date=datetime(2026, 11, 1),
        raw_payee="SECRET PAYEE",
        amount=-25.0,
    ))
    db.add(PeriodClosure(
        year=2024,
        closed_through=date(2024, 12, 31),
        closed_by=m_user.user_key,
        closed_at=datetime.now(timezone.utc).replace(tzinfo=None),
    ))
    db.commit()

    from app.core.actor import Actor
    sarah_pat = create_pat(
        db,
        Actor(user_key=s_user.user_key, role=s_user.role, status=s_user.status, member_id=sarah.id, local=False),
        label="Sarah RW",
        scopes=["mcp:read", "mcp:write"],
        expires_in_days=30,
    )["token"]

    # Sarah never sees Michael's PRIVATE account or transactions in TOTALS account.
    accts_res = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {sarah_pat}"},
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "list_accounts", "arguments": {}}},
    )
    assert accts_res.status_code == 200
    assert "Joint Checking" in accts_res.text
    assert "Michael Secret" not in accts_res.text
    assert "Michael Totals Only" not in accts_res.text

    txns_res = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {sarah_pat}"},
        json={"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "search_transactions", "arguments": {}}},
    )
    assert txns_res.status_code == 200
    assert "SECRET PAYEE" not in txns_res.text

    # Dashboard totals include Joint ($1000) + Totals-only ($3000) = $4000, NOT Private ($5000).
    dash_res = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {sarah_pat}"},
        json={"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "get_dashboard_summary", "arguments": {}}},
    )
    assert dash_res.status_code == 200
    dash = json.loads(dash_res.json()["result"]["content"][0]["text"])
    assert dash["current_net_worth"] == pytest.approx(4000.0)

    # Closed-year lock blocks MCP writes in 2024.
    closed_res = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {sarah_pat}"},
        json={
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "create_transaction",
                "arguments": {
                    "account_id": shared_acct.id,
                    "transaction_date": "2024-06-15",
                    "raw_payee": "Old Purchase",
                    "amount": -10.0,
                },
            },
        },
    )
    assert closed_res.status_code == 200
    assert closed_res.json()["result"]["isError"] is True
    assert "2024" in closed_res.text

    # Attribution is stamped on open-year MCP writes.
    open_res = client.post(
        "/mcp",
        headers={**MCP_HEADERS, "Authorization": f"Bearer {sarah_pat}"},
        json={
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "create_transaction",
                "arguments": {
                    "account_id": shared_acct.id,
                    "transaction_date": "2026-12-12",
                    "raw_payee": "Attributed Coffee",
                    "amount": -5.0,
                },
            },
        },
    )
    assert open_res.status_code == 200
    assert open_res.json()["result"].get("isError") is not True
    created = json.loads(open_res.json()["result"]["content"][0]["text"])
    assert created["created_by"] == s_user.user_key
    assert created["updated_by"] == s_user.user_key


def test_mcp_disabled_flag_returns_404(sec_client, monkeypatch):
    client, _db = sec_client
    monkeypatch.setattr(settings, "FOLIO_MCP_ENABLED", False)

    mcp_res = client.post("/mcp", headers=MCP_HEADERS, json={})
    assert mcp_res.status_code == 404
    prm_res = client.get("/.well-known/oauth-protected-resource")
    assert prm_res.status_code == 404
    tok_res = client.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": "x"})
    assert tok_res.status_code == 404


def test_mcp_enabled_defaults_true_and_respects_env_false(monkeypatch):
    from app.core.config import Settings

    monkeypatch.delenv("FOLIO_MCP_ENABLED", raising=False)
    assert Settings(_env_file=None).FOLIO_MCP_ENABLED is True

    monkeypatch.setenv("FOLIO_MCP_ENABLED", "false")
    assert Settings(_env_file=None).FOLIO_MCP_ENABLED is False
