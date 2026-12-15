"""Sign-in for LifeOS.

Three modes, picked with LIFEOS_AUTH:

- ``oidc`` (default): OpenID Connect authorization-code flow with PKCE against any standards-compliant
  identity provider (Authentik, Keycloak, Authelia, Google, ...). LifeOS keeps a server-side session in
  SQLite and only hands the browser an opaque random cookie. While the session is in use it is renewed
  with the provider's refresh token, so how long you stay signed in is decided by the provider
  (refresh-token lifetime, the provider's own session length, "remember me").
- ``proxy``: trust a username header set by an authenticating reverse proxy (e.g. Authentik/Authelia
  forward-auth). Only safe when the proxy strips that header from client requests.
- ``none``: no sign-in. For local development or a private LAN only.
"""
import asyncio
import hashlib
import ipaddress
import logging
import os
import secrets
import time

import httpx
from urllib.parse import urlencode

from authlib.integrations.base_client import OAuthError
from authlib.integrations.starlette_client import OAuth
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse

from . import db

log = logging.getLogger("lifeos.auth")

MODE = os.environ.get("LIFEOS_AUTH", "oidc").strip().lower()
PUBLIC_URL = os.environ.get("LIFEOS_PUBLIC_URL", "").rstrip("/")
ISSUER = os.environ.get("OIDC_ISSUER", "").rstrip("/")
CLIENT_ID = os.environ.get("OIDC_CLIENT_ID", "")
CLIENT_SECRET = os.environ.get("OIDC_CLIENT_SECRET", "")
SCOPES = os.environ.get("OIDC_SCOPES", "openid profile email offline_access")
ALLOWED = {u.strip().lower() for u in os.environ.get("LIFEOS_ALLOWED_USERS", "").split(",") if u.strip()}
# An empty allow-list means "anyone the provider (or proxy) signs in". That's only safe with a private
# provider, so it has to be switched on explicitly.
ALLOW_ANY = os.environ.get("LIFEOS_ALLOW_ANY_USER", "").strip().lower() in ("1", "true", "yes")
# Proxy mode: only these peers may set the user header (IPs or CIDRs, e.g. your reverse proxy).
TRUSTED_PROXIES = [ipaddress.ip_network(n.strip(), strict=False)
                   for n in os.environ.get("LIFEOS_TRUSTED_PROXIES", "").split(",") if n.strip()]
PROXY_HEADER = os.environ.get("LIFEOS_PROXY_USER_HEADER", "X-Forwarded-User")
# Hard cap on a session even if the provider keeps refreshing it.
MAX_AGE = int(os.environ.get("LIFEOS_SESSION_MAX_DAYS", "30")) * 86400
SECURE = PUBLIC_URL.startswith("https://")
COOKIE = "__Host-lifeos_session" if SECURE else "lifeos_session"

# Paths anyone may load: the offline app shell holds no data, health checks, Android asset links,
# and the sign-in routes themselves. Everything else (/api/*, /android/*) needs a session.
PUBLIC_EXACT = {"/", "/healthz", "/sw.js", "/manifest.webmanifest", "/.well-known/assetlinks.json"}
PUBLIC_PREFIX = ("/static/", "/auth/")

router = APIRouter()
oauth = OAuth()
_locks: dict[str, asyncio.Lock] = {}


def validate_config():
    """Fail fast at startup instead of on the first sign-in."""
    if MODE not in ("oidc", "proxy", "none"):
        raise RuntimeError(f"LIFEOS_AUTH must be oidc, proxy or none (got {MODE!r})")
    if MODE == "oidc":
        missing = [n for n, v in (("LIFEOS_PUBLIC_URL", PUBLIC_URL), ("OIDC_ISSUER", ISSUER),
                                  ("OIDC_CLIENT_ID", CLIENT_ID), ("OIDC_CLIENT_SECRET", CLIENT_SECRET)) if not v]
        if missing:
            raise RuntimeError("LIFEOS_AUTH=oidc needs " + ", ".join(missing) + " (see .env.example)")
        if not os.environ.get("LIFEOS_SESSION_SECRET"):
            raise RuntimeError("LIFEOS_AUTH=oidc needs LIFEOS_SESSION_SECRET (any long random string)")
        oauth.register(
            "idp",
            client_id=CLIENT_ID,
            client_secret=CLIENT_SECRET,
            server_metadata_url=ISSUER + "/.well-known/openid-configuration",
            client_kwargs={"scope": SCOPES, "code_challenge_method": "S256"},
        )
    if MODE in ("oidc", "proxy") and not ALLOWED and not ALLOW_ANY:
        raise RuntimeError("Set LIFEOS_ALLOWED_USERS (who may sign in), or LIFEOS_ALLOW_ANY_USER=1 if every "
                           "account your provider can sign in should get full access")
    if MODE == "proxy" and not TRUSTED_PROXIES:
        raise RuntimeError("LIFEOS_AUTH=proxy needs LIFEOS_TRUSTED_PROXIES (your reverse proxy's IP or subnet)")
    if MODE == "none":
        log.warning("LIFEOS_AUTH=none: anyone who can reach this server can read and change your data")


def is_public(path: str) -> bool:
    return path in PUBLIC_EXACT or path.startswith(PUBLIC_PREFIX)


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _now() -> int:
    return int(time.time())


def _allowed(claims: dict) -> bool:
    if not ALLOWED:
        return True
    names = {str(claims.get(k, "")).lower() for k in ("preferred_username", "sub")}
    if claims.get("email_verified") is True:  # an unverified email could be anyone's
        names.add(str(claims.get("email", "")).lower())
    names.discard("")
    return bool(names & ALLOWED)


def _safe_next(raw: str | None) -> str:
    # Only same-site relative paths: never an open redirect.
    if not raw or not raw.startswith("/") or raw.startswith("//") or "\\" in raw:
        return "/"
    return raw


# --- request gate ----------------------------------------------------------------------------------------

async def current_user(request: Request) -> str | None:
    """The signed-in username, refreshing the provider token when it has expired. None = signed out."""
    if MODE == "none":
        return "local"
    if MODE == "proxy":
        # The direct TCP peer. Uvicorn only rewrites it from X-Forwarded-For for FORWARDED_ALLOW_IPS
        # (default 127.0.0.1), so another container can't spoof it with a header.
        peer = request.client.host if request.client else ""
        try:
            trusted = any(ipaddress.ip_address(peer) in net for net in TRUSTED_PROXIES)
        except ValueError:
            trusted = False
        if not trusted:
            return None
        user = request.headers.get(PROXY_HEADER, "").strip()
        return user if user and (not ALLOWED or user.lower() in ALLOWED) else None
    raw = request.cookies.get(COOKIE)
    if not raw:
        return None
    sid = _hash(raw)
    with db.session() as c:
        row = db.auth_get(c, sid)
    if row is None or row["created"] + MAX_AGE < _now():
        return None
    if row["access_expires"] > _now():
        return row["username"]
    # Expired access token: renew with the refresh token. One refresh at a time per session, because
    # providers that rotate refresh tokens reject the old one, and a parallel request would sign you out.
    lock = _locks.setdefault(sid, asyncio.Lock())
    async with lock:
        with db.session() as c:
            row = db.auth_get(c, sid)
        if row is None:
            return None
        if row["access_expires"] > _now():
            return row["username"]
        if not row["refresh_token"]:
            with db.session() as c:
                db.auth_delete(c, sid)
            return None
        try:
            token = await oauth.idp.fetch_access_token(grant_type="refresh_token", refresh_token=row["refresh_token"])
        except OAuthError as e:  # refresh token expired/revoked, or the provider session ended
            log.info("refresh rejected (%s); signing out", e.error)
            with db.session() as c:
                db.auth_delete(c, sid)
            _locks.pop(sid, None)
            return None
        except Exception as e:  # provider unreachable: don't throw away a good session over a blip
            log.warning("refresh failed (%s); retrying on the next request", type(e).__name__)
            return row["username"]
        with db.session() as c:
            db.auth_refresh(c, sid, token.get("refresh_token") or row["refresh_token"],
                            _now() + int(token.get("expires_in", 300)), token.get("id_token") or row["id_token"])
        return row["username"]


# --- routes ----------------------------------------------------------------------------------------------

def _page(title: str, body: str, status: int = 200) -> HTMLResponse:
    html = (f'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
            f'<title>{title}</title><body style="font:16px system-ui;background:#0d0f14;color:#e6e8ef;'
            f'padding:32px;max-width:520px;margin:auto"><h1 style="font-size:20px">{title}</h1>{body}</body>')
    return HTMLResponse(html, status, headers={"Cache-Control": "no-store"})


@router.get("/auth/login")
async def login(request: Request, next: str = "/"):
    if MODE != "oidc":
        return RedirectResponse(_safe_next(next), 303)
    request.session["next"] = _safe_next(next)
    return await oauth.idp.authorize_redirect(request, PUBLIC_URL + "/auth/callback")


@router.get("/auth/callback")
async def callback(request: Request):
    if MODE != "oidc":
        return RedirectResponse("/", 303)
    try:
        token = await oauth.idp.authorize_access_token(request)  # checks state, PKCE, ID-token signature + nonce
    except OAuthError as e:
        log.info("sign-in failed: %s", e.error)
        return _page("Sign-in didn't finish", '<p>Please <a style="color:#bd93f9" href="/auth/login">try again</a>.</p>', 400)
    claims = token.get("userinfo") or {}
    if not claims.get("sub"):
        return _page("Sign-in didn't finish", "<p>The provider returned no user.</p>", 400)
    if not _allowed(claims):
        log.warning("sign-in refused for %r (not in LIFEOS_ALLOWED_USERS)", claims.get("preferred_username"))
        return _page("Not allowed", "<p>This account can't use this LifeOS.</p>", 403)
    raw = secrets.token_urlsafe(32)
    username = claims.get("preferred_username") or claims.get("email") or claims["sub"]
    with db.session() as c:
        db.auth_create(c, _hash(raw), claims["sub"], username, token.get("refresh_token") or "",
                       _now() + int(token.get("expires_in", 300)), token.get("id_token") or "", MAX_AGE)
    resp = RedirectResponse(request.session.pop("next", "/"), 303)
    resp.set_cookie(COOKIE, raw, max_age=MAX_AGE, httponly=True, secure=SECURE, samesite="lax", path="/")
    return resp


@router.post("/auth/logout")
async def logout(request: Request):
    """Ends the LifeOS session, then the provider session too (RP-initiated logout), so signing out
    really signs you out instead of bouncing straight back in."""
    target = "/"
    raw = request.cookies.get(COOKIE)
    if MODE == "oidc" and raw:
        sid = _hash(raw)
        with db.session() as c:
            row = db.auth_get(c, sid)
            db.auth_delete(c, sid)
        try:
            meta = await oauth.idp.load_server_metadata()
            if row and row["refresh_token"] and meta.get("revocation_endpoint"):
                async with httpx.AsyncClient(timeout=5) as client:
                    await client.post(meta["revocation_endpoint"], auth=(CLIENT_ID, CLIENT_SECRET),
                                      data={"token": row["refresh_token"], "token_type_hint": "refresh_token"})
            if meta.get("end_session_endpoint"):
                q = {"post_logout_redirect_uri": PUBLIC_URL + "/", "client_id": CLIENT_ID}
                if row and row["id_token"]:
                    q["id_token_hint"] = row["id_token"]
                target = meta["end_session_endpoint"] + "?" + urlencode(q)
        except Exception as e:
            log.warning("provider logout skipped (%s)", type(e).__name__)
    resp = RedirectResponse(target, 303)
    resp.delete_cookie(COOKIE, path="/", secure=SECURE, httponly=True, samesite="lax")
    return resp


@router.get("/api/me")
async def me(request: Request):
    return JSONResponse({"user": request.state.user, "auth": MODE, "can_logout": MODE == "oidc"},
                        headers={"Cache-Control": "no-store"})
