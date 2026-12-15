"""LifeOS API + static PWA host."""
import csv
import html
import io
import json
import os
import re
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from starlette.middleware.sessions import SessionMiddleware

from . import auth, config, db, scripture as bible

STATIC = os.path.join(os.path.dirname(__file__), "..", "static")
VERSION = os.environ.get("LIFEOS_VERSION", "dev")

@asynccontextmanager
async def lifespan(_app):
    db.init()
    auth.validate_config()
    load_plan()  # fail fast on a broken plan file
    yield


app = FastAPI(title="LifeOS", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.middleware("http")
async def require_sign_in(request: Request, call_next):
    request.state.user = await auth.current_user(request)
    if request.state.user is None and not auth.is_public(request.url.path):
        return JSONResponse({"detail": "signed out"}, 401, headers={"Cache-Control": "no-store"})
    return await call_next(request)


# Signed cookie that only carries the in-flight sign-in (state, PKCE verifier, nonce, return path).
app.add_middleware(SessionMiddleware, secret_key=os.environ.get("LIFEOS_SESSION_SECRET") or os.urandom(32).hex(),
                   session_cookie="lifeos_login", max_age=600, same_site="lax",
                   https_only=auth.SECURE)
app.include_router(auth.router)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    resp.headers.setdefault("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex")
    resp.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' data:; style-src 'self'; style-src-attr 'unsafe-inline'; script-src 'self'; "
        "font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; "
        "frame-ancestors 'none'; base-uri 'self'",
    )
    if request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    return resp


@app.api_route("/healthz", methods=["GET", "HEAD"])
def healthz():
    with db.session() as c:
        c.execute("SELECT 1").fetchone()
    return {"ok": True, "version": VERSION}


@app.get("/api/insights")
def insights():
    # Optional, read-only JSON snapshots written by your own sync jobs (format: README, "Insights").
    # No provider credentials in the web app. Missing files simply hide those sections in the UI.
    root = os.environ.get("LIFEOS_INSIGHTS")
    result = {}
    if root:
        for name, fields in (("health", ("activity", "sleep")), ("books", ("books", "synced", "failed"))):
            try:
                with open(os.path.join(root, name + ".json"), encoding="utf-8") as f:
                    data = json.load(f)
            except (OSError, ValueError):
                continue
            if isinstance(data, dict):
                result.update({k: data[k] for k in fields if k in data})
    return result


class Op(BaseModel):
    habit_id: str = Field(max_length=64)
    day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    state: Literal["yes", "no", "skip"]
    value: float | None = Field(default=None, ge=0, le=500)
    updated_at: int = Field(gt=0)


class SetIn(BaseModel):
    w: float | None = Field(default=None, ge=0, le=2000)
    r: int | None = Field(default=None, ge=0, le=1000)
    done: bool = False


class TargetIn(BaseModel):
    sets: int | None = Field(default=None, ge=0, le=30)
    reps: str | None = Field(default=None, max_length=16)
    load: str | None = Field(default=None, max_length=24)


class ExerciseIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    target: TargetIn | None = None
    hint: dict | None = None
    sets: list[SetIn] = Field(default_factory=list, max_length=30)


class WorkoutIn(BaseModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{6,64}$")
    day: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    template: str | None = Field(default=None, max_length=8)
    name: str = Field(default="", max_length=80)
    exercises: list[ExerciseIn] = Field(default_factory=list, max_length=30)
    started_at: int | None = Field(default=None, ge=0)
    finished_at: int | None = Field(default=None, ge=0)
    note: str = Field(default="", max_length=2000)
    # "import" marks history brought in by a script; "opengym" is an older importer's value, still accepted.
    source: Literal["lifeos", "import", "opengym"] = "lifeos"
    deleted: bool = False
    updated_at: int = Field(gt=0)


class SyncIn(BaseModel):
    scripture: list[bible.Reading] = Field(default_factory=list, max_length=5000)
    ops: list[Op] = Field(default_factory=list, max_length=5000)
    workouts: list[WorkoutIn] = Field(default_factory=list, max_length=500)


def load_plan():
    # config/plan.json if present, else the sample config/plan.example.json.
    return config.load("plan")


def _state(c):
    return {"habits": db.habits(c), **bible.project(c, db.entries(c)), "workouts": db.workouts(c), "plan": load_plan(),
            "server_time": db.now_ms(), "version": VERSION}


@app.get("/api/state")
def get_state():
    with db.session() as c:
        return _state(c)


@app.post("/api/sync")
def sync(body: SyncIn):
    with db.session() as c:
        known = {h["id"]: h for h in db.habits(c)}
        applied = 0
        for op in body.ops:
            h = known.get(op.habit_id)
            if h is None:
                raise HTTPException(422, f"unknown habit {op.habit_id}")
            if op.state == "skip" and not h["allow_skip"]:
                raise HTTPException(422, f"{op.habit_id} does not allow skip")
            d = op.model_dump()
            if h["kind"] == "bool":
                d["value"] = None
            applied += db.apply_op(c, d)
        for event in body.scripture:
            applied += bible.apply(c, event)
        for w in body.workouts:
            if any(e.hint is not None and len(json.dumps(e.hint)) > 2000 for e in w.exercises):
                raise HTTPException(422, "hint too large")
            applied += db.apply_workout(c, w.model_dump())
        return {"applied": applied} | _state(c)


@app.get("/api/export.json")
def export_json():
    with db.session() as c:
        data = _state(c)
    return JSONResponse(data, headers={"Content-Disposition": 'attachment; filename="lifeos-export.json"'})


@app.get("/api/export.csv")
def export_csv():
    with db.session() as c:
        names = {h["id"]: f'{h["name"]} {h["time_label"]}'.strip() for h in db.habits(c)}
        rows = bible.project(c, db.entries(c))["entries"]
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["day", "habit_id", "habit", "state", "value"])
    for r in rows:
        w.writerow([r["day"], r["habit_id"], names.get(r["habit_id"], ""), r["state"], r["value"] if r["value"] is not None else ""])
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="lifeos-export.csv"'})


@app.get("/api/export-scripture.csv")
def export_scripture():
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["book", "chapter", "local_time", "run"])
    with db.session() as c:
        for e in c.execute("SELECT * FROM scripture WHERE chapter>0 AND NOT deleted ORDER BY updated_at"):
            stamp = e["imported_day"] or ""
            if e["updated_at"] >= 1000000000000:
                stamp = bible.datetime.fromtimestamp(e["updated_at"]/1000, bible.LOCAL_TZ).isoformat()
            writer.writerow([e["book"], e["chapter"], stamp, "run:" + e["run"]])
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="lifeos-scripture.csv"'})


@app.get("/api/export-lifts.csv")
def export_lifts_csv():
    with db.session() as c:
        rows = [w for w in db.workouts(c) if not w.get("deleted")]
    buf = io.StringIO()
    wr = csv.writer(buf)
    wr.writerow(["day", "workout", "exercise", "set", "weight_lb", "reps", "done", "source"])
    for w in rows:
        for ex in w.get("exercises", []):
            for i, s in enumerate(ex.get("sets", []), 1):
                wr.writerow([w["day"], w.get("name", ""), ex["name"], i, "" if s.get("w") is None else s["w"],
                             "" if s.get("r") is None else s["r"], int(bool(s.get("done"))), w.get("source", "")])
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="lifeos-lifts.csv"'})


# --- static PWA ---------------------------------------------------------------

@app.api_route("/", methods=["GET", "HEAD"])
def index():
    # The client computes "today" and streaks in the same zone as the server (LIFEOS_TZ).
    with open(os.path.join(STATIC, "index.html"), encoding="utf-8") as f:
        body = f.read().replace('<html lang="en">', f'<html lang="en" data-tz="{html.escape(bible.TZ_NAME)}">', 1)
    return HTMLResponse(body, headers={"Cache-Control": "no-cache"})


@app.get("/sw.js")
def service_worker():
    # Cache name carries the release version so every deploy refreshes the offline shell.
    with open(os.path.join(STATIC, "sw.js"), encoding="utf-8") as f:
        body = f.read().replace("__VERSION__", VERSION)
    return Response(body, media_type="text/javascript",
                    headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})


@app.get("/manifest.webmanifest")
def manifest():
    return FileResponse(os.path.join(STATIC, "manifest.webmanifest"), media_type="application/manifest+json")


# --- Android app ----------------------------------------------------------------
# Only /.well-known/assetlinks.json is public: Android checks the app's signing certificate against it.
# The update feed and APKs need a signed-in session like the API; the web app fetches them with it.
# android/release.sh fills the dir.

APK_RE = re.compile(r"lifeos-([1-9]\d{0,8})\.apk")
PRIVATE = {"Cache-Control": "private, no-store"}


def _android_dir():
    return os.environ.get("LIFEOS_ANDROID", "/android")


def _apks():
    try:
        names = os.listdir(_android_dir())
    except FileNotFoundError:
        return []
    return [n for n in names if APK_RE.fullmatch(n)]


@app.get("/.well-known/assetlinks.json")
def assetlinks():
    path = os.path.join(_android_dir(), "assetlinks.json")
    if not os.path.isfile(path):
        raise HTTPException(404)
    return FileResponse(path, media_type="application/json", headers={"Cache-Control": "no-cache"})


@app.get("/android/latest.json")
def android_latest():
    # {code, notes, sha256} of the newest published build; written last by release.sh.
    path = os.path.join(_android_dir(), "latest.json")
    if not os.path.isfile(path):
        raise HTTPException(404)
    return FileResponse(path, media_type="application/json", headers=PRIVATE)


@app.get("/android/{name}")
def android_apk(name: str):
    if name not in _apks():  # whitelist: only well-formed APK names that exist; no path tricks
        raise HTTPException(404)
    return FileResponse(os.path.join(_android_dir(), name), media_type="application/vnd.android.package-archive",
                        filename=name, headers=PRIVATE)


app.mount("/static", StaticFiles(directory=STATIC), name="static")
