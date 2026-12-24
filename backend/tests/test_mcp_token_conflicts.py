"""Tokens and write conflicts: a lost race must never look like success.

These use real, separate database sessions. ``rival`` commits a change to the
same rows just before the request's own write, so the request's transaction
fails exactly as it would in production.
"""
from __future__ import annotations

import base64
import hashlib
from contextlib import contextmanager
from datetime import UTC, datetime

import psycopg
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, event, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

import app.core.db_retry as db_retry
from app.core.config import settings
from app.core.database import get_db
from app.core.security import require_auth
from app.main import app, mount_mcp_routes
from app.models.app_user import AppRole, AppUser, AppUserStatus
from app.models.mcp_oauth import McpToken, OAuthAuthCode, OAuthClient
from app.services.mcp import oauth_service
from tests.conftest import engine

REDIRECT = "https://assistant.example.com/callback"
VERIFIER = "v" * 64
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()


def _wipe():
    with engine.begin() as conn:
        for model in (McpToken, OAuthAuthCode, OAuthClient, AppUser):
            conn.execute(delete(model.__table__))


@pytest.fixture
def web(monkeypatch):
    """The app with a new database session per request, as in production."""
    monkeypatch.setattr(settings, "FOLIO_MCP_ENABLED", True)
    monkeypatch.setattr(settings, "FOLIO_PUBLIC_URL", "")
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")
    monkeypatch.setattr(db_retry, "REPLAY_DELAY_SECONDS", 0)
    oauth_service.reset_dcr_limiter()
    mount_mcp_routes(app)

    def fresh_db():
        with Session(engine, autoflush=False) as db:
            yield db

    app.dependency_overrides[get_db] = fresh_db
    app.dependency_overrides[require_auth] = lambda: {"sub": "owner"}
    _wipe()
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.clear()
        oauth_service.reset_dcr_limiter()
        _wipe()


@contextmanager
def rival(before: str, change, times: int = 1):
    """Run ``change()`` right before the first ``times`` statements starting with ``before``."""
    state = {"left": times, "busy": False, "ran": 0}

    def listener(conn, cursor, statement, parameters, context, executemany):
        if state["busy"] or not state["left"] or not statement.startswith(before):
            return
        state["busy"] = True
        try:
            change()
        finally:
            state["busy"] = False
        state["left"] -= 1
        state["ran"] += 1

    event.listen(engine, "before_cursor_execute", listener)
    try:
        yield state
    finally:
        event.remove(engine, "before_cursor_execute", listener)


def _touch_tokens():
    """What a connected assistant does all day: record that its token was used."""
    with engine.begin() as conn:
        conn.execute(
            text("UPDATE mcp_tokens SET last_used_at = :now"),
            {"now": datetime.now(UTC).replace(tzinfo=None)},
        )


def _live_tokens() -> int:
    with Session(engine) as db:
        return len(db.scalars(select(McpToken).where(McpToken.revoked_at.is_(None))).all())


def _works(raw: str) -> bool:
    with Session(engine) as db:
        try:
            oauth_service.authenticate_mcp_token(db, raw)
        except oauth_service.OAuthError:
            return False
        return True


def _new_code(web) -> tuple[str, str]:
    client_id = web.post("/oauth/register", json={"redirect_uris": [REDIRECT]}).json()["client_id"]
    res = web.post("/api/oauth/authorize/decision", json={
        "approved": True, "client_id": client_id, "redirect_uri": REDIRECT, "code_challenge": CHALLENGE,
    })
    return client_id, res.json()["redirect_to"].split("code=")[1]


def _exchange(web, client_id, code):
    return web.post("/oauth/token", data={
        "grant_type": "authorization_code", "code": code, "client_id": client_id,
        "redirect_uri": REDIRECT, "code_verifier": VERIFIER,
    })


def _refresh(web, token):
    return web.post("/oauth/token", data={"grant_type": "refresh_token", "refresh_token": token})


def _connect(web) -> dict:
    return _exchange(web, *_new_code(web)).json()


# ------------------------------------------------------------- /oauth/revoke

@pytest.mark.parametrize("kind", ["access_token", "refresh_token"])
def test_revoking_sticks_when_the_token_is_used_at_the_same_moment(web, kind):
    tokens = _connect(web)
    with rival("UPDATE mcp_tokens", _touch_tokens) as race:
        res = web.post("/oauth/revoke", data={"token": tokens[kind]})
    assert race["ran"] == 1
    assert res.status_code == 200
    assert not _works(tokens["access_token"])


def test_a_revocation_that_keeps_losing_says_so(web):
    tokens = _connect(web)
    with rival("UPDATE mcp_tokens", _touch_tokens, times=99) as race:
        res = web.post("/oauth/revoke", data={"token": tokens["access_token"]})
    assert race["ran"] == db_retry.MAX_ATTEMPTS
    assert res.status_code == 503
    assert res.json()["error"] == "temporarily_unavailable"
    assert _works(tokens["access_token"])


# ----------------------------------------------------------- replay detection

def test_a_replayed_refresh_token_revokes_the_family_despite_a_conflict(web):
    first = _connect(web)
    second = _refresh(web, first["refresh_token"]).json()
    with rival("UPDATE mcp_tokens", _touch_tokens) as race:
        res = _refresh(web, first["refresh_token"])
    assert race["ran"] == 1
    assert res.status_code == 400 and res.json()["error"] == "invalid_grant"
    assert not _works(second["access_token"])
    assert _live_tokens() == 0


def test_a_replayed_code_revokes_its_tokens_despite_a_conflict(web):
    client_id, code = _new_code(web)
    tokens = _exchange(web, client_id, code).json()
    with rival("UPDATE mcp_tokens", _touch_tokens) as race:
        res = _exchange(web, client_id, code)
    assert race["ran"] == 1
    assert res.status_code == 400 and res.json()["error"] == "invalid_grant"
    assert not _works(tokens["access_token"])
    assert _live_tokens() == 0


# ------------------------------------------------------------------ exchanges

def test_two_refreshes_at_once_leave_the_winner_connected(web):
    first = _connect(web)
    won = {}

    def other_refresh():
        with Session(engine, autoflush=False) as db:
            won.update(oauth_service.exchange_refresh_token(
                db, refresh_token=first["refresh_token"], client_id=None, client_secret=None, scope=None,
            ))

    with rival("UPDATE mcp_tokens", other_refresh) as race:
        res = _refresh(web, first["refresh_token"])
    assert race["ran"] == 1
    assert res.status_code == 400 and res.json()["error"] == "invalid_grant"
    assert _works(won["access_token"])


def test_two_exchanges_of_one_code_at_once_leave_the_winner_connected(web):
    client_id, code = _new_code(web)
    won = {}

    def other_exchange():
        with Session(engine, autoflush=False) as db:
            won.update(oauth_service.exchange_authorization_code(
                db, code=code, redirect_uri=REDIRECT, client_id=client_id,
                code_verifier=VERIFIER, client_secret=None, resource=None,
            ))

    with rival("UPDATE oauth_auth_codes", other_exchange) as race:
        res = _exchange(web, client_id, code)
    assert race["ran"] == 1
    assert res.status_code == 400 and res.json()["error"] == "invalid_grant"
    assert _works(won["access_token"])


def test_a_refresh_that_lost_an_unrelated_race_can_be_tried_again(web):
    """The refresh token was not used up, so the app must not be told it is invalid."""
    first = _connect(web)

    def touch_client():
        with engine.begin() as conn:
            conn.execute(text("UPDATE oauth_clients SET last_used_at = last_used_at"))

    with rival("UPDATE oauth_clients", touch_client) as race:
        res = _refresh(web, first["refresh_token"])
    assert race["ran"] == 1
    assert res.status_code == 503 and res.json()["error"] == "temporarily_unavailable"
    again = _refresh(web, first["refresh_token"])
    assert again.status_code == 200
    assert _works(again.json()["access_token"])


# ----------------------------------------------- saves that lose on their commit

@contextmanager
def _failing_commits(times: int):
    left = [times]

    def before_commit(_session):
        if left[0]:
            left[0] -= 1
            raise OperationalError("COMMIT", {}, psycopg.errors.SerializationFailure("could not serialize access"))

    event.listen(Session, "before_commit", before_commit)
    try:
        yield
    finally:
        event.remove(Session, "before_commit", before_commit)


def test_registration_is_saved_again_after_a_conflict(web):
    with _failing_commits(1):
        res = web.post("/oauth/register", json={"redirect_uris": [REDIRECT]})
    assert res.status_code == 201
    with Session(engine) as db:
        assert db.get(OAuthClient, res.json()["client_id"]) is not None


def test_registration_that_keeps_losing_answers_503(web):
    with _failing_commits(99):
        res = web.post("/oauth/register", json={"redirect_uris": [REDIRECT]})
    assert res.status_code == 503


# --------------------------------------------- /api routes, replayed as a whole

def _pat(web) -> dict:
    return web.post("/api/mcp/tokens", json={"label": "Laptop"}).json()


def test_a_created_token_works_after_a_conflict(web):
    with _failing_commits(1):
        res = web.post("/api/mcp/tokens", json={"label": "Laptop"})
    assert res.status_code == 201
    assert _works(res.json()["token"])
    assert _live_tokens() == 1


def test_an_approved_code_works_after_a_conflict(web):
    client_id = web.post("/oauth/register", json={"redirect_uris": [REDIRECT]}).json()["client_id"]
    with _failing_commits(1):
        res = web.post("/api/oauth/authorize/decision", json={
            "approved": True, "client_id": client_id, "redirect_uri": REDIRECT, "code_challenge": CHALLENGE,
        })
    code = res.json()["redirect_to"].split("code=")[1]
    assert _exchange(web, client_id, code).status_code == 200


def test_revoking_your_own_token_sticks(web):
    pat = _pat(web)
    with rival("UPDATE mcp_tokens", _touch_tokens) as race:
        res = web.delete(f"/api/mcp/tokens/{pat['id']}")
    assert race["ran"] == 1
    assert res.status_code == 204
    assert not _works(pat["token"])


def test_revoking_your_own_token_never_claims_a_false_success(web):
    pat = _pat(web)
    with rival("UPDATE mcp_tokens", _touch_tokens, times=99):
        res = web.delete(f"/api/mcp/tokens/{pat['id']}")
    assert res.status_code == 409
    assert _works(pat["token"])


def test_disconnecting_an_app_sticks(web):
    tokens = _connect(web)
    family = web.get("/api/mcp/access").json()["grants"][0]["family_id"]
    with rival("UPDATE mcp_tokens", _touch_tokens) as race:
        res = web.delete(f"/api/mcp/grants/{family}")
    assert race["ran"] == 1
    assert res.status_code == 204
    assert not _works(tokens["access_token"])
    assert _live_tokens() == 0


# ---------------------------------------------------- who a local token stands for

def test_a_passphrase_token_stops_working_once_people_sign_in_individually(web, monkeypatch):
    pat = _pat(web)
    tokens = _connect(web)
    assert _works(pat["token"])
    monkeypatch.setattr(settings, "COGNITO_USER_POOL_ID", "ca-central-1_test")
    monkeypatch.setattr(settings, "COGNITO_CLIENT_ID", "test-client")
    assert not _works(pat["token"])
    assert not _works(tokens["access_token"])
    res = _refresh(web, tokens["refresh_token"])
    assert res.status_code == 400 and res.json()["error"] == "invalid_grant"


def test_a_disabled_local_person_has_no_token_access(web):
    pat = _pat(web)
    with Session(engine) as db:
        db.add(AppUser(user_key="owner", role=AppRole.OWNER.value, status=AppUserStatus.DISABLED.value))
        db.commit()
    assert not _works(pat["token"])
