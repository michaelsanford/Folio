"""AWS Cognito public-client authentication service (invite-only + TOTP MFA)."""

import json
import logging
import urllib.parse
from typing import Any

import segno
from botocore import UNSIGNED
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.core.config import settings

logger = logging.getLogger("folio.cognito")


class CognitoAuthError(Exception):
    """Raised when an AWS Cognito authentication step fails with a client-safe message."""

    def __init__(self, status_code: int, detail: str, session_expired: bool = False):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail
        self.session_expired = session_expired


def get_cognito_client():
    """Create an unsigned boto3 Cognito IDP client for public App Client flows."""
    import boto3  # lazy: keeps cold start fast

    return boto3.client(
        "cognito-idp",
        region_name=settings.COGNITO_REGION,
        config=Config(
            signature_version=UNSIGNED,
            connect_timeout=5,
            read_timeout=15,
        ),
    )


def build_totp_setup_payload(secret_code: str, username: str) -> dict[str, str]:
    """Build TOTP provisioning secret, otpauth URI, and inline SVG QR data URI."""
    label = urllib.parse.quote(f"Folio:{username}", safe=":")
    otpauth_uri = f"otpauth://totp/{label}?secret={secret_code}&issuer=Folio"
    qr_data_uri = segno.make(otpauth_uri, error="m").svg_data_uri(
        scale=5,
        border=2,
        dark="#111827",
        light="#ffffff",
    )
    return {
        "totp_secret": secret_code,
        "otpauth_uri": otpauth_uri,
        "qr_data_uri": qr_data_uri,
    }


def _map_client_error(exc: ClientError) -> CognitoAuthError:
    """Translate boto3 Cognito ClientError into a safe HTTP-level error without user enumeration."""
    error = exc.response.get("Error", {})
    code = error.get("Code", "")
    message = error.get("Message", "")

    if code == "NotAuthorizedException":
        if "session" in message.lower():
            return CognitoAuthError(
                401,
                "Your sign-in session expired. Please sign in again.",
                session_expired=True,
            )
        return CognitoAuthError(401, "Incorrect email or password.")

    if code == "UserNotFoundException":
        return CognitoAuthError(401, "Incorrect email or password.")

    if code == "InvalidPasswordException":
        return CognitoAuthError(
            400,
            "Password does not meet requirements (at least 20 characters, including a lowercase letter).",
        )

    if code in ("CodeMismatchException", "EnableSoftwareTokenMFAException"):
        return CognitoAuthError(
            400,
            "Invalid 6-digit authenticator code. Please try the current code.",
        )

    if code == "ExpiredCodeException":
        return CognitoAuthError(
            400,
            "Code expired. Please enter the current 6-digit code.",
        )

    if code in ("TooManyRequestsException", "LimitExceededException"):
        return CognitoAuthError(
            429,
            "Too many attempts. Please wait a moment and try again.",
        )

    if code == "PasswordResetRequiredException":
        return CognitoAuthError(400, "Password reset required by administrator.")

    if code in (
        "WebAuthnNotEnabledException",
        "WebAuthnConfigurationMissingException",
        "OperationNotEnabledException",
    ):
        return CognitoAuthError(400, "Passkeys are not enabled on this server yet.")

    if code == "WebAuthnChallengeNotFoundException":
        return CognitoAuthError(
            400,
            "Your passkey request expired. Please try again.",
            session_expired=True,
        )

    if code in (
        "WebAuthnRelyingPartyMismatchException",
        "WebAuthnClientMismatchException",
        "WebAuthnOriginNotAllowedException",
    ):
        return CognitoAuthError(400, "This passkey couldn't be verified for this site address.")

    if code == "WebAuthnCredentialNotSupportedException":
        return CognitoAuthError(
            400,
            "This authenticator isn't supported. Try a passkey with biometric or PIN verification.",
        )

    if code == "ResourceNotFoundException":
        return CognitoAuthError(404, "That passkey was already removed.")

    logger.warning(f"Unhandled Cognito ClientError {code}: {message}")
    return CognitoAuthError(400, "Authentication failed. Please try again.")


def _normalize_totp_code(totp_code: str | None) -> str:
    """Strip spaces/hyphens and validate a 6-digit TOTP authenticator code."""
    code = (totp_code or "").replace(" ", "").replace("-", "").strip()
    if len(code) != 6 or not code.isdigit():
        raise CognitoAuthError(
            400,
            "Please enter the 6-digit code from your authenticator app.",
        )
    return code


def _process_auth_response(
    resp: dict[str, Any],
    username: str,
    client: Any,
    depth: int = 0,
) -> dict[str, Any]:
    """Interpret a Cognito auth/challenge response or advance intermediate setup steps."""
    if depth > 4:
        raise CognitoAuthError(400, "Too many sign-in steps. Please start over.")

    if "AuthenticationResult" in resp:
        auth = resp["AuthenticationResult"]
        return {
            "status": "authenticated",
            "username": username,
            "access_token": auth["AccessToken"],
            "refresh_token": auth.get("RefreshToken"),
            "expires_in": int(auth.get("ExpiresIn", 86400)),
        }

    challenge = resp.get("ChallengeName")
    session = resp.get("Session")

    if challenge == "NEW_PASSWORD_REQUIRED":
        return {
            "status": "challenge",
            "challenge": "NEW_PASSWORD_REQUIRED",
            "session": session,
            "username": username,
            "message": "Choose a permanent passphrase (at least 20 characters, including a lowercase letter).",
        }

    if challenge == "SELECT_MFA_TYPE":
        next_resp = client.respond_to_auth_challenge(
            ClientId=settings.COGNITO_CLIENT_ID,
            ChallengeName="SELECT_MFA_TYPE",
            Session=session,
            ChallengeResponses={
                "USERNAME": username,
                "ANSWER": "SOFTWARE_TOKEN_MFA",
            },
        )
        return _process_auth_response(next_resp, username, client, depth=depth + 1)

    if challenge == "MFA_SETUP":
        assoc = client.associate_software_token(Session=session)
        totp_payload = build_totp_setup_payload(assoc["SecretCode"], username)
        return {
            "status": "challenge",
            "challenge": "MFA_SETUP",
            "session": assoc["Session"],
            "username": username,
            "message": "Scan this QR code with your authenticator app, then enter the 6-digit code.",
            **totp_payload,
        }

    if challenge == "SOFTWARE_TOKEN_MFA":
        return {
            "status": "challenge",
            "challenge": "SOFTWARE_TOKEN_MFA",
            "session": session,
            "username": username,
            "message": "Enter the 6-digit code from your authenticator app.",
        }

    raise CognitoAuthError(400, "Unsupported sign-in step. Please start over.")


def cognito_initiate_login(email: str, password: str) -> dict[str, Any]:
    """Start email/password authentication against the configured Cognito App Client."""
    clean_email = email.strip().lower()
    if not clean_email or not password:
        raise CognitoAuthError(400, "Email and password are required.")

    client = get_cognito_client()
    try:
        resp = client.initiate_auth(
            AuthFlow="USER_PASSWORD_AUTH",
            ClientId=settings.COGNITO_CLIENT_ID,
            AuthParameters={
                "USERNAME": clean_email,
                "PASSWORD": password,
            },
        )
        return _process_auth_response(resp, clean_email, client)
    except ClientError as exc:
        raise _map_client_error(exc) from exc
    except BotoCoreError as exc:
        logger.error(f"Cognito service transport error during sign-in: {exc}")
        raise CognitoAuthError(502, "Unable to reach the sign-in service right now. Please try again.") from exc


def cognito_respond_challenge(
    challenge: str,
    username: str,
    session: str,
    new_password: str | None = None,
    totp_code: str | None = None,
    device_name: str = "Folio Authenticator",
) -> dict[str, Any]:
    """Complete a Cognito sign-in challenge (NEW_PASSWORD_REQUIRED, MFA_SETUP, or SOFTWARE_TOKEN_MFA)."""
    clean_user = username.strip().lower()
    if not clean_user or not session:
        raise CognitoAuthError(400, "Missing sign-in session. Please start over.")

    client = get_cognito_client()
    try:
        if challenge == "NEW_PASSWORD_REQUIRED":
            if not new_password:
                raise CognitoAuthError(400, "New passphrase is required.")
            resp = client.respond_to_auth_challenge(
                ClientId=settings.COGNITO_CLIENT_ID,
                ChallengeName="NEW_PASSWORD_REQUIRED",
                Session=session,
                ChallengeResponses={
                    "USERNAME": clean_user,
                    "NEW_PASSWORD": new_password,
                },
            )
            return _process_auth_response(resp, clean_user, client)

        if challenge == "MFA_SETUP":
            code = _normalize_totp_code(totp_code)
            verify = client.verify_software_token(
                Session=session,
                UserCode=code,
                FriendlyDeviceName=device_name,
            )
            if verify.get("Status") != "SUCCESS":
                raise CognitoAuthError(
                    400,
                    "Invalid 6-digit authenticator code. Please try the current code.",
                )
            resp = client.respond_to_auth_challenge(
                ClientId=settings.COGNITO_CLIENT_ID,
                ChallengeName="MFA_SETUP",
                Session=verify["Session"],
                ChallengeResponses={
                    "USERNAME": clean_user,
                },
            )
            return _process_auth_response(resp, clean_user, client)

        if challenge == "SOFTWARE_TOKEN_MFA":
            code = _normalize_totp_code(totp_code)
            resp = client.respond_to_auth_challenge(
                ClientId=settings.COGNITO_CLIENT_ID,
                ChallengeName="SOFTWARE_TOKEN_MFA",
                Session=session,
                ChallengeResponses={
                    "USERNAME": clean_user,
                    "SOFTWARE_TOKEN_MFA_CODE": code,
                },
            )
            return _process_auth_response(resp, clean_user, client)

        raise CognitoAuthError(400, "Unsupported sign-in step. Please start over.")
    except ClientError as exc:
        raise _map_client_error(exc) from exc
    except BotoCoreError as exc:
        logger.error(f"Cognito service transport error during challenge: {exc}")
        raise CognitoAuthError(502, "Unable to reach the sign-in service right now. Please try again.") from exc


PASSKEY_UNAVAILABLE_MSG = (
    "Passkey sign-in isn't available for this account. "
    "Sign in with your email and password instead."
)


def cognito_initiate_passkey_login(email: str) -> dict[str, Any]:
    """Start a WebAuthn passkey sign-in via Cognito USER_AUTH."""
    clean_email = email.strip().lower()
    if not clean_email:
        raise CognitoAuthError(400, "Email address is required.")

    client = get_cognito_client()
    try:
        resp = client.initiate_auth(
            AuthFlow="USER_AUTH",
            ClientId=settings.COGNITO_CLIENT_ID,
            AuthParameters={
                "USERNAME": clean_email,
                "PREFERRED_CHALLENGE": "WEB_AUTHN",
            },
        )
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code in ("UserNotFoundException", "NotAuthorizedException"):
            raise CognitoAuthError(401, PASSKEY_UNAVAILABLE_MSG) from exc
        raise _map_client_error(exc) from exc
    except BotoCoreError as exc:
        logger.error(f"Cognito service transport error during passkey begin: {exc}")
        raise CognitoAuthError(502, "Unable to reach the sign-in service right now. Please try again.") from exc

    if resp.get("ChallengeName") != "WEB_AUTHN":
        raise CognitoAuthError(401, PASSKEY_UNAVAILABLE_MSG)

    params = resp.get("ChallengeParameters") or {}
    raw_options = params.get("CREDENTIAL_REQUEST_OPTIONS")
    if isinstance(raw_options, str):
        try:
            options = json.loads(raw_options)
        except ValueError as exc:
            logger.error("Invalid CREDENTIAL_REQUEST_OPTIONS JSON from Cognito")
            raise CognitoAuthError(502, "Unable to start passkey sign-in right now. Please try again.") from exc
    else:
        options = raw_options

    session = resp.get("Session")
    if not session or not isinstance(options, dict):
        raise CognitoAuthError(502, "Unable to start passkey sign-in right now. Please try again.")

    return {
        "session": session,
        "username": params.get("USERNAME") or clean_email,
        "options": options,
    }


def cognito_complete_passkey_login(
    username: str,
    session: str,
    credential: dict[str, Any],
    email: str | None = None,
) -> dict[str, Any]:
    """Verify a signed WebAuthn assertion with Cognito and issue session tokens."""
    clean_user = username.strip()
    if not clean_user or not session:
        raise CognitoAuthError(400, "Missing sign-in session. Please start over.")

    display_user = (email or "").strip().lower() or clean_user
    client = get_cognito_client()
    try:
        resp = client.respond_to_auth_challenge(
            ClientId=settings.COGNITO_CLIENT_ID,
            ChallengeName="WEB_AUTHN",
            Session=session,
            ChallengeResponses={
                "USERNAME": clean_user,
                "CREDENTIAL": json.dumps(credential),
            },
        )
        return _process_auth_response(resp, display_user, client)
    except ClientError as exc:
        error = exc.response.get("Error", {})
        if error.get("Code") == "NotAuthorizedException":
            if "session" in (error.get("Message") or "").lower():
                raise CognitoAuthError(
                    401,
                    "Your sign-in session expired. Please sign in again.",
                    session_expired=True,
                ) from exc
            raise CognitoAuthError(401, "Passkey verification failed. Please try again.") from exc
        raise _map_client_error(exc) from exc
    except BotoCoreError as exc:
        logger.error(f"Cognito service transport error during passkey verify: {exc}")
        raise CognitoAuthError(502, "Unable to reach the sign-in service right now. Please try again.") from exc


def _map_passkey_mgmt_error(exc: ClientError, action: str) -> CognitoAuthError:
    error = exc.response.get("Error", {})
    code = error.get("Code", "")
    if code in ("NotAuthorizedException", "ForbiddenException"):
        return CognitoAuthError(401, "Your session expired. Please sign in again.", session_expired=True)
    logger.warning(f"Cognito passkey {action} failed: {code}")
    return _map_client_error(exc)


def cognito_list_passkeys(access_token: str) -> list[dict[str, Any]]:
    """List registered WebAuthn passkeys for the signed-in user."""
    client = get_cognito_client()
    items: list[dict[str, Any]] = []
    next_token: str | None = None
    try:
        for _ in range(20):
            kwargs: dict[str, Any] = {"AccessToken": access_token}
            if next_token:
                kwargs["NextToken"] = next_token
            resp = client.list_web_authn_credentials(**kwargs)
            for cred in resp.get("Credentials") or []:
                items.append({
                    "credential_id": cred.get("CredentialId", ""),
                    "friendly_name": cred.get("FriendlyCredentialName") or "Passkey",
                    "relying_party_id": cred.get("RelyingPartyId"),
                    "authenticator_attachment": cred.get("AuthenticatorAttachment"),
                    "transports": list(cred.get("AuthenticatorTransports") or []),
                    "created_at": cred.get("CreatedAt"),
                })
            next_token = resp.get("NextToken")
            if not next_token:
                break
        return items
    except ClientError as exc:
        raise _map_passkey_mgmt_error(exc, "list") from exc
    except BotoCoreError as exc:
        logger.error(f"Cognito transport error listing passkeys: {exc}")
        raise CognitoAuthError(502, "Unable to reach the sign-in service right now. Please try again.") from exc


def cognito_start_passkey_registration(access_token: str) -> dict[str, Any]:
    """Request WebAuthn CredentialCreationOptions from Cognito for the signed-in user."""
    client = get_cognito_client()
    try:
        resp = client.start_web_authn_registration(AccessToken=access_token)
    except ClientError as exc:
        raise _map_passkey_mgmt_error(exc, "start registration") from exc
    except BotoCoreError as exc:
        logger.error(f"Cognito transport error starting passkey registration: {exc}")
        raise CognitoAuthError(502, "Unable to reach the sign-in service right now. Please try again.") from exc

    raw_options = resp.get("CredentialCreationOptions")
    if isinstance(raw_options, str):
        try:
            options = json.loads(raw_options)
        except ValueError as exc:
            raise CognitoAuthError(502, "Unable to start passkey setup right now. Please try again.") from exc
    else:
        options = raw_options

    if not isinstance(options, dict):
        raise CognitoAuthError(502, "Unable to start passkey setup right now. Please try again.")
    return options


def cognito_complete_passkey_registration(access_token: str, credential: dict[str, Any]) -> None:
    """Register a newly created WebAuthn credential with Cognito."""
    client = get_cognito_client()
    try:
        client.complete_web_authn_registration(
            AccessToken=access_token,
            Credential=credential,
        )
    except ClientError as exc:
        raise _map_passkey_mgmt_error(exc, "complete registration") from exc
    except BotoCoreError as exc:
        logger.error(f"Cognito transport error completing passkey registration: {exc}")
        raise CognitoAuthError(502, "Unable to reach the sign-in service right now. Please try again.") from exc


def cognito_delete_passkey(access_token: str, credential_id: str) -> None:
    """Remove a registered WebAuthn passkey from the signed-in user's Cognito profile."""
    client = get_cognito_client()
    try:
        client.delete_web_authn_credential(
            AccessToken=access_token,
            CredentialId=credential_id,
        )
    except ClientError as exc:
        raise _map_passkey_mgmt_error(exc, "delete") from exc
    except BotoCoreError as exc:
        logger.error(f"Cognito transport error deleting passkey: {exc}")
        raise CognitoAuthError(502, "Unable to reach the sign-in service right now. Please try again.") from exc


def cognito_refresh_session(refresh_token: str) -> dict[str, Any] | None:
    """Exchange a Cognito refresh token for a fresh access token, returning None if invalid."""
    if not refresh_token:
        return None
    client = get_cognito_client()
    try:
        resp = client.initiate_auth(
            AuthFlow="REFRESH_TOKEN_AUTH",
            ClientId=settings.COGNITO_CLIENT_ID,
            AuthParameters={
                "REFRESH_TOKEN": refresh_token,
            },
        )
        auth = resp.get("AuthenticationResult")
        if not auth or not auth.get("AccessToken"):
            return None
        return {
            "access_token": auth["AccessToken"],
            "refresh_token": auth.get("RefreshToken"),
            "expires_in": int(auth.get("ExpiresIn", 86400)),
        }
    except (ClientError, BotoCoreError) as exc:
        logger.debug(f"Cognito token refresh failed: {exc}")
        return None


def cognito_global_sign_out(access_token: str | None) -> None:
    """Best-effort revocation of active Cognito refresh/access tokens for this user session."""
    if not access_token:
        return
    try:
        client = get_cognito_client()
        client.global_sign_out(AccessToken=access_token)
    except Exception as exc:
        logger.debug(f"Cognito global_sign_out ignored: {exc}")


_REFUSED_REVOCATION = frozenset(
    {
        "NotAuthorizedException",
        "UnauthorizedException",
        "InvalidParameterException",
        "UnsupportedTokenTypeException",
        "UnsupportedOperationException",
        "OperationNotEnabledException",
        "ForbiddenException",
    }
)


def cognito_revoke_refresh_token(refresh_token: str | None) -> None:
    """End the session the refresh token belongs to, even once its access token
    has expired. Raises only for a failure worth retrying: a refusal is the same
    every time (usually the token no longer works), and must not leave someone
    unable to sign out."""
    if not refresh_token:
        return
    try:
        get_cognito_client().revoke_token(Token=refresh_token, ClientId=settings.COGNITO_CLIENT_ID)
    except (ClientError, BotoCoreError) as exc:
        code = exc.response.get("Error", {}).get("Code", "") if isinstance(exc, ClientError) else ""
        logger.warning("Could not revoke the refresh token: %s", code or type(exc).__name__)
        if code in _REFUSED_REVOCATION:
            return
        raise CognitoAuthError(
            502, "Couldn't reach the sign-in service, so you're still signed in. Please try again."
        ) from exc


# ---------------------------------------------------------------------------
# Administration (people management). These calls are signed with the Lambda
# role, which may call them only on this deployment's user pool.
# ---------------------------------------------------------------------------
_admin_client = None


def get_cognito_admin_client():
    """Signed Cognito IDP client for the Admin* APIs (cached per process)."""
    global _admin_client
    if _admin_client is None:
        import boto3  # lazy: keeps cold start fast

        _admin_client = boto3.client(
            "cognito-idp",
            region_name=settings.COGNITO_REGION,
            config=Config(connect_timeout=5, read_timeout=15, retries={"max_attempts": 2}),
        )
    return _admin_client


def _attributes(user: dict) -> dict[str, str]:
    raw = user.get("Attributes") or user.get("UserAttributes") or []
    return {a["Name"]: a.get("Value", "") for a in raw}


def _admin_error(exc: Exception, action: str) -> CognitoAuthError:
    if isinstance(exc, ClientError):
        code = exc.response.get("Error", {}).get("Code", "")
        if code == "UserNotFoundException":
            return CognitoAuthError(404, "That person no longer has a sign-in.")
        if code in ("TooManyRequestsException", "LimitExceededException"):
            return CognitoAuthError(429, "Too many requests. Please wait a moment and try again.")
        if code == "InvalidParameterException":
            return CognitoAuthError(400, "That email address can't be used.")
        logger.warning(f"Cognito {action} failed: {code}")
    else:
        logger.error(f"Cognito {action} transport error: {exc}")
    return CognitoAuthError(502, "The sign-in service couldn't complete that. Please try again.")


def admin_get_user(username: str) -> dict[str, str] | None:
    """``{"sub", "email", "email_verified", "name", "status", "enabled"}`` for a pool user, None if absent."""
    try:
        user = get_cognito_admin_client().admin_get_user(
            UserPoolId=settings.COGNITO_USER_POOL_ID, Username=username
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "UserNotFoundException":
            return None
        raise _admin_error(exc, "get user") from exc
    except BotoCoreError as exc:
        raise _admin_error(exc, "get user") from exc
    attrs = _attributes(user)
    return {
        "sub": attrs.get("sub", ""),
        "email": attrs.get("email", "").lower(),
        "email_verified": attrs.get("email_verified", "false").lower(),
        "name": attrs.get("name", ""),
        "status": user.get("UserStatus", ""),
        "enabled": "true" if user.get("Enabled", True) else "false",
    }


def admin_set_name(username: str, name: str) -> None:
    """Store the person's name in their sign-in profile (standard ``name``)."""
    try:
        get_cognito_admin_client().admin_update_user_attributes(
            UserPoolId=settings.COGNITO_USER_POOL_ID,
            Username=username,
            UserAttributes=[{"Name": "name", "Value": name}],
        )
    except (ClientError, BotoCoreError) as exc:
        raise _admin_error(exc, "set name") from exc


def admin_invite_user(email: str, name: str | None = None) -> dict[str, str]:
    """Create the person and email their invitation. Idempotent.

    Returns ``{"sub", "email", "status", "created"}``. When the email already
    has a sign-in, nothing is sent and ``created`` is "false".
    """
    client = get_cognito_admin_client()
    try:
        resp = client.admin_create_user(
            UserPoolId=settings.COGNITO_USER_POOL_ID,
            Username=email,
            UserAttributes=[
                {"Name": "email", "Value": email},
                {"Name": "email_verified", "Value": "true"},
                *([{"Name": "name", "Value": name}] if name else []),
            ],
            DesiredDeliveryMediums=["EMAIL"],
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "UsernameExistsException":
            existing = admin_get_user(email)
            if existing is None:
                raise _admin_error(exc, "invite") from exc
            return {**existing, "created": "false"}
        raise _admin_error(exc, "invite") from exc
    except BotoCoreError as exc:
        raise _admin_error(exc, "invite") from exc
    user = resp.get("User", {})
    attrs = _attributes(user)
    return {
        "sub": attrs.get("sub", ""),
        "email": attrs.get("email", email).lower(),
        "status": user.get("UserStatus", "FORCE_CHANGE_PASSWORD"),
        "created": "true",
    }


def admin_resend_invite(email: str) -> None:
    try:
        get_cognito_admin_client().admin_create_user(
            UserPoolId=settings.COGNITO_USER_POOL_ID,
            Username=email,
            MessageAction="RESEND",
            DesiredDeliveryMediums=["EMAIL"],
        )
    except (ClientError, BotoCoreError) as exc:
        raise _admin_error(exc, "resend invitation") from exc


def admin_set_enabled(username: str, enabled: bool) -> None:
    """Enable or disable sign-in; disabling also revokes every session."""
    client = get_cognito_admin_client()
    pool = settings.COGNITO_USER_POOL_ID
    try:
        if enabled:
            client.admin_enable_user(UserPoolId=pool, Username=username)
        else:
            client.admin_disable_user(UserPoolId=pool, Username=username)
            client.admin_user_global_sign_out(UserPoolId=pool, Username=username)
    except (ClientError, BotoCoreError) as exc:
        raise _admin_error(exc, "enable" if enabled else "disable") from exc


def admin_delete_user(username: str) -> None:
    """Delete the sign-in. Missing users are already gone."""
    try:
        get_cognito_admin_client().admin_delete_user(
            UserPoolId=settings.COGNITO_USER_POOL_ID, Username=username
        )
    except ClientError as exc:
        if exc.response.get("Error", {}).get("Code") == "UserNotFoundException":
            return
        raise _admin_error(exc, "delete") from exc
    except BotoCoreError as exc:
        raise _admin_error(exc, "delete") from exc
