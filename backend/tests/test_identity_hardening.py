"""Who someone is comes from their verified sign-in, never from what they send.

- A passkey sign-in cannot claim another person's email (and so the owner role).
- A member cannot link themselves to a household member who already has
  accounts, which would make them an owner of (and show them) those accounts.
"""
import pytest
from fastapi.testclient import TestClient

import app.api.auth as auth_api
import app.core.cognito as cognito
from app.api import people as people_api
from app.core.config import settings
from app.core.database import get_db
from app.core.rate_limit import login_limiter
from app.core.security import require_auth
from app.main import app
from app.models.account import Account, AccountVisibility
from app.models.app_user import AppUser
from app.models.household import HouseholdMember
from tests.test_people_and_roles import invited

OWNER_EMAIL = "owner@example.com"


def claims_for(sub: str, email: str | None = None) -> dict:
    claims = {"sub": sub, "token_use": "access", "client_id": "test-client", "username": sub}
    if email:
        claims["email"] = email
    return claims


@pytest.fixture
def as_person(db_session, monkeypatch):
    monkeypatch.setattr(settings, "COGNITO_USER_POOL_ID", "ca-central-1_test")
    monkeypatch.setattr(settings, "COGNITO_CLIENT_ID", "test-client")
    monkeypatch.setattr(settings, "FOLIO_OWNER_EMAIL", "")
    monkeypatch.setattr(cognito, "admin_get_user", lambda username: None)
    monkeypatch.setattr(people_api, "admin_set_name", lambda *a, **k: None)
    people_api.invite_limiter.clear()
    login_limiter.clear()
    current = {"claims": claims_for("owner-sub", OWNER_EMAIL)}

    def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[require_auth] = lambda: current["claims"]
    with TestClient(app) as client:
        def switch(sub: str, email: str | None = None) -> TestClient:
            current["claims"] = claims_for(sub, email)
            return client

        yield switch
    app.dependency_overrides.clear()


def _role(db_session, key: str) -> str:
    db_session.expire_all()
    return db_session.get(AppUser, key).role


def test_passkey_sign_in_cannot_claim_the_owner_email(as_person, db_session, monkeypatch):
    as_person("owner-sub", OWNER_EMAIL).get("/api/people/me")
    invited(db_session, "member-sub", "member@example.com")
    assert _role(db_session, "cognito:member-sub") == "MEMBER"
    monkeypatch.setattr(settings, "FOLIO_OWNER_EMAIL", OWNER_EMAIL)

    # The member signs in with their own passkey but sends the owner's email.
    monkeypatch.setattr(
        auth_api,
        "cognito_complete_passkey_login",
        lambda username, session, credential, email=None: {
            "status": "authenticated",
            "access_token": "member-token",
            "expires_in": 3600,
            "username": (email or username),
        },
    )
    monkeypatch.setattr(auth_api, "decode_cognito_token", lambda token: claims_for("member-sub"))
    monkeypatch.setattr(auth_api, "verify_edge_origin", lambda request: None)
    monkeypatch.setattr(auth_api, "validate_webauthn_credential", lambda value: value)
    monkeypatch.setattr(
        cognito,
        "admin_get_user",
        lambda username: {"sub": "member-sub", "email": "member@example.com", "email_verified": "true"},
    )

    res = as_person("member-sub").post(
        "/api/auth/cognito/passkey/complete",
        json={"username": "member@example.com", "email": OWNER_EMAIL, "session": "s", "credential": {"id": "x"}},
    )
    assert res.status_code == 200, res.text
    assert _role(db_session, "cognito:member-sub") == "MEMBER"
    assert db_session.get(AppUser, "cognito:member-sub").email == "member@example.com"


def test_unverified_profile_email_never_makes_an_owner(as_person, db_session, monkeypatch):
    as_person("owner-sub", OWNER_EMAIL).get("/api/people/me")
    monkeypatch.setattr(settings, "FOLIO_OWNER_EMAIL", "boss@example.com")
    monkeypatch.setattr(
        cognito,
        "admin_get_user",
        lambda username: {"sub": "x-sub", "email": "boss@example.com", "email_verified": "false"},
    )
    me = as_person("x-sub").get("/api/people/me").json()
    assert me["role"] == "VIEWER"


def _member_with_private_account(db_session, name: str) -> HouseholdMember:
    member = HouseholdMember(name=name, role="Partner")
    db_session.add(member)
    db_session.flush()
    account = Account(name=f"{name} savings", type="SAVINGS", visibility=AccountVisibility.PRIVATE.value)
    account.owners = [member]
    db_session.add(account)
    db_session.commit()
    return member


def test_member_cannot_link_to_a_member_with_accounts(as_person, db_session):
    as_person("owner-sub", OWNER_EMAIL).get("/api/people/me")
    target = _member_with_private_account(db_session, "Sam")

    invited(db_session, "member-sub", "member@example.com")
    member = as_person("member-sub", "member@example.com")
    res = member.patch("/api/people/me", json={"member_id": target.id})
    assert res.status_code == 403
    assert res.json()["detail"]["code"] == "member_has_accounts"
    assert member.get("/api/accounts").json() == [] or all(
        a.get("name") != "Sam savings" for a in member.get("/api/accounts").json()
    )


def test_member_can_link_to_a_member_without_accounts(as_person, db_session):
    as_person("owner-sub", OWNER_EMAIL).get("/api/people/me")
    empty = HouseholdMember(name="Alex", role="Partner")
    db_session.add(empty)
    db_session.commit()

    invited(db_session, "member-sub", "member@example.com")
    res = as_person("member-sub", "member@example.com").patch("/api/people/me", json={"member_id": empty.id})
    assert res.status_code == 200
    assert res.json()["member_id"] == empty.id


def test_welcome_by_name_does_not_claim_a_member_with_accounts(as_person, db_session):
    as_person("owner-sub", OWNER_EMAIL).get("/api/people/me")
    target = _member_with_private_account(db_session, "Sam")

    invited(db_session, "member-sub", "member@example.com")
    res = as_person("member-sub", "member@example.com").post("/api/people/me/welcome", json={"name": "Sam"})
    assert res.status_code == 200
    assert res.json()["member_id"] != target.id
    assert res.json()["needs_welcome"] is False


def test_owner_can_still_link_to_a_member_with_accounts(as_person, db_session):
    owner = as_person("owner-sub", OWNER_EMAIL)
    owner.get("/api/people/me")
    target = _member_with_private_account(db_session, "Sam")
    res = owner.patch("/api/people/me", json={"member_id": target.id})
    assert res.status_code == 200
