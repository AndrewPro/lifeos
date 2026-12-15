"""Visual + behaviour check for the training section, with the browser clock pinned.
Usage: .venv/bin/python tests/e2e_plan.py http://127.0.0.1:8766 <outdir>
Needs a fresh server on the sample config (config/plan.example.json); see README, "Tests".
"""
import sys
import time

from playwright.sync_api import sync_playwright

base, out = sys.argv[1], sys.argv[2]
errors = []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    def page_at(iso):
        ctx = b.new_context(viewport={"width": 412, "height": 915}, device_scale_factor=2, is_mobile=True,
                            has_touch=True, timezone_id="America/Los_Angeles")
        pg = ctx.new_page()
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: m.type == "error" and errors.append(m.text))
        pg.clock.install(time=iso)
        pg.goto(base + "/")
        pg.wait_for_selector(".training .today-tr")
        assert not pg.locator(".countdown, .ws").count()
        return pg

    def plan(pg):
        pg.click('[data-view="plan"]')
        pg.wait_for_selector(".training .countdown")
        return pg

    # Sunday Dec 13, 11 PM PT (before the plan starts): preview tomorrow + tappable days
    pg0 = page_at("2026-12-14T07:00:00Z")
    plan(pg0)
    tr = pg0.locator(".training").inner_text()
    assert "Week 1 starts tomorrow" in tr, tr
    card = pg0.locator(".today-tr").inner_text()
    assert card.lower().startswith("tomorrow") and "2 mi" in card and "Back Squat" in card and "135 lb" in card, card
    pg0.locator('[data-selday="2026-12-16"]').click(); time.sleep(0.2)
    wed = pg0.locator(".today-tr").inner_text()
    assert "Lift B" in wed and "Romanian Deadlift" in wed and " mi" not in wed.split("Lift B")[0], wed
    pg0.locator('[data-selday="2026-12-20"]').click(); time.sleep(0.2)
    sun = pg0.locator(".today-tr").inner_text()
    assert "rest" in sun.lower() and "walk, stretch, sleep" in sun.lower(), sun
    pg0.locator('[data-selday="2026-12-15"]').click(); time.sleep(0.2)
    tue = pg0.locator(".today-tr").inner_text()
    assert "2 mi" in tue and "Lift" not in tue, tue
    print("Sun night preview: tomorrow = 2 mi + Lift A; Wed = Lift B only; Tue = 2 mi only; Sun = Rest")
    print("strip:", pg0.locator(".ws").inner_text().replace("\n", " "))
    pg0.locator('[data-selday="2026-12-16"]').click(); time.sleep(0.2)
    pg0.locator(".training").scroll_into_view_if_needed()
    pg0.screenshot(path=f"{out}/sun-preview.png", full_page=True)

    # Monday Dec 14, 6:30 AM PT: week 1, run 2 mi + lift A
    pg = page_at("2026-12-14T14:30:00Z")
    plan(pg)
    cd = pg.locator(".training .cd-n").inner_text()
    wk = pg.locator(".training .cd-week").inner_text()
    print("countdown:", cd.replace("\n", " "), "|", wk.replace("\n", " "))
    assert "55" in cd and "Week 1" in wk
    today = pg.locator(".today-tr").inner_text()
    assert "2 mi" in today and "Lift A" in today and "Back Squat" in today and "135 lb" in today, today
    assert "Not registered" in pg.locator(".chip").inner_text()
    print("week strip:", pg.locator(".ws").inner_text().replace("\n", " "))
    pg.locator(".training").scroll_into_view_if_needed()
    pg.screenshot(path=f"{out}/w1-today.png", full_page=True)

    def hold(page, sel, ms=600):
        page.locator(sel).scroll_into_view_if_needed()
        box = page.locator(sel).bounding_box()
        page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.mouse.down(); time.sleep(ms / 1000); page.mouse.up()

    pg.click('[data-view="today"]')
    hold(pg, '.cards [data-habit="miles"][data-day="2026-12-14"]')
    pg.wait_for_selector("#numsheet[open]"); pg.fill("#num-input", "2.1"); pg.click("button[value=save]"); time.sleep(0.3)
    hold(pg, '.cards [data-habit="strength"][data-day="2026-12-14"]'); time.sleep(0.4)
    assert pg.locator(".today-tr .tr-row.done").count() == 2, "today card not marked done"
    plan(pg)
    assert "done" in pg.locator(".ws-day.today").get_attribute("class")
    assert "2.1" in pg.locator(".training .sec-row .hi").inner_text()
    print("logging Monday run + lift → today card ✓✓, week strip done, 2.1 / 8 mi")
    pg.locator(".training").scroll_into_view_if_needed()
    pg.screenshot(path=f"{out}/w1-done.png", full_page=True)

    # Tuesday: strength shows planned rest "/" without a tap; Wednesday miles rests
    pg2 = page_at("2026-12-16T15:00:00Z")  # Wed Dec 16, 7:00 AM PT
    strength_tue = pg2.locator('.cards [data-habit="strength"][data-day="2026-12-15"]').inner_html()
    miles_wed = pg2.locator('.cards [data-habit="miles"][data-day="2026-12-16"]').inner_html()
    assert "planned" in strength_tue and "planned" in miles_wed, (strength_tue, miles_wed)
    assert "Lift B" in pg2.locator(".today-tr").inner_text() and "Run" not in pg2.locator(".today-tr .tr-t").first.inner_text()
    print("planned rest days: ok (Tue strength, Wed miles)")

    # log Monday's run (2 mi) → week strip shows progress
    pg2.goto(base + "/#/habit/miles"); pg2.wait_for_selector(".hero")
    pg2.screenshot(path=f"{out}/miles-detail.png", full_page=True)

    # plan page
    pg.goto(base + "/#/plan"); pg.wait_for_selector(".pb"); time.sleep(0.2)
    assert pg.locator(".pb-col").count() == 8 and pg.locator(".wk").count() == 8
    assert pg.locator(".wk.cur[open]").count() == 1
    wk1 = pg.locator(".wk.cur").inner_text()
    assert "WED" in wk1 and "Lift B" in wk1 and "SUN\nRest" in wk1.replace("\t", "\n") or "SUNRest" in wk1.replace(" ", ""), wk1
    print("plan week 1:", wk1.replace("\n", " | ")[:220])
    pg.screenshot(path=f"{out}/plan.png", full_page=True)

    # mid-plan: Wed Jan 20 2027, week 6
    pg3 = page_at("2027-01-20T15:00:00Z")
    plan(pg3)
    wk3 = pg3.locator(".training .cd-week").inner_text()
    print("Jan 20:", pg3.locator(".training .cd-n").inner_text(), "|", wk3.replace("\n", " "))
    assert "Week 6" in wk3 and "build" in wk3.lower()
    pg3.locator(".training").scroll_into_view_if_needed()
    pg3.screenshot(path=f"{out}/w6-today.png", full_page=True)
    b.close()

print("errors:", errors or "none")
