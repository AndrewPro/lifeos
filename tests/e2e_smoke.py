"""E2E smoke test in Chrome with phone-sized touch emulation.
Usage: .venv/bin/python tests/e2e_smoke.py http://127.0.0.1:8765 <outdir>
"""
import sys
import time

from playwright.sync_api import sync_playwright

base, out = sys.argv[1], sys.argv[2]
errors = []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True, has_touch=True,
                        timezone_id="America/Los_Angeles")
    pg = ctx.new_page()
    pg.on("console", lambda m: m.type == "error" and errors.append(m.text))
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto(base + "/")
    pg.wait_for_selector(".card")
    pg.wait_for_function("document.querySelector('#sync').dataset.state === 'synced'")
    print("cards:", pg.locator(".card").count())
    pg.screenshot(path=f"{out}/today.png", full_page=True)

    def hold(sel, ms=600):
        box = pg.locator(sel).bounding_box()
        pg.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        pg.mouse.down(); time.sleep(ms / 1000); pg.mouse.up()

    def tap(sel):
        box = pg.locator(sel).bounding_box()
        pg.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        pg.mouse.down(); time.sleep(0.05); pg.mouse.up()

    today = pg.evaluate("document.querySelector('.dh.today') && document.querySelectorAll('.cards .card')[0].querySelectorAll('[data-day]')[4].dataset.day")
    sel = lambda h: f'.cards [data-habit="{h}"][data-day="{today}"]'
    st = lambda h: pg.locator(sel(h)).inner_html()
    # short tap must NOT change a normal habit
    before = st("wake-up")
    tap(sel("wake-up")); time.sleep(0.3)
    assert st("wake-up") == before, "short tap toggled"
    print("toast:", pg.locator("#toast").inner_text())
    # hold flips it, second hold flips it back
    was_yes = "mark yes" in before
    hold(sel("wake-up")); time.sleep(0.4)
    assert ("mark yes" in st("wake-up")) != was_yes, "hold did not toggle"
    if was_yes:
        hold(sel("wake-up")); time.sleep(0.4)
    assert "mark yes" in st("wake-up")
    b_am = "mark yes" in st("bible-am")
    hold(sel("bible-am")); time.sleep(0.3); hold(sel("bible-am")); time.sleep(0.3)
    assert ("mark yes" in st("bible-am")) == b_am, "double hold did not round-trip"
    # strength: tap toggles rest day
    s_skip = "skip" in st("strength")
    tap(sel("strength")); time.sleep(0.3)
    if s_skip:
        tap(sel("strength")); time.sleep(0.3)
    assert "skip" in st("strength"), "tap did not mark rest day"
    # miles: hold opens sheet, enter 3.1
    hold(sel("miles")); pg.wait_for_selector("#numsheet[open]")
    pg.screenshot(path=f"{out}/sheet.png")
    pg.fill("#num-input", "3.1"); pg.click("button[value=save]"); time.sleep(0.3)
    assert "3.1" in pg.locator(sel("miles")).inner_text(), "miles not saved"
    hold(sel("in-bed")); time.sleep(0.2)
    pg.wait_for_function("document.querySelector('#sync').dataset.state === 'synced'")
    srv = pg.evaluate("fetch('/api/state').then(r=>r.json())")
    got = {e["habit_id"]: (e["state"], e["value"]) for e in srv["entries"] if e["day"] == today}
    print("server today:", got)
    assert got["wake-up"][0] == "yes" and got["strength"][0] == "skip" and got["miles"] == ("yes", 3.1)
    pg.screenshot(path=f"{out}/today-after.png", full_page=True)

    # offline: change persists locally and syncs on reconnect
    ctx.set_offline(True)
    expect_pm = "no" if "mark yes" in st("bible-pm") else "yes"
    hold(sel("bible-pm")); time.sleep(0.5)
    print("offline status:", pg.evaluate("document.querySelector('#sync').dataset.state"), "outbox:",
          pg.evaluate("window.__lifeos.store.outbox.length"))
    ctx.set_offline(False)
    pg.evaluate("window.__lifeos.store.sync()")
    pg.wait_for_function("document.querySelector('#sync').dataset.state === 'synced'")
    srv = pg.evaluate("fetch('/api/state').then(r=>r.json())")
    assert any(e["habit_id"] == "bible-pm" and e["day"] == today and e["state"] == expect_pm for e in srv["entries"]), "offline op lost"
    print("offline op synced: ok")

    # detail + month
    pg.click('.card-main[href="#/habit/miles"]'); pg.wait_for_selector(".hero")
    pg.screenshot(path=f"{out}/detail-miles.png", full_page=True)
    pg.goto(base + "/#/habit/wake-up"); pg.wait_for_selector(".hero")
    pg.screenshot(path=f"{out}/detail-wake.png", full_page=True)
    pg.goto(base + "/#/month"); pg.wait_for_selector("table.classic"); time.sleep(0.3)
    pg.screenshot(path=f"{out}/month.png", full_page=True)
    ctx2 = b.new_context(viewport={"width": 1280, "height": 800})
    d = ctx2.new_page(); d.goto(base + "/#/month"); d.wait_for_selector("table.classic"); time.sleep(0.3)
    d.screenshot(path=f"{out}/month-desktop.png")
    d.goto(base + "/"); d.wait_for_selector(".card"); time.sleep(0.3)
    d.screenshot(path=f"{out}/today-desktop.png")
    sw = pg.evaluate("navigator.serviceWorker.getRegistration().then(r => !!(r && (r.active || r.installing || r.waiting)))")
    print("service worker:", sw)
    b.close()

print("console errors:", errors or "none")
