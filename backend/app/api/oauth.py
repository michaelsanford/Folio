"""OAuth 2.1 discovery/token/registration/revocation routes & PAT management API."""
from __future__ import annotations

import base64
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.actor import Actor, authorize
from app.core.config import settings
from app.core.database import get_db
from app.core.rate_limit import client_key
from app.services.mcp.oauth_service import (
    OAuthError,
    authorization_server_metadata,
    build_authorize_context,
    create_pat,
    decide_authorization,
    exchange_authorization_code,
    exchange_refresh_token,
    list_user_mcp_access,
    protected_resource_metadata,
    register_dynamic_client,
    resolve_public_base_url,
    revoke_token,
    revoke_user_grant_family,
    revoke_user_token,
)

def _require_mcp_enabled() -> None:
    if not settings.FOLIO_MCP_ENABLED:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not Found")


# Public routes mounted at the app root (when FOLIO_MCP_ENABLED=true).
public_router = APIRouter(
    tags=["OAuth 2.1 / MCP Discovery"],
    dependencies=[Depends(_require_mcp_enabled)],
)

# Authenticated SPA routes mounted under /api (protected by Depends(authorize)).
api_router = APIRouter(
    tags=["MCP Access"],
    dependencies=[Depends(_require_mcp_enabled)],
)


def _oauth_error_response(exc: OAuthError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": exc.error, "error_description": exc.description},
        headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
    )


def _extract_basic_client_creds(request: Request) -> tuple[str | None, str | None]:
    auth = request.headers.get("authorization") or ""
    if not auth.lower().startswith("basic "):
        return None, None
    try:
        decoded = base64.b64decode(auth[6:].strip()).decode("utf-8")
    except Exception:
        return None, None
    if ":" not in decoded:
        return None, None
    cid, secret = decoded.split(":", 1)
    return cid, secret


# ---------------------------------------------------------------------------
# RFC 9728 / RFC 8414 Discovery
# ---------------------------------------------------------------------------


@public_router.get("/.well-known/oauth-protected-resource", include_in_schema=False)
@public_router.get("/.well-known/oauth-protected-resource/mcp", include_in_schema=False)
def get_protected_resource_metadata(request: Request):
    return protected_resource_metadata(resolve_public_base_url(request))


@public_router.get("/.well-known/oauth-authorization-server", include_in_schema=False)
@public_router.get("/.well-known/openid-configuration", include_in_schema=False)
def get_authorization_server_metadata(request: Request):
    return authorization_server_metadata(resolve_public_base_url(request))


# ---------------------------------------------------------------------------
# RFC 7591 Dynamic Client Registration
# ---------------------------------------------------------------------------


@public_router.post("/oauth/register", include_in_schema=False)
async def oauth_register(request: Request, db: Session = Depends(get_db)):
    try:
        payload = await request.json()
    except Exception:
        return _oauth_error_response(OAuthError("invalid_client_metadata", "Request body must be valid JSON."))
    if not isinstance(payload, dict):
        return _oauth_error_response(OAuthError("invalid_client_metadata", "Request body must be a JSON object."))
    try:
        created = register_dynamic_client(db, payload, client_key(request))
    except OAuthError as exc:
        return _oauth_error_response(exc)
    return JSONResponse(status_code=status.HTTP_201_CREATED, content=created)


# ---------------------------------------------------------------------------
# OAuth 2.1 Token & Revocation Endpoints
# ---------------------------------------------------------------------------


@public_router.post("/oauth/token", include_in_schema=False)
async def oauth_token(request: Request, db: Session = Depends(get_db)):
    content_type = (request.headers.get("content-type") or "").lower()
    if "application/json" in content_type:
        try:
            form: dict[str, Any] = await request.json()
        except Exception:
            return _oauth_error_response(OAuthError("invalid_request", "Invalid JSON body."))
    else:
        parsed_form = await request.form()
        form = {k: str(v) for k, v in parsed_form.items()}

    basic_id, basic_secret = _extract_basic_client_creds(request)
    client_id = str(form.get("client_id") or basic_id or "").strip()
    client_secret = form.get("client_secret") or basic_secret
    grant_type = str(form.get("grant_type") or "").strip()

    try:
        if grant_type == "authorization_code":
            payload = exchange_authorization_code(
                db,
                code=str(form.get("code") or ""),
                redirect_uri=str(form.get("redirect_uri") or ""),
                client_id=client_id,
                code_verifier=str(form.get("code_verifier") or ""),
                client_secret=str(client_secret) if client_secret else None,
                resource=str(form.get("resource") or "") or None,
            )
        elif grant_type == "refresh_token":
            payload = exchange_refresh_token(
                db,
                refresh_token=str(form.get("refresh_token") or ""),
                client_id=client_id or None,
                client_secret=str(client_secret) if client_secret else None,
                scope=str(form.get("scope") or "") or None,
            )
        else:
            raise OAuthError("unsupported_grant_type", f"Unsupported grant_type: {grant_type or 'missing'}")
    except OAuthError as exc:
        return _oauth_error_response(exc)

    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content=payload,
        headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
    )


@public_router.post("/oauth/revoke", include_in_schema=False)
async def oauth_revoke(request: Request, db: Session = Depends(get_db)):
    content_type = (request.headers.get("content-type") or "").lower()
    token = ""
    if "application/json" in content_type:
        try:
            body = await request.json()
            if isinstance(body, dict):
                token = str(body.get("token") or "")
        except Exception:
            token = ""
    else:
        form = await request.form()
        token = str(form.get("token") or "")
    try:
        revoke_token(db, token)
    except OAuthError as exc:
        return _oauth_error_response(exc)
    return Response(status_code=status.HTTP_200_OK, headers={"Cache-Control": "no-store"})


# ---------------------------------------------------------------------------
# Authenticated SPA Consent & PAT Management
# ---------------------------------------------------------------------------


class OAuthDecisionRequest(BaseModel):
    approved: bool
    response_type: str = "code"
    client_id: str
    redirect_uri: str
    code_challenge: str
    code_challenge_method: str = "S256"
    granted_scopes: list[str] = Field(default_factory=lambda: ["mcp:read"])
    resource: str | None = None
    state: str | None = None


class CreateMcpTokenRequest(BaseModel):
    label: str = Field(..., min_length=1, max_length=120)
    scopes: list[str] = Field(default_factory=lambda: ["mcp:read"])
    expires_in_days: int | None = Field(default=90, ge=1, le=3650)
    expires_at: str | None = Field(default=None, max_length=64)


@api_router.get("/oauth/authorize/context")
def get_oauth_authorize_context(
    request: Request,
    response_type: str = Query("code"),
    client_id: str = Query(...),
    redirect_uri: str = Query(...),
    code_challenge: str = Query(...),
    code_challenge_method: str = Query("S256"),
    scope: str | None = Query(None),
    resource: str | None = Query(None),
    state: str | None = Query(None),
    db: Session = Depends(get_db),
    actor: Actor = Depends(authorize),
):
    try:
        return build_authorize_context(
            db,
            actor,
            response_type=response_type,
            client_id=client_id,
            redirect_uri=redirect_uri,
            code_challenge=code_challenge,
            code_challenge_method=code_challenge_method,
            scope=scope,
            resource=resource,
            state=state,
            public_base=resolve_public_base_url(request),
        )
    except OAuthError as exc:
        return _oauth_error_response(exc)


@api_router.post("/oauth/authorize/decision")
def post_oauth_authorize_decision(
    request: Request,
    body: OAuthDecisionRequest,
    db: Session = Depends(get_db),
    actor: Actor = Depends(authorize),
):
    try:
        redirect_to = decide_authorization(
            db,
            actor,
            approved=body.approved,
            response_type=body.response_type,
            client_id=body.client_id,
            redirect_uri=body.redirect_uri,
            code_challenge=body.code_challenge,
            code_challenge_method=body.code_challenge_method,
            granted_scopes=body.granted_scopes,
            resource=body.resource,
            state=body.state,
            public_base=resolve_public_base_url(request),
        )
    except OAuthError as exc:
        return _oauth_error_response(exc)
    return {"redirect_to": redirect_to}


@api_router.get("/mcp/access")
def get_mcp_access(
    db: Session = Depends(get_db),
    actor: Actor = Depends(authorize),
):
    return list_user_mcp_access(db, actor.user_key)


@api_router.post("/mcp/tokens", status_code=status.HTTP_201_CREATED)
def post_mcp_token(
    body: CreateMcpTokenRequest,
    db: Session = Depends(get_db),
    actor: Actor = Depends(authorize),
):
    return create_pat(
        db,
        actor,
        label=body.label,
        scopes=body.scopes,
        expires_in_days=body.expires_in_days,
        expires_at=body.expires_at,
    )


@api_router.delete("/mcp/tokens/{token_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_mcp_token(
    token_id: str,
    db: Session = Depends(get_db),
    actor: Actor = Depends(authorize),
):
    revoke_user_token(db, actor.user_key, token_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@api_router.delete("/mcp/grants/{family_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_mcp_grant(
    family_id: str,
    db: Session = Depends(get_db),
    actor: Actor = Depends(authorize),
):
    revoke_user_grant_family(db, actor.user_key, family_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
