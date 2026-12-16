"""OAuth 2.1 authorization server for the MCP connector.

Authorization code + PKCE (S256 only), dynamic client registration (public clients), refresh-token
rotation with reuse detection, token revocation. The authorize step is the dashboard's own user login.
Tokens are opaque random strings stored only as SHA-256 hashes and are valid for the /mcp endpoint only.
"""
import base64
import hashlib
import html
import json
import logging
import os
import secrets
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import parse_qsl, urlencode, urlparse, urlsplit, urlunsplit

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from sqlalchemy import func
from sqlalchemy.orm import Session

import models
from database import get_db
from utils import verify_password

logger = logging.getLogger(__name__)
router = APIRouter()

SCOPE = "tasks:agent"
MCP_PATH = "/mcp"
CODE_TTL = timedelta(minutes=5)
ACCESS_TTL = timedelta(hours=1)
REFRESH_TTL = timedelta(days=90)
MAX_CLIENTS = 500


# ───────────────────────────── helpers ─────────────────────────────

def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: Optional[datetime]) -> Optional[datetime]:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _token() -> str:
    return secrets.token_urlsafe(32)


def base_url(request: Request) -> str:
    configured = (os.getenv("PUBLIC_BASE_URL") or "").strip().rstrip("/")
    if configured:
        return configured
    railway = (os.getenv("RAILWAY_PUBLIC_DOMAIN") or "").strip().strip("/")
    if railway:  # set automatically by Railway: gives one stable, https issuer
        return f"https://{railway}"
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme).split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc).split(",")[0].strip()
    return f"{proto}://{host}"


def resource_url(request: Request) -> str:
    return base_url(request) + MCP_PATH


def _allowed_redirect_hosts() -> list:
    raw = os.getenv("MCP_ALLOWED_REDIRECT_HOSTS", "claude.ai,claude.com")
    return [h.strip().lower() for h in raw.split(",") if h.strip()]


def _is_loopback(host: str) -> bool:
    return host in ("localhost", "127.0.0.1", "::1", "[::1]")


def redirect_uri_allowed(uri: str) -> bool:
    try:
        parts = urlsplit(uri)
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    if not host or parts.fragment or parts.username or parts.password:
        return False
    if parts.scheme == "http":
        return _is_loopback(host)
    if parts.scheme != "https":
        return False
    return any(host == h or host.endswith("." + h) for h in _allowed_redirect_hosts())


def _oauth_error(error: str, description: str, status: int = 400) -> JSONResponse:
    return JSONResponse({"error": error, "error_description": description}, status_code=status,
                        headers={"Cache-Control": "no-store", "Pragma": "no-cache"})


def _redirect_with(redirect_uri: str, params: dict) -> RedirectResponse:
    parts = urlsplit(redirect_uri)
    query = parse_qsl(parts.query, keep_blank_values=True) + [(k, v) for k, v in params.items() if v is not None]
    url = urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))
    return RedirectResponse(url, status_code=302, headers={"Cache-Control": "no-store"})


# ───────────────────────────── login throttling ─────────────────────────────

_FAILS: dict = {}
_LOCK_AFTER, _WINDOW = 5, 15 * 60


def _throttle_key(request: Request, username: str) -> tuple:
    ip = (request.headers.get("x-forwarded-for") or (request.client.host if request.client else "")).split(",")[0].strip()
    return (ip, username.lower())


def _locked(key: tuple) -> bool:
    now = time.time()
    recent = [t for t in _FAILS.get(key, []) if now - t < _WINDOW]
    _FAILS[key] = recent
    return len(recent) >= _LOCK_AFTER


def _record_failure(key: tuple) -> None:
    _FAILS.setdefault(key, []).append(time.time())


# ───────────────────────────── discovery ─────────────────────────────

def _as_metadata(request: Request) -> dict:
    base = base_url(request)
    return {
        "issuer": base,
        "authorization_endpoint": f"{base}/oauth/authorize",
        "token_endpoint": f"{base}/oauth/token",
        "registration_endpoint": f"{base}/oauth/register",
        "revocation_endpoint": f"{base}/oauth/revoke",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": [SCOPE],
    }


@router.get("/.well-known/oauth-authorization-server")
@router.get("/.well-known/oauth-authorization-server/mcp")
@router.get("/.well-known/openid-configuration")
def authorization_server_metadata(request: Request):
    return JSONResponse(_as_metadata(request), headers={"Cache-Control": "public, max-age=300"})


@router.get("/.well-known/oauth-protected-resource")
@router.get("/.well-known/oauth-protected-resource/mcp")
def protected_resource_metadata(request: Request):
    return JSONResponse({
        "resource": resource_url(request),
        "authorization_servers": [base_url(request)],
        "bearer_methods_supported": ["header"],
        "scopes_supported": [SCOPE],
        "resource_name": "Review Dashboard tasks",
    }, headers={"Cache-Control": "public, max-age=300"})


# ───────────────────────────── dynamic client registration ─────────────────────────────

@router.post("/oauth/register")
async def register_client(request: Request, db: Session = Depends(get_db)):
    try:
        body = await request.json()
    except Exception:
        return _oauth_error("invalid_client_metadata", "Body must be JSON")
    uris = body.get("redirect_uris")
    if not isinstance(uris, list) or not uris or len(uris) > 5 or not all(isinstance(u, str) for u in uris):
        return _oauth_error("invalid_redirect_uri", "redirect_uris must be a list of 1-5 URIs")
    for uri in uris:
        if not redirect_uri_allowed(uri):
            return _oauth_error("invalid_redirect_uri", "redirect URI is not allowed for this server")
    name = str(body.get("client_name") or "MCP client").strip()[:100] or "MCP client"
    if db.query(func.count(models.OAuthClient.client_id)).scalar() >= MAX_CLIENTS:
        oldest = db.query(models.OAuthClient).order_by(models.OAuthClient.created_at.asc()).first()
        if oldest:
            db.delete(oldest)
    client_id = "mcp-" + secrets.token_urlsafe(24)
    db.add(models.OAuthClient(client_id=client_id, client_name=name, redirect_uris=json.dumps(uris)))
    db.commit()
    return JSONResponse({
        "client_id": client_id, "client_id_issued_at": int(time.time()), "client_name": name,
        "redirect_uris": uris, "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"], "token_endpoint_auth_method": "none", "scope": SCOPE,
    }, status_code=201, headers={"Cache-Control": "no-store"})


# ───────────────────────────── authorize (dashboard login + consent) ─────────────────────────────

_PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in — Review Dashboard</title><style>
body{{font-family:-apple-system,Segoe UI,Arial,sans-serif;background:#f4f6fb;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}}
.card{{background:#fff;max-width:420px;width:92%;border-radius:18px;box-shadow:0 10px 40px rgba(31,56,100,.15);padding:28px}}
h1{{font-size:20px;margin:0 0 6px;color:#1f3864}}p{{color:#44506f;font-size:14px;line-height:1.5;margin:8px 0}}
.who{{background:#eef2fb;border-radius:10px;padding:10px 12px;font-size:13px;color:#1f3864;margin:12px 0}}
label{{display:block;font-size:12px;font-weight:700;color:#5b6785;margin:12px 0 4px;text-transform:uppercase;letter-spacing:.04em}}
input[type=text],input[type=password]{{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #cfd6e6;border-radius:10px;font-size:15px}}
.row{{display:flex;gap:10px;margin-top:18px}}button{{flex:1;padding:12px;border-radius:10px;border:0;font-size:15px;font-weight:700;cursor:pointer}}
.ok{{background:#3b5bdb;color:#fff}}.no{{background:#eef0f6;color:#44506f}}.err{{color:#c0392b;font-size:13px;font-weight:600;margin-top:10px}}
ul{{color:#44506f;font-size:13px;padding-left:18px;margin:6px 0}}</style></head><body><div class="card">{body}</div></body></html>"""


def _page(body: str, status: int = 200) -> HTMLResponse:
    return HTMLResponse(_PAGE.format(body=body), status_code=status, headers={
        "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"})


def _validate_authorize(params: dict, request: Request, db: Session):
    """Returns (client, error_response, redirectable_error). Errors before the redirect URI is trusted are shown, not redirected."""
    client = db.query(models.OAuthClient).filter(models.OAuthClient.client_id == params.get("client_id", "")).first()
    if not client:
        return None, _page("<h1>Unknown application</h1><p>This sign-in request is not valid. Please start again from Claude.</p>", 400), None
    redirect_uri = params.get("redirect_uri", "")
    if redirect_uri not in json.loads(client.redirect_uris) or not redirect_uri_allowed(redirect_uri):
        return None, _page("<h1>Invalid redirect</h1><p>This sign-in request is not valid.</p>", 400), None
    err = None
    if params.get("response_type") != "code":
        err = ("unsupported_response_type", "Only response_type=code is supported")
    elif params.get("code_challenge_method") != "S256" or not (43 <= len(params.get("code_challenge", "")) <= 128):
        err = ("invalid_request", "PKCE with code_challenge_method=S256 is required")
    elif params.get("resource") and params["resource"].rstrip("/") != resource_url(request):
        err = ("invalid_target", "Unknown resource")
    elif params.get("scope") and set(params["scope"].split()) - {SCOPE}:
        err = ("invalid_scope", f"Only the {SCOPE} scope is available")
    return client, None, err


def _form_fields(params: dict) -> str:
    keys = ("response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "scope", "resource")
    return "".join(f'<input type="hidden" name="{k}" value="{html.escape(params.get(k, ""), quote=True)}">' for k in keys)


def _login_form(client, params: dict, request: Request, error: str = "", username: str = "") -> HTMLResponse:
    host = urlsplit(params["redirect_uri"]).hostname or ""
    body = f"""<h1>Allow access to your tasks?</h1>
<div class="who"><b>{html.escape(client.client_name or 'An application')}</b><br>will be connected via <b>{html.escape(host)}</b></div>
<p>It will be able to:</p><ul><li>read your tasks, comments and assigned officers</li><li>edit task fields, such as deadlines and comments</li></ul>
<p>It cannot delete tasks. Every change is recorded in an audit log and can be undone.</p>
<form method="post" action="/oauth/authorize" autocomplete="on">{_form_fields(params)}
<label for="u">Dashboard username</label><input id="u" type="text" name="username" value="{html.escape(username, quote=True)}" autocomplete="username" required autofocus>
<label for="p">Password</label><input id="p" type="password" name="password" autocomplete="current-password" required>
{f'<div class="err">{html.escape(error)}</div>' if error else ''}
<div class="row"><button class="no" type="submit" name="action" value="deny" formnovalidate>Deny</button><button class="ok" type="submit" name="action" value="approve">Sign in &amp; allow</button></div></form>"""
    return _page(body)


def _user_may_use_tasks(user: models.User) -> bool:
    if user.role == "admin":
        return True
    from routers.auth import parse_module_access
    return "tasks" in (parse_module_access(user.module_access, user.role) or [])


@router.get("/oauth/authorize")
def authorize_page(request: Request, db: Session = Depends(get_db)):
    params = dict(request.query_params)
    client, page, err = _validate_authorize(params, request, db)
    if page:
        return page
    if err:
        return _redirect_with(params["redirect_uri"], {"error": err[0], "error_description": err[1], "state": params.get("state")})
    return _login_form(client, params, request)


@router.post("/oauth/authorize")
async def authorize_submit(request: Request, db: Session = Depends(get_db)):
    form = await request.form()
    params = {k: str(v) for k, v in form.items()}
    client, page, err = _validate_authorize(params, request, db)
    if page:
        return page
    redirect_uri, state = params["redirect_uri"], params.get("state")
    if err:
        return _redirect_with(redirect_uri, {"error": err[0], "error_description": err[1], "state": state})
    if params.get("action") == "deny":
        return _redirect_with(redirect_uri, {"error": "access_denied", "error_description": "The user denied the request", "state": state})

    username, password = params.get("username", "").strip(), params.get("password", "")
    key = _throttle_key(request, username)
    if _locked(key):
        return _login_form(client, params, request, "Too many failed attempts. Try again in 15 minutes.", username)
    user = db.query(models.User).filter(func.lower(models.User.username) == username.lower()).first() if username else None
    if not user or not verify_password(password, user.hashed_password):
        _record_failure(key)
        return _login_form(client, params, request, "Wrong username or password.", username)
    if not _user_may_use_tasks(user):
        return _login_form(client, params, request, "This account does not have access to tasks.", username)

    _FAILS.pop(key, None)
    code = _token()
    db.add(models.OAuthAuthCode(
        code_hash=_hash(code), client_id=client.client_id, username=user.username, redirect_uri=redirect_uri,
        code_challenge=params["code_challenge"], scope=SCOPE, resource=resource_url(request),
        family_id=uuid.uuid4().hex, expires_at=_now() + CODE_TTL))
    db.commit()
    logger.info("OAuth: user %s authorised client %s", user.username, client.client_id)
    return _redirect_with(redirect_uri, {"code": code, "state": state})


# ───────────────────────────── token endpoint ─────────────────────────────

def _revoke_family(db: Session, family_id: str) -> None:
    now = _now()
    db.query(models.OAuthAccessToken).filter(models.OAuthAccessToken.family_id == family_id,
                                             models.OAuthAccessToken.revoked_at.is_(None)).update({"revoked_at": now}, synchronize_session=False)
    db.query(models.OAuthRefreshToken).filter(models.OAuthRefreshToken.family_id == family_id,
                                              models.OAuthRefreshToken.revoked_at.is_(None)).update({"revoked_at": now}, synchronize_session=False)


def _issue_tokens(db: Session, *, family_id: str, client_id: str, username: str, scope: str, resource: Optional[str]) -> dict:
    now = _now()
    access, refresh = _token(), _token()
    db.add(models.OAuthAccessToken(token_hash=_hash(access), family_id=family_id, client_id=client_id, username=username,
                                   scope=scope, resource=resource, expires_at=now + ACCESS_TTL))
    db.add(models.OAuthRefreshToken(token_hash=_hash(refresh), family_id=family_id, client_id=client_id, username=username,
                                    scope=scope, resource=resource, expires_at=now + REFRESH_TTL))
    # opportunistic cleanup of long-expired rows
    cutoff = now - timedelta(days=2)
    db.query(models.OAuthAuthCode).filter(models.OAuthAuthCode.expires_at < cutoff).delete(synchronize_session=False)
    db.query(models.OAuthAccessToken).filter(models.OAuthAccessToken.expires_at < cutoff).delete(synchronize_session=False)
    db.query(models.OAuthRefreshToken).filter(models.OAuthRefreshToken.expires_at < cutoff).delete(synchronize_session=False)
    db.commit()
    return {"access_token": access, "token_type": "Bearer", "expires_in": int(ACCESS_TTL.total_seconds()),
            "refresh_token": refresh, "scope": scope}


@router.post("/oauth/token")
async def token_endpoint(request: Request, db: Session = Depends(get_db)):
    form = await request.form()
    data = {k: str(v) for k, v in form.items()}
    grant = data.get("grant_type")
    client = db.query(models.OAuthClient).filter(models.OAuthClient.client_id == data.get("client_id", "")).first()
    if not client:
        return _oauth_error("invalid_client", "Unknown client", 401)
    now = _now()

    if grant == "authorization_code":
        code = data.get("code", "")
        row = db.query(models.OAuthAuthCode).filter(models.OAuthAuthCode.code_hash == _hash(code)).first() if code else None
        if not row or row.client_id != client.client_id:
            return _oauth_error("invalid_grant", "Invalid authorization code")
        if row.used_at is not None:
            _revoke_family(db, row.family_id)           # replay of a used code: kill everything issued from it
            db.commit()
            return _oauth_error("invalid_grant", "Authorization code already used")
        if _aware(row.expires_at) < now:
            return _oauth_error("invalid_grant", "Authorization code expired")
        if data.get("redirect_uri") != row.redirect_uri:
            return _oauth_error("invalid_grant", "redirect_uri does not match")
        verifier = data.get("code_verifier", "")
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii", "ignore")).digest()).rstrip(b"=").decode()
        if not (43 <= len(verifier) <= 128) or not secrets.compare_digest(challenge, row.code_challenge):
            return _oauth_error("invalid_grant", "PKCE verification failed")
        if data.get("resource") and data["resource"].rstrip("/") != (row.resource or "").rstrip("/"):
            return _oauth_error("invalid_target", "Unknown resource")
        claimed = db.query(models.OAuthAuthCode).filter(models.OAuthAuthCode.code_hash == row.code_hash,
                                                        models.OAuthAuthCode.used_at.is_(None)).update({"used_at": now}, synchronize_session=False)
        if not claimed:
            db.rollback()
            return _oauth_error("invalid_grant", "Authorization code already used")
        out = _issue_tokens(db, family_id=row.family_id, client_id=client.client_id, username=row.username,
                            scope=row.scope, resource=row.resource)
        return JSONResponse(out, headers={"Cache-Control": "no-store", "Pragma": "no-cache"})

    if grant == "refresh_token":
        raw = data.get("refresh_token", "")
        row = db.query(models.OAuthRefreshToken).filter(models.OAuthRefreshToken.token_hash == _hash(raw)).first() if raw else None
        if not row or row.client_id != client.client_id:
            return _oauth_error("invalid_grant", "Invalid refresh token")
        if row.used_at is not None or row.revoked_at is not None:
            _revoke_family(db, row.family_id)           # reuse of a rotated token: assume theft, revoke the chain
            db.commit()
            return _oauth_error("invalid_grant", "Refresh token is no longer valid")
        if _aware(row.expires_at) < now:
            return _oauth_error("invalid_grant", "Refresh token expired")
        user = db.query(models.User).filter(models.User.username == row.username).first()
        if not user or not _user_may_use_tasks(user):
            _revoke_family(db, row.family_id)
            db.commit()
            return _oauth_error("invalid_grant", "The account no longer has access")
        claimed = db.query(models.OAuthRefreshToken).filter(models.OAuthRefreshToken.token_hash == row.token_hash,
                                                            models.OAuthRefreshToken.used_at.is_(None)).update({"used_at": now}, synchronize_session=False)
        if not claimed:
            db.rollback()
            return _oauth_error("invalid_grant", "Refresh token is no longer valid")
        out = _issue_tokens(db, family_id=row.family_id, client_id=client.client_id, username=row.username,
                            scope=row.scope, resource=row.resource)
        return JSONResponse(out, headers={"Cache-Control": "no-store", "Pragma": "no-cache"})

    return _oauth_error("unsupported_grant_type", "Use authorization_code or refresh_token")


@router.post("/oauth/revoke")
async def revoke_endpoint(request: Request, db: Session = Depends(get_db)):
    form = await request.form()
    token = str(form.get("token", ""))
    if token:
        h = _hash(token)
        row = (db.query(models.OAuthAccessToken).filter(models.OAuthAccessToken.token_hash == h).first()
               or db.query(models.OAuthRefreshToken).filter(models.OAuthRefreshToken.token_hash == h).first())
        if row:
            _revoke_family(db, row.family_id)
            db.commit()
    return Response(status_code=200, headers={"Cache-Control": "no-store"})


# ───────────────────────────── used by the MCP endpoint ─────────────────────────────

def verify_access_token(db: Session, token: str, expected_resource: str) -> Optional[dict]:
    """Returns {username, client_id, client_name, scope} for a valid, unexpired, unrevoked token for this resource."""
    if not token:
        return None
    row = db.query(models.OAuthAccessToken).filter(models.OAuthAccessToken.token_hash == _hash(token)).first()
    if not row or row.revoked_at is not None or _aware(row.expires_at) < _now():
        return None
    if SCOPE not in row.scope.split():
        return None
    if row.resource and row.resource.rstrip("/") != expected_resource.rstrip("/"):
        return None
    user = db.query(models.User).filter(models.User.username == row.username).first()
    if not user or not _user_may_use_tasks(user):
        return None
    client = db.query(models.OAuthClient).filter(models.OAuthClient.client_id == row.client_id).first()
    return {"username": row.username, "client_id": row.client_id,
            "client_name": client.client_name if client else None, "scope": row.scope}
