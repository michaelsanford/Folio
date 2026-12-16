"""Self-service WebAuthn passkey management endpoints (/api/me/passkeys)."""
from datetime import datetime, timezone
from unittest.mock import MagicMock

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient

from app.core.config import settings
from app.core.database import get_db
from app.core.security import COOKIE_NAME, require_auth
from app.main import app
from app.models.app_user import AppUser


def _cognito_error(code: str, message: str = "err") -> ClientError:
    return ClientError({"Error": {"Code": code, "Message": message}}, "CognitoOp")


@pytest.fixture
def cognito_passkey_client(db_session, monkeypatch):
    monkeypatch.setattr(settings, "COGNITO_USER_POOL_ID", "ca-central-1_test")
    monkeypatch.setattr(settings, "COGNITO_CLIENT_ID", "test-client")
    monkeypatch.setattr(settings, "COGNITO_REGION", "ca-central-1")
    monkeypatch.setattr(settings, "FOLIO_OWNER_EMAIL", "")

    current = {
        "claims": {
            "sub": "owner-sub",
            "token_use": "access",
            "client_id": "test-client",
            "username": "owner-sub",
            "email": "owner@example.com",
        }
    }

    def override_db():
        yield db_session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[require_auth] = lambda: current["claims"]

    with TestClient(app) as client:
        client.cookies.set(COOKIE_NAME, "cognito-access-jwt")

        def switch(sub: str, email: str | None = None) -> TestClient:
            current["claims"] = {
                "sub": sub,
                "token_use": "access",
                "client_id": "test-client",
                "username": sub,
                **({"email": email} if email else {}),
            }
            return client

        yield client, switch

    app.dependency_overrides.clear()


def test_passkeys_list_paginates_and_normalizes(cognito_passkey_client, monkeypatch):
    client, _ = cognito_passkey_client
    mock_cognito = MagicMock()
    monkeypatch.setattr("app.core.cognito.get_cognito_client", lambda: mock_cognito)

    t1 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
    mock_cognito.list_web_authn_credentials.side_effect = [
        {
            "Credentials": [
                {
                    "CredentialId": "cred-1",
                    "FriendlyCredentialName": "MacBook Pro Touch ID",
                    "RelyingPartyId": "d1111.cloudfront.net",
                    "AuthenticatorAttachment": "platform",
                    "AuthenticatorTransports": ["internal", "hybrid"],
                    "CreatedAt": t1,
                }
            ],
            "NextToken": "page-2",
        },
        {
            "Credentials": [
                {
                    "CredentialId": "cred-2",
                    "AuthenticatorAttachment": "cross-platform",
                    "AuthenticatorTransports": ["usb"],
                }
            ]
        },
    ]

    res = client.get("/api/me/passkeys")
    assert res.status_code == 200
    data = res.json()
    assert data["enabled"] is True
    assert len(data["passkeys"]) == 2
    assert data["passkeys"][0]["credential_id"] == "cred-1"
    assert data["passkeys"][0]["friendly_name"] == "MacBook Pro Touch ID"
    assert data["passkeys"][0]["transports"] == ["internal", "hybrid"]
    assert data["passkeys"][1]["friendly_name"] == "Passkey"
    assert mock_cognito.list_web_authn_credentials.call_count == 2


def test_passkeys_register_begin_and_complete_preserve_pqc_fields(cognito_passkey_client, monkeypatch):
    client, _ = cognito_passkey_client
    mock_cognito = MagicMock()
    monkeypatch.setattr("app.core.cognito.get_cognito_client", lambda: mock_cognito)

    creation_options = {
        "rp": {"id": "d1111.cloudfront.net", "name": "Folio"},
        "user": {"id": "dXNlci0x", "name": "owner@example.com", "displayName": "owner@example.com"},
        "challenge": "Y2hhbGxlbmdl",
        "pubKeyCredParams": [
            {"type": "public-key", "alg": -49},
            {"type": "public-key", "alg": -7},
        ],
        "extensions": {"credProps": True},
    }
    mock_cognito.start_web_authn_registration.return_value = {
        "CredentialCreationOptions": creation_options
    }

    begin = client.post("/api/me/passkeys/register/begin")
    assert begin.status_code == 200
    assert begin.json()["options"] == creation_options
    mock_cognito.start_web_authn_registration.assert_called_once_with(
        AccessToken="cognito-access-jwt"
    )

    credential = {
        "id": "Y3JlZC0x",
        "rawId": "Y3JlZC0x",
        "type": "public-key",
        "authenticatorAttachment": "platform",
        "response": {
            "clientDataJSON": "eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0",
            "attestationObject": "o2NmbXRkbm9uZQ",
            "transports": ["internal", "hybrid"],
        },
        "clientExtensionResults": {"credProps": {"rk": True}},
    }
    complete = client.post("/api/me/passkeys/register/complete", json={"credential": credential})
    assert complete.status_code == 201
    assert complete.json() == {"registered": True}
    # Cognito CompleteWebAuthnRegistration takes Credential as a dict Document (not JSON string)
    mock_cognito.complete_web_authn_registration.assert_called_once_with(
        AccessToken="cognito-access-jwt",
        Credential=credential,
    )


def test_passkeys_delete_and_id_validation(cognito_passkey_client, monkeypatch):
    client, _ = cognito_passkey_client
    mock_cognito = MagicMock()
    monkeypatch.setattr("app.core.cognito.get_cognito_client", lambda: mock_cognito)

    ok = client.delete("/api/me/passkeys/cred_ABC-123=")
    assert ok.status_code == 204
    mock_cognito.delete_web_authn_credential.assert_called_once_with(
        AccessToken="cognito-access-jwt",
        CredentialId="cred_ABC-123=",
    )

    bad = client.delete("/api/me/passkeys/bad$id")
    assert bad.status_code == 400


def test_viewer_can_manage_own_passkeys_and_disabled_is_blocked(cognito_passkey_client, db_session, monkeypatch):
    client, switch = cognito_passkey_client
    mock_cognito = MagicMock()
    monkeypatch.setattr("app.core.cognito.get_cognito_client", lambda: mock_cognito)

    # First user becomes OWNER
    assert client.get("/api/people/me").status_code == 200

    db_session.add(AppUser(user_key="cognito:viewer-sub", role="VIEWER", status="ACTIVE"))
    db_session.add(AppUser(user_key="cognito:disabled-sub", role="MEMBER", status="DISABLED"))
    db_session.commit()

    viewer = switch("viewer-sub", "viewer@example.com")
    # Still blocked from editing vault resources
    assert viewer.post("/api/accounts", json={"name": "Nope", "type": "CHECKING"}).status_code == 403

    # Allowed to manage their own passkeys
    mock_cognito.start_web_authn_registration.return_value = {
        "CredentialCreationOptions": {"challenge": "abc"}
    }
    begin = viewer.post("/api/me/passkeys/register/begin")
    assert begin.status_code == 200
    complete = (
        viewer.post(
            "/api/me/passkeys/register/complete",
            json={
                "credential": {
                    "id": "c1",
                    "rawId": "c1",
                    "type": "public-key",
                    "response": {"clientDataJSON": "a", "attestationObject": "b"},
                }
            },
        )
    )
    assert complete.status_code == 201
    removed = viewer.delete("/api/me/passkeys/c1")
    assert removed.status_code == 204

    disabled = switch("disabled-sub", "disabled@example.com")
    blocked = disabled.get("/api/me/passkeys")
    assert blocked.status_code == 403
    assert blocked.json()["detail"]["code"] == "account_disabled"


def test_passkeys_when_cognito_disabled(db_session, monkeypatch):
    monkeypatch.setattr(settings, "COGNITO_USER_POOL_ID", "")
    monkeypatch.setattr(settings, "COGNITO_CLIENT_ID", "")

    def override_db():
        yield db_session

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[require_auth] = lambda: {"sub": "owner"}
    try:
        with TestClient(app) as client:
            res = client.get("/api/me/passkeys")
            assert res.status_code == 200
            assert res.json() == {"enabled": False, "passkeys": []}
            begin = client.post("/api/me/passkeys/register/begin")
            assert begin.status_code == 400
            removed = client.delete("/api/me/passkeys/cred-1")
            assert removed.status_code == 400
    finally:
        app.dependency_overrides.clear()


@pytest.mark.parametrize(
    ("code", "expected_status", "snippet"),
    [
        ("WebAuthnNotEnabledException", 400, "not enabled"),
        ("WebAuthnChallengeNotFoundException", 400, "expired"),
        ("WebAuthnRelyingPartyMismatchException", 400, "site address"),
        ("WebAuthnCredentialNotSupportedException", 400, "isn't supported"),
        ("ResourceNotFoundException", 404, "already removed"),
        ("NotAuthorizedException", 401, "session expired"),
    ],
)
def test_cognito_webauthn_error_mappings(cognito_passkey_client, monkeypatch, code, expected_status, snippet):
    client, _ = cognito_passkey_client
    mock_cognito = MagicMock()
    monkeypatch.setattr("app.core.cognito.get_cognito_client", lambda: mock_cognito)
    mock_cognito.delete_web_authn_credential.side_effect = _cognito_error(code)

    res = client.delete("/api/me/passkeys/cred-1")
    assert res.status_code == expected_status
    assert snippet in res.json()["detail"].lower()


def test_cli_configure_passkeys_sets_mfa_before_sign_in_policy_and_preserves_pool():
    from app.cli import configure_passkeys

    calls: list[str] = []
    mock_client = MagicMock()
    mock_client.set_user_pool_mfa_config.side_effect = lambda **kw: calls.append("set_mfa")
    mock_client.describe_user_pool.return_value = {
        "UserPool": {
            "Id": "ca-central-1_pool",
            "Name": "folio-userpool-qa",
            "Policies": {
                "PasswordPolicy": {"MinimumLength": 20, "TemporaryPasswordValidityDays": 7},
                "SignInPolicy": {"AllowedFirstAuthFactors": ["PASSWORD"]},
            },
            "DeletionProtection": "ACTIVE",
            "LambdaConfig": {},
            "AutoVerifiedAttributes": ["email"],
            "VerificationMessageTemplate": {"DefaultEmailOption": "CONFIRM_WITH_CODE"},
            "UserAttributeUpdateSettings": {"AttributesRequireVerificationBeforeUpdate": []},
            "MfaConfiguration": "ON",
            "UserPoolTags": {
                "app": "folio",
                "env": "qa",
                "aws:cloudformation:stack-name": "folio-qa",
            },
            "AdminCreateUserConfig": {
                "AllowAdminCreateUserOnly": True,
                "UnusedAccountValidityDays": 7,
                "InviteMessageTemplate": {"EmailSubject": "Invite", "EmailMessage": "{####}"},
            },
            "UserPoolAddOns": {
                "AdvancedSecurityMode": "ENFORCED",
                "AdvancedSecurityAdditionalFlows": {},
            },
            "AccountRecoverySetting": {
                "RecoveryMechanisms": [{"Priority": 1, "Name": "verified_email"}]
            },
            "UserPoolTier": "PLUS",
        }
    }
    mock_client.update_user_pool.side_effect = lambda **kw: calls.append("update_pool")

    configure_passkeys(
        user_pool_id="ca-central-1_pool",
        relying_party_id="d111111abcdef8.cloudfront.net",
        region="ca-central-1",
        client=mock_client,
    )

    assert calls == ["set_mfa", "update_pool"]
    mock_client.set_user_pool_mfa_config.assert_called_once_with(
        UserPoolId="ca-central-1_pool",
        MfaConfiguration="ON",
        SoftwareTokenMfaConfiguration={"Enabled": True},
        WebAuthnConfiguration={
            "RelyingPartyId": "d111111abcdef8.cloudfront.net",
            "UserVerification": "required",
            "FactorConfiguration": "MULTI_FACTOR_WITH_USER_VERIFICATION",
        },
    )

    upd = mock_client.update_user_pool.call_args.kwargs
    assert upd["UserPoolId"] == "ca-central-1_pool"
    assert upd["Policies"]["SignInPolicy"]["AllowedFirstAuthFactors"] == ["PASSWORD", "WEB_AUTHN"]
    assert upd["DeletionProtection"] == "ACTIVE"
    assert upd["UserPoolTier"] == "PLUS"
    assert upd["AutoVerifiedAttributes"] == ["email"]
    assert upd["UserPoolAddOns"] == {"AdvancedSecurityMode": "ENFORCED"}
    assert "UserPoolTags" not in upd
    assert "UnusedAccountValidityDays" not in upd["AdminCreateUserConfig"]
    assert upd["AdminCreateUserConfig"]["AllowAdminCreateUserOnly"] is True
    assert "LambdaConfig" not in upd
    assert "UserAttributeUpdateSettings" not in upd


def test_cli_configure_passkeys_is_idempotent_when_webauthn_already_enabled():
    from app.cli import configure_passkeys

    mock_client = MagicMock()
    mock_client.describe_user_pool.return_value = {
        "UserPool": {
            "Policies": {
                "PasswordPolicy": {"MinimumLength": 20},
                "SignInPolicy": {"AllowedFirstAuthFactors": ["PASSWORD", "WEB_AUTHN"]},
            }
        }
    }

    configure_passkeys(
        user_pool_id="ca-central-1_pool",
        relying_party_id="d111111abcdef8.cloudfront.net",
        region="ca-central-1",
        client=mock_client,
    )

    mock_client.set_user_pool_mfa_config.assert_called_once()
    mock_client.update_user_pool.assert_not_called()



def test_cli_suspend_passkey_sign_in_drops_webauthn_and_keeps_the_pool():
    from app.cli import suspend_passkey_sign_in

    mock_client = MagicMock()
    mock_client.get_user_pool_mfa_config.return_value = {
        "MfaConfiguration": "ON",
        "WebAuthnConfiguration": {
            "RelyingPartyId": "d111111abcdef8.cloudfront.net",
            "FactorConfiguration": "MULTI_FACTOR_WITH_USER_VERIFICATION",
        },
    }
    mock_client.describe_user_pool.return_value = {
        "UserPool": {
            "Policies": {
                "PasswordPolicy": {"MinimumLength": 20},
                "SignInPolicy": {"AllowedFirstAuthFactors": ["PASSWORD", "WEB_AUTHN"]},
            },
            "DeletionProtection": "ACTIVE",
            "UserPoolTier": "PLUS",
        }
    }

    rp_id = suspend_passkey_sign_in("ca-central-1_pool", "ca-central-1", client=mock_client)

    assert rp_id == "d111111abcdef8.cloudfront.net"
    upd = mock_client.update_user_pool.call_args.kwargs
    assert upd["Policies"]["SignInPolicy"]["AllowedFirstAuthFactors"] == ["PASSWORD"]
    assert upd["Policies"]["PasswordPolicy"] == {"MinimumLength": 20}
    assert upd["DeletionProtection"] == "ACTIVE"
    assert upd["UserPoolTier"] == "PLUS"
    mock_client.set_user_pool_mfa_config.assert_not_called()


def test_cli_suspend_passkey_sign_in_is_a_no_op_without_webauthn():
    from app.cli import suspend_passkey_sign_in

    mock_client = MagicMock()
    mock_client.get_user_pool_mfa_config.return_value = {"MfaConfiguration": "ON"}
    mock_client.describe_user_pool.return_value = {
        "UserPool": {"Policies": {"SignInPolicy": {"AllowedFirstAuthFactors": ["PASSWORD"]}}}
    }

    assert suspend_passkey_sign_in("ca-central-1_pool", "ca-central-1", client=mock_client) is None
    mock_client.update_user_pool.assert_not_called()


_POOL_TEMPLATE = """\
Resources:
  FolioUserPool:
    Type: AWS::Cognito::UserPool
    Properties:
      UserPoolName: !Sub 'folio-userpool-${EnvironmentName}'
      MfaConfiguration: "ON"@EXTRA@
  FolioUserPoolClient:
    Type: AWS::Cognito::UserPoolClient
    Properties:
      UserPoolId: !Ref FolioUserPool
      ClientName: @CLIENT@
"""

# What CloudFormation returns for the deployed template: SAM's long-form tags,
# its Metadata stamp, no comments, different formatting.
_DEPLOYED = """\
Resources:
  FolioUserPool:
    Type: AWS::Cognito::UserPool
    Metadata:
      SamResourceId: FolioUserPool
    Properties:
      UserPoolName:
        Fn::Sub: folio-userpool-${EnvironmentName}
      MfaConfiguration: 'ON'
  FolioUserPoolClient:
    Type: AWS::Cognito::UserPoolClient
    Properties:
      UserPoolId:
        Ref: FolioUserPool
      ClientName: web
"""


@pytest.mark.parametrize(
    ("extra", "client", "changed"),
    [
        ("", "web", False),
        ("", "renamed-client", False),
        ("\n      UserAttributeUpdateSettings:\n        AttributesRequireVerificationBeforeUpdate: [email]", "web", True),
    ],
)
def test_cli_user_pool_changed_compares_only_the_pool(tmp_path, extra, client, changed):
    from app.cli import user_pool_changed

    local = tmp_path / "template.yaml"
    local.write_text(_POOL_TEMPLATE.replace("@EXTRA@", extra).replace("@CLIENT@", client), encoding="utf-8")
    cfn = MagicMock()
    cfn.get_template.return_value = {"TemplateBody": _DEPLOYED}

    assert user_pool_changed(str(local), "folio-qa", "ca-central-1", client=cfn) is changed
    cfn.get_template.assert_called_once_with(StackName="folio-qa", TemplateStage="Original")
