"""Optional end-to-end check: Python + Playwright + Chromium; no remote artwork."""
import argparse
import csv
import io
import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


ROOT = Path(__file__).resolve().parents[1]
KEY = "zmd-gacha-simulator:v2"


def smoke(browser, url, width, height):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.set_default_timeout(5000)
    errors, external = [], []
    page.on("request", lambda req: external.append(req.url) if not req.url.startswith(url) else None)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/*", lambda route: route.continue_()
               if route.request.url.startswith(url) else route.abort())
    page.goto(url)
    config = json.loads((ROOT / "config.json").read_text())
    source = config["official"]["source"]
    events = [e for e in config["official"]["events"] if e["source"] == source]
    expect(page.locator(".pool-tab.active")).to_have_count(1)
    selected = page.locator(".pool-tab.active").get_attribute("data-pool")
    event = next(e for e in events if e["key"] == selected)
    expect(page.locator("#infoTitle")).to_have_text(event["title"])
    expect(page.locator("#sourceLink")).to_have_attribute("href", "https://endfield.gryphline.com/zh-tw/news/" + source)
    expect(page.locator("#checkedAt")).to_contain_text("UTC+8")
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.locator("#openRules").click()
    expect(page.locator("#sixRoster")).to_have_text("、".join(event["six"]))
    expect(page.locator("#legacyArt")).not_to_be_checked()
    page.keyboard.press("Escape")
    page.locator(".pool-tab.active").focus()
    page.keyboard.press("ArrowRight")
    assert page.locator(".pool-tab.active").get_attribute("data-pool") != selected
    page.keyboard.press("Home")
    expect(page.locator("#infoTitle")).to_have_text(event["title"])
    page.locator('[data-pool="renewal"]').click()
    expect(page.locator("#infoTitle")).to_have_text("萬物更新")
    expect(page.locator("#exportHistory")).to_be_disabled()
    draw = page.locator('[data-draw="1"]')
    ten = page.locator('[data-draw="10"]')
    history = page.locator(".history-item")
    badge = page.locator("#costBadge")

    # Cancel a fired lever before its transition ends. No stale timer may
    # commit a new preview. Crossing an event boundary is deliberate here.
    draw.click()
    page.keyboard.press("Enter")
    page.keyboard.press("Escape")
    ten.click()
    page.wait_for_timeout(350)
    expect(page.locator("#lever")).to_be_visible()
    expect(badge).to_contain_text("共 0 抽")
    page.keyboard.press("Escape")
    draw.click()
    page.keyboard.press("Enter")
    page.keyboard.press("Enter")
    # The launch animation moves the overlay: click the viewport like a user
    # instead of waiting for its bounding box to stop moving.
    expect(page.locator("#pod-overlay")).to_be_visible()
    page.mouse.click(width // 2, height // 2)
    page.locator("#revealClose").click()
    expect(badge).to_contain_text("共 1 抽")
    expect(history).to_have_count(1)

    page.locator("#skipLeverToggle").check()
    page.locator('[data-pool="winterhunt"]').click()
    ten.click()
    expect(badge).to_contain_text("共 11 抽")
    expect(history.first).to_contain_text("#11 · 冬獵")
    expect(history.last).to_contain_text("#1 · 萬物更新")
    page.reload()
    expect(history).to_have_count(11)
    expect(page.locator("#skipLeverToggle")).to_be_checked()
    page.locator("#openHistory").click()
    with page.expect_download() as download:
        page.locator("#exportHistory").click()
    text = download.value.path().read_text(encoding="utf-8-sig")
    rows = list(csv.reader(io.StringIO(text)))
    assert len(rows) == 12 and rows[1][:2] == ["11", "冬獵"]
    assert rows[-1][:2] == ["1", "萬物更新"]
    page.keyboard.press("Escape")
    for _ in range(7):
        ten.click()
    expect(history).to_have_count(80)
    expect(badge).to_contain_text("共 81 抽")
    page.locator("#openHistory").click()
    page.once("dialog", lambda dialog: dialog.dismiss())
    page.locator("#resetBtn").click()
    expect(history).to_have_count(80)
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator("#resetBtn").click()
    expect(history).to_have_count(0)
    expect(page.locator("#characterStrip")).to_be_hidden()
    expect(page.locator("#characterImage")).to_be_hidden()
    expect(badge).to_contain_text("共 0 抽")

    # Incomplete v2 saves have no banner fields; do not guess an old pool.
    save = json.dumps({"currentPool": "renewal", "totalDraws": 65,
                       "sharedSixPityNonStandard": 65,
                       "historyRecords": [None, {"result": "A", "star": 4}]})
    page.evaluate("([key, data]) => localStorage.setItem(key, data)", [KEY, save])
    page.reload()
    expect(history.first).to_contain_text("舊紀錄")
    expect(page.locator("#pityIndicator")).to_contain_text("5.8%")
    page.locator('[data-pool="winterhunt"]').click()
    expect(page.locator("#pityIndicator")).to_contain_text("5.8%")
    page.locator('[data-pool="standard"]').click()
    expect(page.locator("#pityIndicator")).to_contain_text("0.8%")

    # A new, unknown operator needs no externally loaded image.
    page.locator(".pool-tab").first.click()
    page.locator("#skipLeverToggle").check()
    ten.click()
    expect(page.locator(".character-tile-fallback")).to_have_count(10)
    expect(history.first).to_contain_text(event["title"])
    assert not external, external
    # A temporary config failure may not wipe the user's other banners.
    before = page.evaluate("key => localStorage.getItem(key)", KEY)
    invalid = {**config, "official": {"schema": 1, "events": []}}
    page.route("**/config.json", lambda route: route.fulfill(json=invalid))
    page.reload()
    expect(page.locator("#storageWarning")).to_be_visible()
    expect(page.locator("#sourceState")).to_contain_text("無法驗證")
    assert page.evaluate("key => localStorage.getItem(key)", KEY) == before
    page.route("**/config.json", lambda route: route.abort())
    page.reload()
    expect(page.locator("#storageWarning")).to_be_visible()
    assert page.evaluate("key => localStorage.getItem(key)", KEY) == before
    assert not errors, errors
    page.close()
    print(f"{width}x{height}: OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", action="store_true", help="check the generated Pages artifact")
    static = parser.parse_args().dist
    if static:
        assert (ROOT / "dist/index.html").is_file(), "run node build-pages.mjs first"
    handler = partial(QuietHandler, directory=ROOT)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        try:
            for size in [(1280, 800), (390, 844)]:
                url = f"http://127.0.0.1:{server.server_port}/"
                smoke(browser, url + ("dist/" if static else ""), *size)
        finally:
            browser.close()
            server.shutdown()
