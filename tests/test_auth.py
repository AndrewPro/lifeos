"""Sign-in gate: public vs protected paths, proxy mode, OIDC sessions, refresh and sign-out.

The identity provider is faked: these tests cover LifeOS's side (cookie -> server session -> refresh),
not the provider. A real-provider check is in the README's deploy steps."""
import importlib
import time

import pytest
from authlib.integrations.base_client import OAuthError
from fastapi.testclient import TestClient


def make_client(tmp_path, monkeypatch, mode, client=("testclient", 50000), **env):
    monkeypatch.setenv("LIFEOS_DB", str(tmp_path / "t.db"))
    monkeypatch.setenv("LIFEOS_AUTH", mode)
    for k, v in env.items():
        monkeypatch.setenv(k, v)
    from app import auth, db, main
    importlib.reload(db)
    importlib.reload(auth)
    importlib.reload(main)
    return TestClient(main.app, base_url="https://lifeos.example.com", client=client), auth, db


OIDC = dict(LIFEOS_PUBLIC_URL="https://lifeos.example.com", OIDC_ISSUER="https://idp.example.com/app",
            OIDC_CLIENT_ID="lifeos", OIDC_CLIENT_SECRET="test-only", LIFEOS_SESSION_SECRET="test-only-secret",
            LIFEOS_ALLOWED_USERS="alice")


def test_none_mode_is_open(tmp_path, monkeypatch):
    c, *_ = make_client(tmp_path, monkeypatch, "none")
    with c:
        assert c.get("/api/state").status_code == 200
        assert c.get("/api/me").json() == {"user": "local", "auth": "none", "can_logout": False}
        assert c.get("/auth/login?next=/%23/plan", follow_redirects=False).headers["location"] == "/#/plan"


def test_bad_mode_fails_at_startup(tmp_path, monkeypatch):
    c, *_ = make_client(tmp_path, monkeypatch, "open-sesame")
    with pytest.raises(RuntimeError):
        with c:
            pass


def test_oidc_needs_config(tmp_path, monkeypatch):
    for k in OIDC:
        monkeypatch.delenv(k, raising=False)
    c, *_ = make_client(tmp_path, monkeypatch, "oidc")
    with pytest.raises(RuntimeError, match="OIDC_ISSUER"):
        with c:
            pass


def test_proxy_mode(tmp_path, monkeypatch):
    c, *_ = make_client(tmp_path, monkeypatch, "proxy", client=("172.18.0.2", 40000),
                        LIFEOS_PROXY_USER_HEADER="X-Test-User", LIFEOS_ALLOWED_USERS="alice",
                        LIFEOS_TRUSTED_PROXIES="172.18.0.0/24")
    with c:
        assert c.get("/api/state").status_code == 401
        assert c.get("/api/state", headers={"X-Test-User": "mallory"}).status_code == 401
        assert c.get("/api/state", headers={"X-Test-User": "Alice"}).status_code == 200


def test_proxy_header_ignored_from_untrusted_peer(tmp_path, monkeypatch):
    # Another container on the same network talking to LifeOS directly can't fake a user.
    c, *_ = make_client(tmp_path, monkeypatch, "proxy", client=("172.18.5.9", 40000),
                        LIFEOS_PROXY_USER_HEADER="X-Test-User", LIFEOS_ALLOWED_USERS="alice",
                        LIFEOS_TRUSTED_PROXIES="172.18.0.2")
    with c:
        assert c.get("/api/state", headers={"X-Test-User": "alice", "X-Forwarded-For": "172.18.0.2"}).status_code == 401


def test_proxy_needs_trusted_proxies(tmp_path, monkeypatch):
    monkeypatch.delenv("LIFEOS_TRUSTED_PROXIES", raising=False)
    c, *_ = make_client(tmp_path, monkeypatch, "proxy", LIFEOS_ALLOWED_USERS="alice")
    with pytest.raises(RuntimeError, match="LIFEOS_TRUSTED_PROXIES"):
        with c:
            pass


def test_empty_allow_list_needs_explicit_opt_in(tmp_path, monkeypatch):
    env = {**OIDC, "LIFEOS_ALLOWED_USERS": ""}
    c, *_ = make_client(tmp_path, monkeypatch, "oidc", **env)
    with pytest.raises(RuntimeError, match="LIFEOS_ALLOWED_USERS"):
        with c:
            pass
    c, *_ = make_client(tmp_path, monkeypatch, "oidc", LIFEOS_ALLOW_ANY_USER="1", **env)
    with c:
        assert c.get("/healthz").status_code == 200


def test_email_counts_only_when_verified(monkeypatch):
    monkeypatch.setenv("LIFEOS_ALLOWED_USERS", "alice@example.com")
    from app import auth
    importlib.reload(auth)
    claims = {"sub": "x1", "preferred_username": "mallory", "email": "alice@example.com"}
    assert not auth._allowed(claims)
    assert not auth._allowed(claims | {"email_verified": False})
    assert auth._allowed(claims | {"email_verified": True})


def test_oidc_gate_public_and_protected(tmp_path, monkeypatch):
    c, *_ = make_client(tmp_path, monkeypatch, "oidc", **OIDC)
    with c:
        for path in ("/", "/healthz", "/sw.js", "/manifest.webmanifest", "/static/js/app.js"):
            assert c.get(path).status_code == 200, path
        for path in ("/api/state", "/api/me", "/api/export.json", "/android/latest.json", "/android/lifeos-3.apk"):
            r = c.get(path)
            assert r.status_code == 401, path
            assert r.json() == {"detail": "signed out"}
        assert c.post("/api/sync", json={}).status_code == 401
        # A forged cookie is just "signed out".
        c.cookies.set("__Host-lifeos_session", "forged")
        assert c.get("/api/state").status_code == 401


def seed_session(auth, db, raw="cookie-value", access_in=600, refresh="rt-1"):
    with db.session() as conn:
        db.auth_create(conn, auth._hash(raw), "sub-1", "alice", refresh, int(time.time()) + access_in, "idt")
    return raw


def test_oidc_session_and_refresh(tmp_path, monkeypatch):
    c, auth, db = make_client(tmp_path, monkeypatch, "oidc", **OIDC)
    calls = []

    async def fake_refresh(**kw):
        calls.append(kw["refresh_token"])
        return {"access_token": "at-2", "refresh_token": "rt-2", "expires_in": 3600, "id_token": "idt-2"}

    with c:
        monkeypatch.setattr(auth.oauth.idp, "fetch_access_token", fake_refresh)
        c.cookies.set(auth.COOKIE, seed_session(auth, db, access_in=600))
        assert c.get("/api/me").json()["user"] == "alice"
        assert calls == []  # access token still valid: no refresh
        with db.session() as conn:
            conn.execute("UPDATE auth_sessions SET access_expires = 0")
        assert c.get("/api/state").status_code == 200
        assert calls == ["rt-1"]
        with db.session() as conn:
            row = conn.execute("SELECT refresh_token, id_token, access_expires FROM auth_sessions").fetchone()
        assert row["refresh_token"] == "rt-2" and row["id_token"] == "idt-2" and row["access_expires"] > time.time()


def test_oidc_rejected_refresh_signs_out(tmp_path, monkeypatch):
    c, auth, db = make_client(tmp_path, monkeypatch, "oidc", **OIDC)

    async def rejected(**kw):
        raise OAuthError(error="invalid_grant")

    with c:
        monkeypatch.setattr(auth.oauth.idp, "fetch_access_token", rejected)
        c.cookies.set(auth.COOKIE, seed_session(auth, db, access_in=-1))
        assert c.get("/api/state").status_code == 401
        with db.session() as conn:
            assert conn.execute("SELECT COUNT(*) FROM auth_sessions").fetchone()[0] == 0


def test_oidc_provider_outage_keeps_session(tmp_path, monkeypatch):
    c, auth, db = make_client(tmp_path, monkeypatch, "oidc", **OIDC)

    async def down(**kw):
        raise ConnectionError("idp down")

    with c:
        monkeypatch.setattr(auth.oauth.idp, "fetch_access_token", down)
        c.cookies.set(auth.COOKIE, seed_session(auth, db, access_in=-1))
        assert c.get("/api/state").status_code == 200


def test_oidc_session_hard_cap(tmp_path, monkeypatch):
    c, auth, db = make_client(tmp_path, monkeypatch, "oidc", **OIDC)
    with c:
        c.cookies.set(auth.COOKIE, seed_session(auth, db))
        with db.session() as conn:
            conn.execute("UPDATE auth_sessions SET created = ?", (int(time.time()) - 31 * 86400,))
        assert c.get("/api/state").status_code == 401


def test_logout_ends_both_sessions(tmp_path, monkeypatch):
    c, auth, db = make_client(tmp_path, monkeypatch, "oidc", **OIDC)

    async def meta():
        return {"end_session_endpoint": "https://idp.example.com/end-session/"}

    with c:
        monkeypatch.setattr(auth.oauth.idp, "load_server_metadata", meta)
        c.cookies.set(auth.COOKIE, seed_session(auth, db))
        r = c.post("/auth/logout", follow_redirects=False)
        assert r.status_code == 303
        loc = r.headers["location"]
        assert loc.startswith("https://idp.example.com/end-session/?")
        assert "id_token_hint=idt" in loc and "post_logout_redirect_uri=https%3A%2F%2Flifeos.example.com%2F" in loc
        with db.session() as conn:
            assert conn.execute("SELECT COUNT(*) FROM auth_sessions").fetchone()[0] == 0
        assert c.get("/api/state").status_code == 401


@pytest.mark.parametrize("raw,expected", [
    ("/#/plan", "/#/plan"), ("//evil.example", "/"), ("https://evil.example", "/"), ("/\\evil", "/"), ("", "/"),
])
def test_next_is_never_an_open_redirect(raw, expected):
    from app import auth
    assert auth._safe_next(raw) == expected
