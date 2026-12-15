"""E2E: log a full lift session at phone size with a pinned clock, then check the next session's prefill.
Usage: .venv/bin/python tests/e2e_lift.py http://127.0.0.1:8767 <outdir>
Needs a fresh server on the sample config (config/plan.example.json); see README, "Tests".
"""
import sys
import time

from playwright.sync_api import sync_playwright

base, out = sys.argv[1], sys.argv[2]
errors = []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    def page_at(iso, path="/"):
        ctx = b.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True,
                            has_touch=True, timezone_id="America/Los_Angeles")
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: m.type == "error" and errors.append(m.text))
        pg.clock.install(time=iso)
        pg.goto(base + path)
        return ctx, pg

    def sets(pg, ex):
        return pg.evaluate(f"""[...document.querySelectorAll('[data-ex="{ex}"] .set-row')].map(r =>
            [r.querySelector('.set-w').value, r.querySelector('.set-r').value, r.classList.contains('done')])""")

    def server(pg):
        pg.evaluate("window.__lifeos.store.sync()")
        pg.wait_for_function("document.querySelector('#sync').dataset.state === 'synced'")
        return pg.evaluate("fetch('/api/state').then(r => r.json())")

    # --- Monday Dec 14, 6:45 AM: start Lift A from the Today card ---------------------------
    ctx, pg = page_at("2026-12-14T14:45:00Z")
    pg.wait_for_selector(".today-tr")
    btn = pg.locator(".today-tr a.btn", has_text="Start workout")
    assert btn.count() == 1
    print("today lift list:", pg.locator(".today-tr .lift-list").inner_text().replace("\n", " "))
    btn.click()
    pg.wait_for_selector(".lift .ex")
    names = pg.locator(".ex-name").all_inner_texts()
    print("exercises:", names)
    assert names == ["Back Squat", "Bench Press", "Barbell Row", "Hanging Leg Raise"]
    print("prefill squat:", sets(pg, 0), "|", pg.locator('[data-ex="0"] .ex-hint').inner_text())
    print("prefill bench:", sets(pg, 1), "|", pg.locator('[data-ex="1"] .ex-hint').inner_text())
    assert sets(pg, 0)[0][:2] == ["135", "5"] and sets(pg, 1)[0][:2] == ["95", "5"]
    assert "Starting weight from the plan" in pg.locator('[data-ex="0"] .ex-hint').inner_text()

    # squat: set 1 done; set 2 → 140 carries to set 3; set 3 only 4 reps
    pg.locator('[data-ex="0"] [data-set="0"] [data-done]').click()
    assert pg.locator("#rest").is_visible(), "rest timer"
    w2 = pg.locator('[data-ex="0"] [data-set="1"] .set-w')
    w2.fill("140"); w2.press("Enter"); w2.blur(); time.sleep(0.2)
    assert sets(pg, 0)[2][0] == "140", f"carry-forward failed {sets(pg, 0)}"
    pg.locator('[data-ex="0"] [data-set="1"] [data-done]').click()
    r3 = pg.locator('[data-ex="0"] [data-set="2"] .set-r'); r3.fill("4"); r3.blur()
    pg.locator('[data-ex="0"] [data-set="2"] [data-done]').click()
    # bench: all 3 sets done at 95 x 5
    for j in range(3):
        pg.locator(f'[data-ex="1"] [data-set="{j}"] [data-done]').click()
    # row: add a 4th set, then remove it again
    pg.locator('[data-ex="2"] [data-addset]').click(); time.sleep(0.2)
    assert len(sets(pg, 2)) == 4
    pg.locator('[data-ex="2"] [data-rmset]').click(); time.sleep(0.2)
    assert len(sets(pg, 2)) == 3
    pg.locator('[data-ex="2"] [data-set="0"] [data-done]').click()
    pg.fill("[data-note]", "Felt good. Squat 3rd set grindy."); pg.locator("[data-note]").blur()
    time.sleep(0.3)
    print("after logging squat:", sets(pg, 0))
    assert sets(pg, 0) == [["135", "5", True], ["140", "5", True], ["140", "4", True]]
    pg.locator(".lift").screenshot(path=f"{out}/logger.png")
    pg.screenshot(path=f"{out}/logger-full.png", full_page=True)

    # survives a reload (IndexedDB + server)
    pg.reload(); pg.wait_for_selector(".lift .ex")
    assert sets(pg, 0) == [["135", "5", True], ["140", "5", True], ["140", "4", True]], "lost on reload"
    assert "Finish workout · 7 sets" in pg.locator("[data-finish]").inner_text()

    pg.locator("[data-finish]").click()
    pg.wait_for_selector(".today-tr")
    time.sleep(0.4)
    assert "View log · 7 sets" in pg.locator(".today-tr").inner_text()
    assert pg.locator(".today-tr .tr-row.done").count() == 1
    assert "mark yes" in pg.locator('.cards [data-habit="strength"][data-day="2026-12-14"]').inner_html()
    st = server(pg)
    w = [x for x in st["workouts"] if x["day"] == "2026-12-14" and not x["deleted"]][0]
    assert w["finished_at"] and w["template"] == "A" and w["note"].startswith("Felt good")
    assert [(s["w"], s["r"], s["done"]) for s in w["exercises"][0]["sets"]] == [(135, 5, True), (140, 5, True), (140, 4, True)]
    assert any(e["habit_id"] == "strength" and e["day"] == "2026-12-14" and e["state"] == "yes" for e in st["entries"])
    print("finish → strength habit ✓, server has the session:", len(st["workouts"]), "workouts total")
    ctx.close()

    # --- next Monday Dec 21: prefill = repeat squat 140 (missed a rep), bench up 5 → 100 ---------
    ctx, pg = page_at("2026-12-21T14:45:00Z", "/#/lift/2026-12-21")
    pg.wait_for_selector(".lift .ex")
    print("Dec 21 squat:", sets(pg, 0)[0], "|", pg.locator('[data-ex="0"] .ex-hint').inner_text())
    print("Dec 21 bench:", sets(pg, 1)[0], "|", pg.locator('[data-ex="1"] .ex-hint').inner_text())
    assert sets(pg, 0)[0][0] == "140" and "Same weight" in pg.locator('[data-ex="0"] .ex-hint').inner_text()
    assert sets(pg, 1)[0][0] == "100" and "Up 5" in pg.locator('[data-ex="1"] .ex-hint').inner_text()
    pg.goto(base + "/"); pg.wait_for_selector(".today-tr")
    assert "100 lb" in pg.locator(".today-tr .lift-list").inner_text()
    assert pg.locator(".today-tr .lift-list i.up").count() >= 1
    print("Today card shows ↑ on progressed lifts")

    # extra session on a rest day (Tue) → template picker
    pg.goto(base + "/#/lift/2026-12-15"); pg.wait_for_selector(".pick")
    assert pg.locator(".pick-btn").count() == 3
    # future day is blocked
    pg.goto(base + "/#/lift/2026-12-30"); pg.wait_for_selector("h1")
    assert "Not yet" in pg.locator("h1").inner_text()

    # strength detail: recent workouts include today's session
    pg.goto(base + "/#/habit/strength"); pg.wait_for_selector(".recent")
    rec = pg.locator(".recent").inner_text()
    print("recent:", rec.replace("\n", " | ")[:200])
    assert "Dec 14" in rec
    pg.screenshot(path=f"{out}/strength-detail.png", full_page=True)
    pg.goto(base + "/#/plan"); pg.wait_for_selector(".last-list")
    assert "135×5, 140×5, 140×4" in pg.locator(".last-list").first.inner_text()
    print("plan page: last logged per lift ok")
    ctx.close()

    # --- delete flow ---------------------------------------------------------------------------
    ctx, pg = page_at("2026-12-14T16:00:00Z", "/#/lift/2026-12-14")
    pg.wait_for_selector(".lift .ex")
    pg.on("dialog", lambda d: d.accept())
    pg.locator("[data-delete]").click(); pg.wait_for_selector(".today-tr")
    time.sleep(0.3)
    assert "Start workout" in pg.locator(".today-tr").inner_text()
    st = server(pg)
    assert all(x["deleted"] for x in st["workouts"] if x["day"] == "2026-12-14")
    assert not any(e["habit_id"] == "strength" and e["day"] == "2026-12-14" and e["state"] == "yes" for e in st["entries"])
    print("delete → tombstoned, strength habit cleared")
    b.close()

print("errors:", errors or "none")
