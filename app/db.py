"""SQLite storage for LifeOS. Single file, WAL mode, stdlib only."""
import json
import os
import sqlite3
import time

from . import config, scripture
from contextlib import contextmanager

DB_PATH = os.environ.get("LIFEOS_DB", os.path.join(os.path.dirname(__file__), "..", "data", "lifeos.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS habits (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    time_label    TEXT NOT NULL DEFAULT '',
    description   TEXT NOT NULL DEFAULT '',
    kind          TEXT NOT NULL CHECK (kind IN ('bool', 'number')),
    target        REAL,             -- number habits: daily target (e.g. 2 mi)
    weekly_target REAL,             -- number habits: weekly target (e.g. 16 mi)
    unit          TEXT NOT NULL DEFAULT '',
    allow_skip    INTEGER NOT NULL DEFAULT 0,
    color         TEXT NOT NULL,
    position      INTEGER NOT NULL,
    archived      INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS entries (
    habit_id   TEXT NOT NULL REFERENCES habits(id),
    day        TEXT NOT NULL,       -- YYYY-MM-DD in LIFEOS_TZ
    state      TEXT NOT NULL CHECK (state IN ('yes', 'no', 'skip')),
    value      REAL,                -- number habits only
    updated_at INTEGER NOT NULL,    -- client epoch ms, last write wins
    PRIMARY KEY (habit_id, day)
);
CREATE TABLE IF NOT EXISTS workouts (
    id         TEXT PRIMARY KEY,
    day        TEXT NOT NULL,
    data       TEXT NOT NULL,       -- full session JSON (exercises, sets, note)
    updated_at INTEGER NOT NULL,    -- last write wins, same as entries
    deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS workouts_day ON workouts(day);
-- Sign-in sessions (LIFEOS_AUTH=oidc). id = sha256 of the browser cookie, so a leaked DB can't be replayed
-- as a cookie. refresh_token renews the session while it is in use.
CREATE TABLE IF NOT EXISTS auth_sessions (
    id             TEXT PRIMARY KEY,
    sub            TEXT NOT NULL,
    username       TEXT NOT NULL,
    refresh_token  TEXT NOT NULL DEFAULT '',
    id_token       TEXT NOT NULL DEFAULT '',
    access_expires INTEGER NOT NULL,
    created        INTEGER NOT NULL,
    last_refresh   INTEGER NOT NULL
);
"""

HABIT_FIELDS = ("id", "name", "time_label", "description", "kind", "target", "weekly_target", "unit", "allow_skip",
                "color")


def seed_habits():
    """Starting habit set for an empty database: config/habits.json, else config/habits.example.json."""
    rows = []
    for h in config.load("habits"):
        h = {"time_label": "", "description": "", "target": None, "weekly_target": None, "unit": "",
             "allow_skip": False} | h
        if h["kind"] not in ("bool", "number"):
            raise ValueError(f"habit {h['id']}: kind must be bool or number")
        rows.append(tuple(h[k] for k in HABIT_FIELDS[:-2]) + (int(bool(h["allow_skip"])), h["color"]))
    return rows


def connect():
    os.makedirs(os.path.dirname(os.path.abspath(DB_PATH)), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


@contextmanager
def session():
    conn = connect()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init():
    with session() as c:
        c.executescript(SCHEMA + scripture.SCHEMA)
        if c.execute("SELECT COUNT(*) FROM habits").fetchone()[0] == 0:
            c.executemany(
                "INSERT INTO habits (id,name,time_label,description,kind,target,weekly_target,unit,allow_skip,color,position)"
                " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
                [row + (i,) for i, row in enumerate(seed_habits())],
            )


def habits(c):
    rows = c.execute("SELECT * FROM habits WHERE archived = 0 ORDER BY position").fetchall()
    return [dict(r) | {"allow_skip": bool(r["allow_skip"])} for r in rows]


def entries(c):
    return [dict(r) for r in c.execute("SELECT habit_id, day, state, value, updated_at FROM entries ORDER BY day")]


def apply_op(c, op):
    """Upsert one entry; the newer updated_at wins. Returns True if applied."""
    cur = c.execute(
        "INSERT INTO entries (habit_id, day, state, value, updated_at) VALUES (?,?,?,?,?)"
        " ON CONFLICT(habit_id, day) DO UPDATE SET state=excluded.state, value=excluded.value,"
        " updated_at=excluded.updated_at WHERE excluded.updated_at > entries.updated_at",
        (op["habit_id"], op["day"], op["state"], op.get("value"), op["updated_at"]),
    )
    return cur.rowcount > 0


def workouts(c):
    out = []
    for r in c.execute("SELECT data, deleted, updated_at FROM workouts ORDER BY day, updated_at"):
        d = json.loads(r["data"])
        d["deleted"], d["updated_at"] = bool(r["deleted"]), r["updated_at"]
        out.append(d)
    return out


def apply_workout(c, doc):
    """Upsert a whole session; the newer updated_at wins. Returns True if applied."""
    cur = c.execute(
        "INSERT INTO workouts (id, day, data, updated_at, deleted) VALUES (?,?,?,?,?)"
        " ON CONFLICT(id) DO UPDATE SET day=excluded.day, data=excluded.data, updated_at=excluded.updated_at,"
        " deleted=excluded.deleted WHERE excluded.updated_at > workouts.updated_at",
        (doc["id"], doc["day"], json.dumps(doc, ensure_ascii=False, separators=(",", ":")), doc["updated_at"],
         int(bool(doc.get("deleted")))),
    )
    return cur.rowcount > 0


def auth_get(c, sid):
    return c.execute("SELECT * FROM auth_sessions WHERE id = ?", (sid,)).fetchone()


def auth_create(c, sid, sub, username, refresh_token, access_expires, id_token, max_age=31 * 86400):
    now = int(time.time())
    # Housekeeping: drop sessions past the hard cap (LIFEOS_SESSION_MAX_DAYS).
    c.execute("DELETE FROM auth_sessions WHERE created < ?", (now - max_age,))
    c.execute("INSERT INTO auth_sessions (id, sub, username, refresh_token, id_token, access_expires, created, last_refresh)"
              " VALUES (?,?,?,?,?,?,?,?)", (sid, sub, username, refresh_token, id_token, access_expires, now, now))


def auth_refresh(c, sid, refresh_token, access_expires, id_token):
    c.execute("UPDATE auth_sessions SET refresh_token = ?, access_expires = ?, id_token = ?, last_refresh = ? WHERE id = ?",
              (refresh_token, access_expires, id_token, int(time.time()), sid))


def auth_delete(c, sid):
    c.execute("DELETE FROM auth_sessions WHERE id = ?", (sid,))


def now_ms():
    return int(time.time() * 1000)
