"""Passphrase sessions: signed out by a passphrase change, renewed while in use."""
from datetime import datetime, timedelta, timezone

import jwt
import pytest

from app.core.config import settings
from app.core.security import (
    COOKIE_NAME,
    LOCAL_TOKEN_ISSUER,
    create_access_token,
    decode_access_token,
    hash_password,
    local_session_needs_renewal,
)


@pytest.fixture
def passphrase(monkeypatch):
    monkeypatch.setattr(settings, "COGNITO_USER_POOL_ID", "")
    monkeypatch.setattr(settings, "COGNITO_CLIENT_ID", "")
    monkeypatch.setattr(settings, "FOLIO_MASTER_PASSWORD", "")
    monkeypatch.setattr(settings, "FOLIO_MASTER_PASSWORD_HASH", hash_password("FirstPassphrase-123"))


def test_changing_the_passphrase_signs_out_existing_sessions(passphrase, monkeypatch):
    token = create_access_token({"sub": "owner"})
    assert decode_access_token(token)["sub"] == "owner"
    monkeypatch.setattr(settings, "FOLIO_MASTER_PASSWORD_HASH", hash_password("SecondPassphrase-456"))
    assert decode_access_token(token) is None
    assert decode_access_token(create_access_token({"sub": "owner"}))["sub"] == "owner"


def test_tokens_without_a_version_are_refused(passphrase):
    exp = datetime.now(timezone.utc) + timedelta(hours=1)
    legacy = jwt.encode({"sub": "owner", "exp": exp, "iss": LOCAL_TOKEN_ISSUER}, settings.SECRET_KEY, "HS256")
    assert decode_access_token(legacy) is None


def test_sessions_last_a_week_and_are_renewed_after_a_day(passphrase, unauthenticated_client):
    assert settings.SESSION_EXPIRE_DAYS == 7
    fresh = decode_access_token(create_access_token({"sub": "owner"}))
    assert local_session_needs_renewal(fresh) is False

    old = create_access_token({"sub": "owner"})
    payload = decode_access_token(old)
    payload["iat"] = int((datetime.now(timezone.utc) - timedelta(days=2)).timestamp())
    aged = jwt.encode(payload, settings.SECRET_KEY, "HS256")
    assert local_session_needs_renewal(decode_access_token(aged)) is True

    unauthenticated_client.cookies.set(COOKIE_NAME, aged)
    res = unauthenticated_client.get("/api/auth/status")
    assert res.status_code == 200 and res.json()["authenticated"] is True
    renewed = res.cookies.get(COOKIE_NAME)
    assert renewed and renewed != aged
    assert local_session_needs_renewal(decode_access_token(renewed)) is False
