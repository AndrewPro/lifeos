import importlib
import json

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("LIFEOS_DB", str(tmp_path / "t.db"))
    monkeypatch.setenv("LIFEOS_ANDROID", str(tmp_path / "android"))
    from app import db, main
    importlib.reload(db)
    importlib.reload(main)
    with TestClient(main.app) as c:
        yield c


def test_android_empty(client):
    assert client.get("/.well-known/assetlinks.json").status_code == 404
    assert client.get("/android/latest.json").status_code == 404
    assert client.get("/android/lifeos-1.apk").status_code == 404


def test_obtainium_index_is_gone(client, tmp_path):
    d = tmp_path / "android"
    d.mkdir()
    (d / "lifeos-3.apk").write_bytes(b"PK")
    assert client.get("/android/").status_code == 404


def test_android_serves_feed_and_builds(client, tmp_path):
    d = tmp_path / "android"
    d.mkdir()
    (d / "assetlinks.json").write_text('[{"relation":[]}]')
    feed = {"code": 10, "notes": "Better launch", "sha256": "a" * 64}
    (d / "latest.json").write_text(json.dumps(feed))
    for n in ("lifeos-2.apk", "lifeos-10.apk", "notes.txt", "lifeos-x.apk", "lifeos-01.apk"):
        (d / n).write_bytes(b"PK")
    (tmp_path / "secret.apk").write_bytes(b"no")

    r = client.get("/.well-known/assetlinks.json")
    assert r.status_code == 200 and r.headers["content-type"] == "application/json" and r.json() == [{"relation": []}]

    r = client.get("/android/latest.json")
    assert r.status_code == 200 and r.json() == feed
    assert r.headers["content-type"] == "application/json" and r.headers["cache-control"] == "private, no-store"

    r = client.get("/android/lifeos-10.apk")
    assert r.status_code == 200 and r.content == b"PK"
    assert r.headers["content-type"] == "application/vnd.android.package-archive"
    assert r.headers["cache-control"] == "private, no-store"
    assert client.get("/android/lifeos-2.apk").status_code == 200  # older builds stay downloadable for rollback
    for bad in ("notes.txt", "lifeos-x.apk", "lifeos-01.apk", "..%2Fsecret.apk", "assetlinks.json", "lifeos-99.apk"):
        assert client.get(f"/android/{bad}").status_code == 404


def test_assetlinks_example_is_a_placeholder():
    # Your real android/assetlinks.json (package + signing-cert fingerprint) is gitignored; release.sh refuses to
    # sign or publish if the APK certificate differs from it.
    target = json.load(open("android/assetlinks.example.json"))[0]["target"]
    assert target["package_name"] == "com.example.lifeos"
    assert len(target["sha256_cert_fingerprints"][0].split(":")) == 32


def test_service_worker_never_caches_android_paths():
    sw = open("static/sw.js").read()
    assert r"/^\/(api|android|\.well-known)\//" in sw
    assert '"/static/js/updates.js"' in sw
