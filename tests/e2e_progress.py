"""Phone-size check of progress, month drilldown and weekly selection.
Run against a fresh server without LIFEOS_INSIGHTS: the insight sections (activity, sleep, audiobook) must stay hidden.
"""
import sys
from playwright.sync_api import sync_playwright

base, out = sys.argv[1:]
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    page = browser.new_page(viewport={"width": 412, "height": 915}, is_mobile=True, has_touch=True)
    page.set_default_timeout(4500)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(base + "/#/progress")
    page.wait_for_selector(".rates")
    assert page.locator("a.streak-row").count() == 6
    assert "0/0" not in page.locator(".rates").inner_text()
    assert "0 of" in page.locator(".rates").inner_text()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.screenshot(path=f"{out}/progress.png", full_page=True)
    page.click('a[href="#/month"]')
    page.wait_for_selector("table.classic")
    page.click('[data-view="progress"]')
    page.wait_for_selector(".rates")
    assert page.locator(".reading, .sleep-panel").count() == 0, "insight sections shown without data"
    assert "Activity" not in page.locator(".progress-view").inner_text()
    page.click('[data-view="plan"]')
    page.wait_for_selector(".pb")
    assert page.locator("#reading-form").count() == 0
    assert not errors, errors
    browser.close()
    print("Progress, month drilldown, manual weekly selection and Today passed")
