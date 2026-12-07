"""Self-service WebAuthn passkey management for the signed-in user."""
from __future__ import annotations

import re
from datetime import datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response, status
from pydantic import BaseModel, field_validator

from app.api.auth import validate_webauthn_credential
from app.core.cognito import (
    CognitoAuthError,
    cognito_complete_passkey_registration,
    cognito_delete_passkey,
    cognito_list_passkeys,
    cognito_start_passkey_registration,
)
from app.core.config import settings
from app.core.security import get_token_from_request

router = APIRouter(prefix="/me/passkeys", tags=["Passkeys"])

_CREDENTIAL_ID_RE = re.compile(r"^[A-Za-z0-9_=-]{1,512}$")


class PasskeyInfo(BaseModel):
    credential_id: str
    friendly_name: str
    relying_party_id: str | None = None
    authenticator_attachment: str | None = None
    transports: list[str] = []
    created_at: datetime | None = None


class PasskeyListResponse(BaseModel):
    enabled: bool
    passkeys: list[PasskeyInfo]


class PasskeyRegisterBeginResponse(BaseModel):
    options: dict[str, Any]


class PasskeyRegisterCompleteRequest(BaseModel):
    credential: dict[str, Any]

    @field_validator("credential")
    @classmethod
    def _check_credential(cls, value: dict[str, Any]) -> dict[str, Any]:
        return validate_webauthn_credential(value)


class PasskeyRegisterCompleteResponse(BaseModel):
    registered: bool = True


def _require_cognito_access_token(request: Request) -> str:
    if not settings.is_cognito_enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Passkeys require account sign-in.",
        )
    token = get_token_from_request(request)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return token


@router.get("", response_model=PasskeyListResponse)
def list_my_passkeys(request: Request):
    """List the caller's registered passkeys (empty with enabled=False in local mode)."""
    if not settings.is_cognito_enabled:
        return PasskeyListResponse(enabled=False, passkeys=[])

    token = _require_cognito_access_token(request)
    try:
        creds = cognito_list_passkeys(token)
    except CognitoAuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    return PasskeyListResponse(
        enabled=True,
        passkeys=[PasskeyInfo(**item) for item in creds],
    )


@router.post("/register/begin", response_model=PasskeyRegisterBeginResponse)
def begin_passkey_registration(request: Request):
    """Start WebAuthn passkey registration for the signed-in Cognito user."""
    request.state.no_replay = True
    token = _require_cognito_access_token(request)
    try:
        options = cognito_start_passkey_registration(token)
    except CognitoAuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    return PasskeyRegisterBeginResponse(options=options)


@router.post(
    "/register/complete",
    response_model=PasskeyRegisterCompleteResponse,
    status_code=status.HTTP_201_CREATED,
)
def complete_passkey_registration(
    body: PasskeyRegisterCompleteRequest,
    request: Request,
):
    """Finish WebAuthn passkey registration for the signed-in Cognito user."""
    request.state.no_replay = True
    token = _require_cognito_access_token(request)
    try:
        cognito_complete_passkey_registration(token, body.credential)
    except CognitoAuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    return PasskeyRegisterCompleteResponse(registered=True)


@router.delete("/{credential_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_my_passkey(credential_id: str, request: Request):
    """Delete one of the caller's registered WebAuthn passkeys."""
    request.state.no_replay = True
    token = _require_cognito_access_token(request)
    if not _CREDENTIAL_ID_RE.fullmatch(credential_id):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid passkey identifier.",
        )
    try:
        cognito_delete_passkey(token, credential_id)
    except CognitoAuthError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)
