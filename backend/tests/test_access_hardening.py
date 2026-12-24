"""Connecting apps, sign-in limits, pausing access and signing out."""
from __future__ import annotations

import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from botocore.exceptions import EndpointConnectionError
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, select, text
from sqlalchemy.orm import Session

from app.api import people as people_api
from app.core import rate_limit, sign_in_throttle
from app.core.config import settings
from app.core.database import get_db
from app.core.security import COOKIE_NAME, REFRESH_COOKIE_NAME
from app.main import app
from app.models.app_user import AppUser
from app.models.mcp_oauth import McpToken, OAuthAuthCode, OAuthClient
from app.models.sign_in_attempt import SignInAttempt
from app.services.mcp import oauth_service
from tests.conftest import engine
from tests.test_auth_and_security import (  # noqa: F401 - fixture
    _cognito_client_error,
    _enable_test_cognito,
    reset_auth_settings,
)
from tests.test_mcp_token_conflicts import CHALLENGE, REDIRECT, _connect, _new_code, _refresh, web  # noqa: F401
from tests.test_people_and_roles import as_person  # noqa: F401 - fixture

NOW = oauth_service._utcnow

DECEPTIVE = [
    "https://assistant.example@evil.example/cb",
    "https://user:pw@evil.example/cb",
    "http://evil.example\\@127.0.0.1/cb",
    "https://assistant.example\\.evil.example/cb",
    "https://assistant.example /cb",
    "https://assistant.example/c\tb",
    "https://assistant.example/cb\n",
    "https://assistant.example/\x00cb",
    "https://assistant.example/\u00a0cb",
    "https://evil%2eexample/cb",
    "https://[::1/cb",
]


# ---------------------------------------------------------- redirect addresses

@pytest.mark.parametrize("uri", DECEPTIVE)
def test_a_redirect_that_can_mislead_is_refused(uri):
    assert oauth_service.validate_redirect_uri(uri) is False


@pytest.mark.parametrize("uri", [
    "https://assistant.example/cb?x=1&y=%20z",
    "https://assistant.example:8443/cb",
    "http://127.0.0.1:43210/callback",
    "http://localhost/callback",
    "http://[::1]:3000/callback",
])
def test_ordinary_redirects_are_accepted(uri):
    assert oauth_service.validate_redirect_uri(uri) is True


def _authorize_params(client_id: str, redirect: str) -> dict:
    return {"client_id": client_id, "redirect_uri": redirect, "code_challenge": CHALLENGE}


@pytest.mark.parametrize("uri", DECEPTIVE[:3])
def test_a_client_registered_before_the_rule_is_refused_too(web, uri):  # noqa: F811
    with Session(engine) as db:
        db.add(OAuthClient(
            client_id="old", client_name="Assistant", redirect_uris=[uri],
            token_endpoint_auth_method="none", is_cimd=False, created_at=NOW(),
        ))
        db.commit()
    shown = web.get("/api/oauth/authorize/context", params=_authorize_params("old", uri))
    decided = web.post("/api/oauth/authorize/decision", json={"approved": True, **_authorize_params("old", uri)})
    assert shown.status_code == 400 and shown.json()["error"] == "invalid_redirect_uri"
    assert decided.status_code == 400


def test_the_consent_screen_gets_the_host_and_port(web):  # noqa: F811
    uri = "https://Assistant.Example:8443/cb"
    client_id = web.post("/oauth/register", json={"redirect_uris": [uri]}).json()["client_id"]
    shown = web.get("/api/oauth/authorize/context", params=_authorize_params(client_id, uri))
    assert shown.json()["redirect_host"] == "assistant.example:8443"


# ------------------------------------------------------------- app registrations

def _client(db: Session, name: str, age: timedelta) -> str:
    db.add(OAuthClient(
        client_id=name, client_name=name, redirect_uris=[REDIRECT],
        token_endpoint_auth_method="none", is_cimd=False, created_at=NOW() - age,
    ))
    return name


def _token(db: Session, client_id: str | None, *, kind: str = "oauth_refresh", family: str | None = None,
           expires: timedelta | None = timedelta(days=1), revoked: timedelta | None = None,
           user: str = "owner") -> str:
    token_id = str(uuid.uuid4())
    db.add(McpToken(
        id=token_id, token_hash=uuid.uuid4().hex, token_prefix="folio_x", token_kind=kind,
        family_id=family or str(uuid.uuid4()), user_key=user, client_id=client_id, label="x", scopes="mcp:read",
        expires_at=None if expires is None else NOW() + expires,
        revoked_at=None if revoked is None else NOW() + revoked,
        created_at=NOW() - timedelta(days=100),
    ))
    return token_id


def _register(web):  # noqa: F811
    oauth_service._dcr_limiter.clear()
    return web.post("/oauth/register", json={"redirect_uris": [REDIRECT]})


def _clients() -> set[str]:
    with Session(engine) as db:
        return set(db.scalars(select(OAuthClient.client_id)))


def test_abandoned_registrations_go_after_an_hour(web):  # noqa: F811
    with Session(engine) as db:
        _client(db, "abandoned", timedelta(hours=2))
        _client(db, "deciding", timedelta(minutes=30))
        _token(db, _client(db, "connected", timedelta(days=90)))
        _token(db, _client(db, "lapsed", timedelta(days=90)), expires=timedelta(days=-5))
        _token(db, _client(db, "long-gone", timedelta(days=90)), expires=timedelta(days=-31))
        _token(db, _client(db, "long-revoked", timedelta(days=90)), revoked=timedelta(days=-31))
        db.commit()
    assert _register(web).status_code == 201  # drops the abandoned one, then the dead tokens
    assert _register(web).status_code == 201  # their clients go with the next registration
    left = _clients()
    assert {"deciding", "connected", "lapsed"} <= left
    assert not {"abandoned", "long-gone", "long-revoked"} & left


def test_a_full_house_makes_room_without_touching_live_grants(web, monkeypatch):  # noqa: F811
    monkeypatch.setattr(oauth_service, "DCR_MAX_ACTIVE_CLIENTS", 4)
    with Session(engine) as db:
        _token(db, _client(db, "connected", timedelta(days=90)))
        _token(db, _client(db, "lapsed", timedelta(days=80)), expires=timedelta(days=-1))
        _client(db, "older", timedelta(minutes=20))
        _client(db, "newer", timedelta(minutes=10))
        db.commit()
    gone = []
    for _ in range(3):
        before = _clients()
        assert _register(web).status_code == 201
        gone.append((before - _clients()).pop())
        # Keep the new ones from being the next to go.
        with Session(engine) as db:
            for client_id in _clients() - {"connected", "lapsed", "older", "newer"}:
                _token(db, client_id)
            db.commit()
    assert gone == ["older", "newer", "lapsed"]
    refused = _register(web)
    assert refused.status_code == 429
    assert "connected" in _clients()


def test_an_approved_client_is_not_evicted_before_it_collects_its_tokens(web, monkeypatch):  # noqa: F811
    monkeypatch.setattr(oauth_service, "DCR_MAX_ACTIVE_CLIENTS", 1)
    client_id, _code = _new_code(web)
    assert _register(web).status_code == 429
    assert client_id in _clients()


def test_dead_tokens_are_deleted_in_batches(db_session):
    long_ago = timedelta(days=-31)
    for _ in range(5):
        _token(db_session, None, kind="pat", revoked=long_ago)
    _token(db_session, None, kind="pat", expires=None)
    _token(db_session, None, kind="pat", revoked=timedelta(days=-29))
    db_session.commit()
    assert oauth_service.delete_dead_tokens(db_session, limit=3) == 3
    assert oauth_service.delete_dead_tokens(db_session, limit=3) == 2
    assert oauth_service.delete_dead_tokens(db_session, limit=3) == 0
    assert db_session.scalar(select(func.count()).select_from(McpToken)) == 2


def test_replaying_an_old_refresh_token_still_revokes_a_live_family(web):  # noqa: F811
    first = _connect(web)
    second = _refresh(web, first["refresh_token"]).json()
    with Session(engine) as db:
        old = db.scalar(select(McpToken).where(
            McpToken.token_hash == oauth_service.hash_token(first["refresh_token"])
        ))
        old.revoked_at = old.expires_at = NOW() - timedelta(days=60)
        db.commit()
        assert oauth_service.delete_dead_tokens(db) == 0
    replay = _refresh(web, first["refresh_token"])
    assert replay.status_code == 400
    assert _refresh(web, second["refresh_token"]).status_code == 400
    # Nothing in the family works any more, so the rows can go in time.
    with Session(engine) as db:
        db.execute(text("UPDATE mcp_tokens SET revoked_at = revoked_at - interval '60 days'"))
        db.execute(text("UPDATE oauth_auth_codes SET expires_at = expires_at - interval '60 days'"))
        db.commit()
        oauth_service.delete_dead_tokens(db)
        assert db.scalar(select(func.count()).select_from(McpToken)) == 0
        assert db.scalar(select(func.count()).select_from(OAuthAuthCode)) == 0


# ------------------------------------------------------------------ rate limits

def _from(host: str, viewer: str | None = None):
    headers = {rate_limit.VIEWER_ADDRESS_HEADER: viewer} if viewer else {}
    return SimpleNamespace(headers=headers, client=SimpleNamespace(host=host))


def test_ipv6_callers_are_counted_by_network(monkeypatch):
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")
    key = rate_limit.client_key
    assert key(_from("2001:db8:1:2::1")) == key(_from("2001:db8:1:2:ffff::9")) == "2001:db8:1:2::/64"
    assert key(_from("2001:db8:1:3::1")) != key(_from("2001:db8:1:2::1"))
    assert key(_from("192.0.2.7")) == key(_from("::ffff:192.0.2.7")) == "192.0.2.7"
    assert key(_from("testclient")) == "testclient"
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "edge")
    assert key(_from("10.0.0.1", "2001:db8:1:2::1:443")) == "2001:db8:1:2::/64"
    assert key(_from("10.0.0.1", "192.0.2.7:443")) == "192.0.2.7"


def test_the_password_alone_does_not_reset_the_code_limit(unauthenticated_client, monkeypatch, reset_auth_settings):  # noqa: F811
    _enable_test_cognito()
    provider = MagicMock()
    provider.initiate_auth.return_value = {"ChallengeName": "SOFTWARE_TOKEN_MFA", "Session": "s"}
    provider.respond_to_auth_challenge.side_effect = _cognito_client_error("CodeMismatchException", "no")
    monkeypatch.setattr("app.core.cognito.get_cognito_client", lambda: provider)
    statuses = []
    for _ in range(10):
        unauthenticated_client.post(
            "/api/auth/cognito/login", json={"email": "a@example.com", "password": "p"}
        )
        res = unauthenticated_client.post("/api/auth/cognito/challenge", json={
            "challenge": "SOFTWARE_TOKEN_MFA", "username": "a@example.com", "session": "s", "totp_code": "123456",
        })
        statuses.append(res.status_code)
    assert statuses == [400] * 8 + [429] * 2


@pytest.fixture
def passphrase(monkeypatch, reset_auth_settings):  # noqa: F811
    """Passphrase mode, with real sessions and a new process for every request."""
    monkeypatch.setattr(settings, "FOLIO_MASTER_PASSWORD", "correct horse")
    monkeypatch.setattr(settings, "FOLIO_MASTER_PASSWORD_HASH", "")
    monkeypatch.setattr(settings, "COGNITO_USER_POOL_ID", "")
    monkeypatch.setattr(settings, "FOLIO_ORIGIN_VERIFY_SECRET", "")

    def fresh_db():
        with Session(engine, autoflush=False) as db:
            yield db

    def wipe():
        with engine.begin() as conn:
            conn.execute(delete(SignInAttempt.__table__))

    app.dependency_overrides[get_db] = fresh_db
    wipe()
    with TestClient(app) as client:
        def attempt(password: str):
            rate_limit.login_limiter.clear()
            return client.post("/api/auth/login", json={"password": password})

        yield attempt
    app.dependency_overrides.clear()
    rate_limit.login_limiter.clear()
    wipe()


def _attempts() -> int:
    with Session(engine) as db:
        return db.scalar(select(func.count()).select_from(SignInAttempt))


def _age_attempts(seconds: int) -> None:
    with engine.begin() as conn:
        conn.execute(text("UPDATE sign_in_attempts SET attempted_at = attempted_at - make_interval(secs => :s)"),
                     {"s": seconds})


def test_passphrase_failures_are_counted_across_instances(passphrase):
    assert [passphrase("wrong").status_code for _ in range(10)] == [401] * 8 + [429] * 2
    blocked = passphrase("correct horse")
    assert blocked.status_code == 429
    assert 0 < int(blocked.headers["Retry-After"]) <= 300
    # Hammering while blocked neither adds rows nor makes the wait longer.
    assert _attempts() == 8
    _age_attempts(301)
    assert passphrase("correct horse").status_code == 200


def test_a_correct_passphrase_clears_the_count(passphrase):
    for _ in range(7):
        passphrase("wrong")
    assert passphrase("correct horse").status_code == 200
    assert _attempts() == 0
    assert passphrase("wrong").status_code == 401


def test_expired_attempts_are_deleted_by_later_ones(passphrase):
    for _ in range(5):
        passphrase("wrong")
    _age_attempts(301)
    passphrase("wrong")
    assert _attempts() == 1


def test_one_caller_never_blocks_another(db_session):
    for _ in range(12):
        sign_in_throttle.begin_attempt(db_session, "192.0.2.1")
    assert sign_in_throttle.begin_attempt(db_session, "192.0.2.1") > 0
    assert sign_in_throttle.begin_attempt(db_session, "192.0.2.2") == 0


def test_simultaneous_guesses_cannot_exceed_the_limit(passphrase):
    def guess(_):
        with Session(engine, autoflush=False) as db:
            return sign_in_throttle.begin_attempt(db, "192.0.2.1")

    with ThreadPoolExecutor(12) as pool:
        results = list(pool.map(guess, range(40)))
    assert results.count(0) <= 8
    assert _attempts() == results.count(0)


# ------------------------------------------------------- pausing and signing out

@pytest.mark.parametrize("how", ["pause", "remove"])
def test_losing_access_ends_ai_access_for_good(as_person, db_session, monkeypatch, how):  # noqa: F811
    monkeypatch.setattr(people_api, "admin_set_enabled", lambda u, enabled: None)
    monkeypatch.setattr(people_api, "admin_delete_user", lambda u: None)
    owner = as_person("owner-sub", "owner@example.com")
    owner.get("/api/people/me")
    db_session.add(AppUser(user_key="cognito:p", email="p@example.com", role="MEMBER", status="ACTIVE"))
    theirs = [
        _token(db_session, None, kind="pat", expires=None, user="cognito:p"),
        _token(db_session, "app", user="cognito:p"),
    ]
    mine = _token(db_session, None, kind="pat", expires=None, user="cognito:owner-sub")
    db_session.add(OAuthAuthCode(
        code_hash="c", client_id="app", user_key="cognito:p", redirect_uri=REDIRECT, scopes="mcp:read",
        code_challenge=CHALLENGE, code_challenge_method="S256", expires_at=NOW() + timedelta(minutes=1),
        created_at=NOW(),
    ))
    db_session.commit()

    if how == "pause":
        paused = owner.patch("/api/people/cognito:p", json={"status": "DISABLED"})
        assert paused.status_code == 200
        resumed = owner.patch("/api/people/cognito:p", json={"status": "ACTIVE"})
        assert resumed.status_code == 200
    else:
        removed = owner.delete("/api/people/cognito:p")
        assert removed.status_code == 204
    db_session.expire_all()
    assert all(db_session.get(McpToken, t).revoked_at is not None for t in theirs)
    assert db_session.get(McpToken, mine).revoked_at is None
    assert db_session.get(OAuthAuthCode, "c").expires_at <= NOW()


def test_resuming_access_revokes_tokens_from_an_earlier_pause(as_person, db_session, monkeypatch):  # noqa: F811
    monkeypatch.setattr(people_api, "admin_set_enabled", lambda u, enabled: None)
    owner = as_person("owner-sub", "owner@example.com")
    owner.get("/api/people/me")
    db_session.add(AppUser(user_key="cognito:p", email="p@example.com", role="MEMBER", status="DISABLED"))
    token = _token(db_session, None, kind="pat", expires=None, user="cognito:p")
    db_session.commit()
    resumed = owner.patch("/api/people/cognito:p", json={"status": "ACTIVE"})
    assert resumed.status_code == 200
    db_session.expire_all()
    assert db_session.get(McpToken, token).revoked_at is not None


@pytest.fixture
def signed_in(unauthenticated_client, monkeypatch, reset_auth_settings):  # noqa: F811
    _enable_test_cognito()
    provider = MagicMock()
    monkeypatch.setattr("app.core.cognito.get_cognito_client", lambda: provider)
    unauthenticated_client.cookies.set(REFRESH_COOKIE_NAME, "refresh")
    return unauthenticated_client, provider


def test_signing_out_revokes_the_refresh_token_without_an_access_token(signed_in):
    client, provider = signed_in
    res = client.post("/api/auth/logout")
    assert res.status_code == 200
    provider.revoke_token.assert_called_once_with(Token="refresh", ClientId=settings.COGNITO_CLIENT_ID)


@pytest.mark.parametrize(
    "code", ["NotAuthorizedException", "UnauthorizedException", "UnsupportedTokenTypeException", "UnsupportedOperationException"]
)
def test_a_refusal_that_a_retry_cannot_change_does_not_stop_signing_out(signed_in, code):
    client, provider = signed_in
    provider.revoke_token.side_effect = _cognito_client_error(code, "refused")
    response = client.post("/api/auth/logout")
    assert response.status_code == 200


@pytest.mark.parametrize("code", ["TooManyRequestsException", "InternalErrorException"])
def test_a_temporary_failure_to_sign_out_can_be_retried(signed_in, code):
    client, provider = signed_in
    provider.revoke_token.side_effect = _cognito_client_error(code, "later")
    response = client.post("/api/auth/logout")
    assert response.status_code == 502
    assert not response.headers.get_list("set-cookie")


def test_a_sign_out_that_could_not_revoke_says_so_and_can_be_retried(signed_in):
    client, provider = signed_in
    client.cookies.set(COOKIE_NAME, "access")
    provider.revoke_token.side_effect = EndpointConnectionError(endpoint_url="https://idp.example")
    failed = client.post("/api/auth/logout")
    assert failed.status_code == 502
    assert "still signed in" in failed.json()["detail"]
    assert not failed.headers.get_list("set-cookie")
    provider.revoke_token.side_effect = None
    retried = client.post("/api/auth/logout")
    assert retried.status_code == 200
    assert any(REFRESH_COOKIE_NAME in c and "Max-Age=0" in c for c in retried.headers.get_list("set-cookie"))


# ------------------------------------------------------------------- who gets in

def test_a_sign_in_without_an_invitation_can_only_view(as_person):  # noqa: F811
    as_person("owner-sub", "owner@example.com").get("/api/people/me")
    stranger = as_person("other-sub", "other@example.com")
    assert stranger.get("/api/people/me").json()["role"] == "VIEWER"
    res = stranger.post("/api/accounts", json={"name": "Nope", "type": "CHECKING"})
    assert res.status_code == 403


def test_a_removed_person_can_be_added_again(as_person, db_session, monkeypatch):  # noqa: F811
    subs = iter(["first", "second"])
    monkeypatch.setattr(people_api, "admin_delete_user", lambda u: None)
    monkeypatch.setattr(people_api, "admin_invite_user", lambda email, name=None: {
        "sub": next(subs), "email": email, "status": "FORCE_CHANGE_PASSWORD", "created": "true"})
    owner = as_person("owner-sub", "owner@example.com")
    owner.get("/api/people/me")
    body = {"name": "Robin", "access": "invite", "email": "robin@example.com", "role": "MEMBER"}
    first = owner.post("/api/people/add", json=body)
    assert first.status_code == 201
    removed = owner.delete("/api/people/cognito:first")
    assert removed.status_code == 204
    again = owner.post("/api/people/add", json=body)
    assert again.status_code == 201, again.text
    assert again.json()["person"]["status"] == "INVITED"
    assert db_session.get(AppUser, "cognito:first").status == "DISABLED"


def test_adding_someone_whose_access_is_paused_points_to_resuming_it(as_person, db_session, monkeypatch):  # noqa: F811
    monkeypatch.setattr(people_api, "admin_invite_user", lambda email, name=None: {
        "sub": "p", "email": email, "status": "CONFIRMED", "created": "false"})
    owner = as_person("owner-sub", "owner@example.com")
    owner.get("/api/people/me")
    db_session.add(AppUser(user_key="cognito:p", email="p@example.com", role="MEMBER", status="DISABLED"))
    db_session.commit()
    res = owner.post("/api/people/add", json={"name": "Robin", "access": "invite", "email": "p@example.com"})
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "access_paused"
