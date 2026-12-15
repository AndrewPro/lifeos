import importlib
import json
import os

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIFEOS_DB", str(tmp_path / "t.db"))
    from app import db, main
    importlib.reload(db)
    importlib.reload(main)
    with TestClient(main.app) as c:
        yield c


def op(habit, day, state, ts, value=None):
    return {"habit_id": habit, "day": day, "state": state, "value": value, "updated_at": ts}


def test_insights(client, tmp_path, monkeypatch):
    monkeypatch.setenv("LIFEOS_INSIGHTS", str(tmp_path))
    assert client.get("/api/insights").json() == {}
    (tmp_path / "health.json").write_text('{"activity":{"days":[]},"extra":123}')
    (tmp_path / "books.json").write_text('{"books":[],"extra":123}')
    assert client.get("/api/insights").json() == {"activity":{"days":[]}, "books":[]}
    (tmp_path / "books.json").write_text('{"books":[],"failed":true}')
    assert client.get("/api/insights").json()["failed"] is True


def test_scripture(client):
    from datetime import datetime
    def read(chapter, iso):
        at = int(datetime.fromisoformat(iso).timestamp()*1000)
        return dict(run="matthew", book="Matthew", chapter=chapter, updated_at=at)
    am = read(3, "2026-12-14T11:59:59-08:00")
    pm = read(4, "2026-12-14T12:00:00-08:00")
    def send(*events):
        return client.post('/api/sync', json={'scripture': events})
    assert len(send().json()['scripture']) == 2  # the two default tracks, no chapters read
    assert send(am).json()['entries'][0]['habit_id'] == 'bible-am'
    assert len(send(am, pm).json()['entries']) == 2
    assert send(pm).json()['applied'] == 0
    assert send(dict(pm, chapter=29)).status_code == 422
    assert send(dict(pm, deleted=True, updated_at=pm['updated_at']+1)).json()['entries'][0]['habit_id'] == 'bible-am'
    assert len(send(pm).json()['entries']) == 1
    assert 'Matthew' in client.get('/api/export-scripture.csv').text
    manual = op('bible-am', '2026-12-14', 'yes', 99)
    client.post('/api/sync', json={'ops':[manual]})
    undo = dict(am, deleted=True, updated_at=am['updated_at']+1)
    assert send(undo).json()['entries'] == [manual]
    assert send(dict(am, run='newrun', chapter=0, book='Jude')).status_code == 200
    assert send(dict(am, run='newrun', chapter=1, book='Acts')).status_code == 422


def test_health_and_head(client):
    assert client.get("/healthz").json()["ok"] is True
    assert client.head("/healthz").status_code == 200
    assert client.head("/").status_code == 200


def test_seed_comes_from_the_sample_config(client):
    sample = json.load(open("config/habits.example.json"))
    hs = client.get("/api/state").json()["habits"]
    assert [h["id"] for h in hs] == [h["id"] for h in sample]
    miles = next(h for h in hs if h["id"] == "miles")
    assert miles["kind"] == "number" and miles["target"] == 2 and miles["weekly_target"] == 12
    assert next(h for h in hs if h["id"] == "strength")["allow_skip"] is True
    assert next(h for h in hs if h["id"] == "wake-up")["allow_skip"] is False


def test_own_config_overrides_the_sample(tmp_path, monkeypatch):
    conf = tmp_path / "conf"
    conf.mkdir()
    (conf / "habits.json").write_text(json.dumps([{"id": "walk", "name": "Walk", "kind": "number", "target": 1,
                                                   "unit": "mi", "color": "#50fa7b"}]))
    (conf / "plan.json").write_text('{"start": "2027-01-04"}')
    monkeypatch.setenv("LIFEOS_CONFIG", str(conf))
    monkeypatch.setenv("LIFEOS_DB", str(tmp_path / "own.db"))
    from app import db, main
    importlib.reload(db)
    importlib.reload(main)
    with TestClient(main.app) as c:
        state = c.get("/api/state").json()
    assert [(h["id"], h["kind"], h["allow_skip"]) for h in state["habits"]] == [("walk", "number", False)]
    assert state["plan"] == {"start": "2027-01-04"}


def test_sync_last_write_wins(client):
    r = client.post("/api/sync", json={"ops": [op("wake-up", "2026-12-14", "yes", 2000)]})
    assert r.json()["applied"] == 1
    # older write loses
    r = client.post("/api/sync", json={"ops": [op("wake-up", "2026-12-14", "no", 1000)]})
    assert r.json()["applied"] == 0
    e = [x for x in r.json()["entries"] if x["habit_id"] == "wake-up"][0]
    assert e["state"] == "yes"
    # newer write wins
    r = client.post("/api/sync", json={"ops": [op("wake-up", "2026-12-14", "no", 3000)]})
    assert r.json()["applied"] == 1


def test_number_and_skip_rules(client):
    r = client.post("/api/sync", json={"ops": [op("miles", "2026-12-14", "yes", 1, 3.1)]})
    assert r.status_code == 200
    assert [e for e in r.json()["entries"] if e["habit_id"] == "miles"][0]["value"] == 3.1
    assert client.post("/api/sync", json={"ops": [op("strength", "2026-12-14", "skip", 1)]}).status_code == 200
    assert client.post("/api/sync", json={"ops": [op("in-bed", "2026-12-14", "skip", 1)]}).status_code == 422
    # bool habits drop stray values
    r = client.post("/api/sync", json={"ops": [op("in-bed", "2026-12-14", "yes", 5, 9)]})
    assert [e for e in r.json()["entries"] if e["habit_id"] == "in-bed"][0]["value"] is None


@pytest.mark.parametrize("bad", [
    op("nope", "2026-12-14", "yes", 1),
    op("wake-up", "14-12-2026", "yes", 1),
    op("wake-up", "2026-12-14", "maybe", 1),
    op("miles", "2026-12-14", "yes", 1, -1),
    op("wake-up", "2026-12-14", "yes", 0),
])
def test_rejects_bad_ops(client, bad):
    assert client.post("/api/sync", json={"ops": [bad]}).status_code == 422


def test_state_includes_the_sample_plan(client):
    plan = client.get("/api/state").json()["plan"]
    assert plan == json.load(open("config/plan.example.json"))
    assert plan["race"]["date"] == "2027-02-07" and len(plan["weeks"]) == 8


def wk(id_, day, ts, sets=((160, 5, True),), deleted=False):
    return {"id": id_, "day": day, "template": "A", "name": "Squat · Bench · Row", "updated_at": ts, "deleted": deleted,
            "exercises": [{"name": "Back Squat", "target": {"sets": 3, "reps": "5", "load": "160 lb"},
                           "sets": [{"w": w, "r": r, "done": d} for w, r, d in sets]}]}


def test_workout_sync_lww_and_tombstone(client):
    r = client.post("/api/sync", json={"workouts": [wk("wabc123", "2026-12-14", 100)]})
    assert r.status_code == 200 and r.json()["applied"] == 1
    assert r.json()["workouts"][0]["exercises"][0]["sets"][0]["w"] == 160
    # stale write loses
    r = client.post("/api/sync", json={"workouts": [wk("wabc123", "2026-12-14", 50, ((999, 1, True),))]})
    assert r.json()["applied"] == 0 and r.json()["workouts"][0]["exercises"][0]["sets"][0]["w"] == 160
    # newer delete wins and stays as a tombstone
    r = client.post("/api/sync", json={"workouts": [wk("wabc123", "2026-12-14", 200, deleted=True)]})
    assert r.json()["workouts"][0]["deleted"] is True


@pytest.mark.parametrize("bad", [
    {"id": "x"},                                          # id too short
    {"day": "Dec 14"},
    {"exercises": [{"name": "", "sets": []}]},
    {"exercises": [{"name": "Squat", "sets": [{"w": -5, "r": 5}]}]},
    {"exercises": [{"name": "Squat", "sets": [{"w": 5, "r": 5}] * 31}]},
    {"source": "hevy"},
])
def test_workout_validation(client, bad):
    doc = wk("wvalid1", "2026-12-14", 10) | bad
    assert client.post("/api/sync", json={"workouts": [doc]}).status_code == 422


def test_lift_csv_export(client):
    client.post("/api/sync", json={"workouts": [wk("wcsv0001", "2026-12-14", 10, ((160, 5, True), (160, 4, False)))]})
    csv = client.get("/api/export-lifts.csv").text.splitlines()
    assert csv[0] == "day,workout,exercise,set,weight_lb,reps,done,source"
    assert csv[1] == "2026-12-14,Squat · Bench · Row,Back Squat,1,160.0,5,1,lifeos"
    assert csv[2].endswith(",2,160.0,4,0,lifeos")


def test_imported_sessions_are_accepted(client):
    # "import" for history brought in by a script; "opengym" is an older importer's value that must keep syncing.
    docs = [wk("wimp0001", "2026-11-26", 1) | {"source": "import"}, wk("wimp0002", "2026-11-27", 1) | {"source": "opengym"}]
    r = client.post("/api/sync", json={"workouts": docs})
    assert r.status_code == 200 and r.json()["applied"] == 2
    assert [w["source"] for w in r.json()["workouts"]] == ["import", "opengym"]


def test_export_and_headers(client):
    client.post("/api/sync", json={"ops": [op("miles", "2026-12-14", "yes", 1, 2.5)]})
    csv = client.get("/api/export.csv")
    assert csv.status_code == 200 and "2026-12-14,miles,Miles Ran,yes,2.5" in csv.text
    r = client.get("/api/state")
    assert r.headers["cache-control"] == "no-store"
    assert "noindex" in r.headers["x-robots-tag"]
    assert "script-src 'self'" in r.headers["content-security-policy"]
    assert client.get("/manifest.webmanifest").headers["content-type"].startswith("application/manifest+json")
    assert client.get("/sw.js").status_code == 200
