"""Only run against a fresh disposable database."""
import sys
from playwright.sync_api import sync_playwright

base, out = sys.argv[1:]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width":390,"height":850}, timezone_id="UTC", is_mobile=True, has_touch=True)
    page = ctx.new_page()
    page.set_default_timeout(5000)
    page.clock.install(time="2026-12-14T19:55:00Z")
    page.goto(base)
    page.wait_for_selector("[data-log='1']")
    assert 'Matthew 1' in page.locator('.scripture').inner_text()
    page.evaluate('navigator.serviceWorker.ready.then(()=>true)')
    page.wait_for_function('!!navigator.serviceWorker.controller')
    ctx.set_offline(True)
    page.tap("[data-log='1']")
    page.wait_for_selector('#sync[data-state=offline]')
    page.reload()
    page.wait_for_selector('text=Matthew 2')
    page.clock.fast_forward(600000)
    ctx.set_offline(False)
    page.wait_for_selector('#sync[data-state=synced]')
    def marks():
        return sorted(e['habit_id'] for e in page.request.get(base+'/api/state').json()['entries'])
    def until(expected):
        # The sync badge can still read "synced" from the previous round, so poll the server instead.
        for _ in range(50):
            if marks() == expected:
                return
            page.wait_for_timeout(100)
        assert marks() == expected, marks()
    until(['bible-am'])
    page.tap("[data-log='0']")
    until(['bible-am','bible-pm'])
    page.goto(base+'/#/progress')
    page.click('.scripture summary.history')
    page.once('dialog', lambda d:d.accept())
    page.click('.scripture [data-undo]:first-of-type')
    until(['bible-am'])
    page.goto(base+'/#/plan')
    page.click('[data-random="0"]')
    assert page.locator('.scripture select').first.input_value() not in ('2 John','Matthew','Mark','Luke','John')
    page.select_option('.scripture select', 'Romans')
    page.once('dialog', lambda d:d.accept())
    page.click('[data-start="0"]')
    page.wait_for_selector('text=Romans 1')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    print('offline, reload, noon, independent tracks, finish, undo and picker passed')
    b.close()
