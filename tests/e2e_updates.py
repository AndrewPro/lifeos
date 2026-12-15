"""E2E: in-app updates (APK feed + automatic web releases) against a throwaway local server.
Usage: .venv/bin/python tests/e2e_updates.py <outdir>
Starts and stops its own uvicorn (temp DB, temp android dir); never touches the real deployment.
"""
import hashlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from playwright.sync_api import sync_playwright

out = sys.argv[1] if len(sys.argv) > 1 else tempfile.mkdtemp(prefix="lifeos-e2e-")
os.makedirs(out, exist_ok=True)
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
tmp = tempfile.mkdtemp(prefix="lifeos-upd-")
android = os.path.join(tmp, "android")
os.makedirs(android)
port = (lambda s: (s.bind(("127.0.0.1", 0)), s.getsockname()[1], s.close())[1])(socket.socket())
base = f"http://127.0.0.1:{port}"
server = None
errors = []


def serve(version):
    global server
    stop()
    # No sign-in and the sample config: a throwaway server, independent of your own settings.
    env = dict(os.environ, LIFEOS_DB=os.path.join(tmp, "t.db"), LIFEOS_ANDROID=android, LIFEOS_VERSION=version,
               LIFEOS_AUTH="none", LIFEOS_CONFIG=tmp)
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port)],
                              cwd=root, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            if json.load(urllib.request.urlopen(base + "/healthz", timeout=1))["version"] == version:
                return
        except OSError:
            time.sleep(0.1)
    raise SystemExit("server did not start")


def stop():
    if server and server.poll() is None:
        server.terminate()
        server.wait(10)


def publish(code, notes, body, sha=None):
    with open(os.path.join(android, f"lifeos-{code}.apk"), "wb") as f:
        f.write(body)
    with open(os.path.join(android, "latest.json"), "w") as f:
        json.dump({"code": code, "notes": notes, "sha256": sha or hashlib.sha256(body).hexdigest()}, f)


def check(cond, msg):
    if not cond:
        errors.append(msg)
        print("FAIL", msg)
    else:
        print("ok  ", msg)


try:
    serve("v1")
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

        def ctx():
            c = b.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True,
                              has_touch=True, timezone_id="America/Los_Angeles", accept_downloads=True,
                              bypass_csp=True)  # Playwright predicates need eval; the app CSP stays untouched
            pg = c.new_page()
            pg.on("pageerror", lambda e: errors.append(str(e)))
            return c, pg

        # 1. APK feed: banner with notes (rendered as text, never HTML), verified download.
        apk = b"PK fixture build 4"
        publish(4, "Faster launch <b>bold?</b>", apk)
        c, pg = ctx()
        pg.goto(base + "/?apk=3")
        banner = pg.locator("#apk-update")
        banner.wait_for(timeout=5000)
        check(banner.get_by_text("LifeOS update · build 4").is_visible(), "banner names the build")
        check(banner.get_by_text("Faster launch <b>bold?</b>").is_visible() and banner.locator("b").count() == 0,
              "release notes shown as plain text")
        check(pg.evaluate("document.documentElement.classList.contains('android-app')"), "android-app class set from ?apk")
        pg.screenshot(path=os.path.join(out, "apk-banner.png"))
        with pg.expect_download() as dl:
            banner.get_by_text("Download update").click()
        d = dl.value
        check(d.suggested_filename == "lifeos-4.apk", "download is lifeos-4.apk")
        check(open(d.path(), "rb").read() == apk, "downloaded bytes match the build")
        banner.get_by_text("Open the downloaded APK to install.").wait_for(timeout=5000)
        pg.screenshot(path=os.path.join(out, "apk-downloaded.png"))
        # The build is remembered across hash routes within the session.
        pg.goto(base + "/#/plan")
        check(pg.evaluate("sessionStorage.getItem('apk')") == "3", "installed build kept across navigation")
        c.close()

        # 2. Hash mismatch: nothing is downloaded.
        publish(5, "Tampered", b"evil bytes", sha="0" * 64)
        c, pg = ctx()
        got = []
        pg.on("download", lambda d: got.append(d))
        pg.goto(base + "/?apk=3")
        pg.locator("#apk-update").get_by_text("Download update").click()
        pg.get_by_text("Verification failed. Nothing was saved.").wait_for(timeout=5000)
        check(not got, "mismatched SHA-256 is rejected without a download")
        c.close()

        # 3. Browser access (no ?apk) and an up-to-date APK see no banner. "Later" holds for the session.
        publish(4, "Faster launch", apk)
        for path, why in (("/", "plain browser"), ("/?apk=4", "current build")):
            c, pg = ctx()
            pg.goto(base + path)
            pg.wait_for_selector("#app *")
            pg.wait_for_timeout(1200)
            check(pg.locator("#apk-update").count() == 0, f"no APK banner for {why}")
            c.close()
        c, pg = ctx()
        pg.goto(base + "/?apk=3")
        pg.locator("#apk-update").get_by_text("Later").click()
        pg.reload()
        pg.wait_for_timeout(1200)
        check(pg.locator("#apk-update").count() == 0, "Later hides the offer for this session")
        c.close()

        # 4. Malformed feed is ignored.
        with open(os.path.join(android, "latest.json"), "w") as f:
            json.dump({"code": 9, "notes": "x", "sha256": "nothex"}, f)
        c, pg = ctx()
        pg.goto(base + "/?apk=3")
        pg.wait_for_timeout(1500)
        check(pg.locator("#apk-update").count() == 0, "malformed feed shows nothing")
        c.close()

        # 5. Web release: held while logging a lift, applied when leaving the logger; feed never cached by the SW.
        c, pg = ctx()
        pg.goto(base + "/")
        pg.wait_for_function("navigator.serviceWorker.controller !== null", timeout=10000)
        pg.goto(base + "/#/lift/2026-12-15")
        pg.wait_for_selector("h1")
        pg.evaluate("fetch('/android/latest.json').catch(()=>{})")
        pg.evaluate("window.__marker = 'still-here'")
        serve("v2")
        pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))")  # triggers registration.update()
        pg.wait_for_function("""navigator.serviceWorker.getRegistration().then(r => r && r.active &&
            r.active.scriptURL && caches.keys().then(k => k.includes('lifeos-v2')))""", timeout=15000)
        pg.wait_for_timeout(1500)
        check(pg.evaluate("window.__marker") == "still-here", "no reload while the lift logger is open")
        pg.evaluate("location.hash = '#/'")
        pg.wait_for_function("window.__marker === undefined", timeout=10000)
        check(True, "web release applied after leaving the logger")
        urls = pg.evaluate("""caches.keys().then(ks => Promise.all(ks.map(k => caches.open(k).then(c => c.keys()))))
            .then(all => all.flat().map(r => new URL(r.url).pathname))""")
        check(urls and not any(u.startswith(("/android/", "/.well-known/", "/api/")) for u in urls),
              "service worker cache holds no feed/APK/API responses")
        pg.screenshot(path=os.path.join(out, "after-web-update.png"))
        c.close()
        b.close()
finally:
    stop()

print("screenshots:", out)
if errors:
    print("FAILED:", *errors, sep="\n  ")
    sys.exit(1)
print("all update checks passed")
