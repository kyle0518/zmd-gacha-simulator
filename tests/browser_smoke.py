"""End-to-end checks with an in-memory image fixture; never contacts the live CDN."""
import argparse
import base64
import re
import csv
import io
import hashlib
import struct
import zlib
import json
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, parse_qs
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


ROOT = Path(__file__).resolve().parents[1]
KEY = "zmd-gacha-simulator:v2"


MOCK_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==")
OFFICIAL = re.compile(r"https://web-static\.hg-cdn\.com/(?:endfield/official-v4/_next/static/media/"
                      r"[a-z0-9_-]+\.[a-f0-9]{8}\.(?:png|webp)|upload/image/[0-9]{8}/[a-f0-9]{32}\.png)")

def fixture_rgb(url):
    return hashlib.sha256(url.encode()).digest()[:3]


def roster_png(url):
    def chunk(name, data):
        body = name + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    width = 281 if url.endswith("catcher.bc6bcfaa.png") else 303
    row = b"\x00" + fixture_rgb(url) * width
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", width, 386, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(row * 386))
            + chunk(b"IEND", b""))


def setup_routes(page, url, failures, images, reject_art=False, use_roster=False):
    def route_request(route):
        req = route.request
        if req.url.startswith(url):
            return route.continue_()
        if req.url.startswith("https://web-news.gryphline.com/api/bulletin?"):
            # Ordinary UI tests run entirely offline; exercise the bundled-snapshot path.
            return route.abort()
        if req.resource_type != "image" or not OFFICIAL.fullmatch(req.url):
            failures.append(req.url)
            return route.abort()
        images.append(req.url)
        if req.header_value("referer") or req.header_value("cookie"):
            failures.append("Official image request sent a referrer or cookie")
        if (callable(reject_art) and reject_art(req.url)) or reject_art is True:
            return route.fulfill(status=403, body="")
        return route.fulfill(
            status=200, content_type="image/png",
            headers={"Access-Control-Allow-Origin": "*"},
            body=roster_png(req.url) if use_roster else MOCK_PNG)

    page.route("**/*", route_request)

def spend_to_lever(page, draw, click=None):
    action = click or (lambda loc: loc.click())
    action(draw)
    expect(page.locator("#spendDialog")).to_be_visible()
    expect(page.locator("#confirmSpend")).to_be_focused()
    action(page.locator("#confirmSpend"))
    expect(page.locator("#lever")).to_be_focused()


def smoke(browser, url, width, height):
    page = browser.new_page(viewport={"width": width, "height": height})
    page.set_default_timeout(5000)
    errors, external, official_requests = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    setup_routes(page, url, external, official_requests)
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
    if page.locator("#campaignImage").get_attribute("src"):
        expect(page.locator("#campaignImage.is-loaded")).to_be_visible()
        expect(page.locator("#artCredit")).to_be_visible()
    else:
        expect(page.locator("#artFallback")).to_have_text("沒有可驗證的官方圖片")
    if event["kind"] == "chartered" and event["title"] == "鍛砧、行囊與蜜糖":
        expect(page.locator("#characterVisual")).to_have_attribute("data-banner", "kay-composition")
        assert page.locator("#bannerArt").evaluate("(image) => getComputedStyle(image).objectFit") == "cover"
        if width > 720:
            assert page.locator("#campaignImage").evaluate("(image) => getComputedStyle(image).maskImage") != "none"
    page.locator("#openRules").click()
    expect(page.locator("#sixRoster")).to_have_text("、".join(event["six"]))
    expect(page.locator("#officialArtToggle")).to_be_checked()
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
    expect(page.locator("#spendDialog")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#spendDialog")).to_be_hidden()
    expect(draw).to_be_focused()
    expect(badge).to_contain_text("共 0 抽")
    spend_to_lever(page, draw)
    page.keyboard.press("Enter")
    page.keyboard.press("Escape")
    spend_to_lever(page, ten)
    page.wait_for_timeout(350)
    expect(page.locator("#lever")).to_be_visible()
    expect(badge).to_contain_text("共 0 抽")
    page.keyboard.press("Escape")
    spend_to_lever(page, draw)
    page.keyboard.press("Enter")
    page.keyboard.press("Enter")
    expect(page.locator("#pod-overlay")).to_be_visible()
    page.locator("#podSkip").click()
    expect(page.locator("#revealSkip")).to_be_hidden()
    expect(page.locator("#rarityPreview")).to_be_hidden()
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
    # A save predating bulletinSource is migrated, then the current notice is
    # selected. Its category can change with a later official announcement.
    selected_after_reload = page.locator(".pool-tab.active").get_attribute("data-pool")
    current_event = next(e for e in events if e["key"] == selected_after_reload)
    next_rate = page.locator("#pityIndicator .counter").first.locator("strong")
    expect(next_rate).to_have_text(
        "5.8%" if current_event["kind"] == "chartered" else "0.8%")
    # The old non-standard counter belongs only to chartered pools, even if
    # today's first notice is refactor. Check both historical chartered pools.
    for key in ("renewal", "winterhunt"):
        page.locator(f'[data-pool="{key}"]').click()
        expect(next_rate).to_have_text("5.8%")
    refactor = next((e for e in config["official"]["events"] if e["kind"] == "refactor"), None)
    if refactor:
        page.locator(f'[data-pool="{refactor["key"]}"]').click()
        expect(next_rate).to_have_text("0.8%")
    page.locator('[data-pool="standard"]').click()
    expect(next_rate).to_have_text("0.8%")

    # A private draw never initiates external result art by default, whether
    # the current notice has an independently verified portrait or not.
    page.locator(".pool-tab").first.click()
    current_key = page.locator(".pool-tab.active").get_attribute("data-pool")
    current_event = next(e for e in events if e["key"] == current_key)
    page.locator("#skipLeverToggle").check()
    page.wait_for_load_state("networkidle")
    art_before = len(official_requests)
    ten.click()
    page.wait_for_load_state("networkidle")
    assert len(official_requests) == art_before, "A private result initiated a request to the image host"
    expect(page.locator(".character-tile-fallback")).to_have_count(10)
    expect(history.first).to_contain_text(current_event["title"])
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



def scenes(browser, url, *, width, height, touch=False, reduced=False):
    page = browser.new_page(
        viewport={"width": width, "height": height},
        has_touch=touch, is_mobile=touch,
        reduced_motion="reduce" if reduced else "no-preference",
    )
    page.set_default_timeout(5000)
    bad_requests, errors, official_requests = [], [], []
    page.on("response", lambda response: bad_requests.append(response.url) if response.status >= 400 else None)
    page.on("pageerror", lambda error: errors.append(str(error)))
    setup_routes(page, url, bad_requests, official_requests)
    page.goto(url, wait_until="networkidle")
    # A future official snapshot can add an unverified operator. Exercise an
    # established historical pool for the art-specific animation regression.
    page.locator('[data-pool="renewal"]').click()
    # Advance stage timers explicitly, so slow renders/CI cannot race the pod
    # timeout or miss the short rare reveal while Playwright checks a control.
    page.clock.install()
    page.clock.pause_at(page.evaluate("Date.now()") + 1000)
    expect(page.locator("#campaignImage.is-loaded")).to_be_visible()
    assert official_requests
    expect(page.locator(".unofficial")).to_be_visible()
    for target in ["#sidebar", "#infoPanel", "#featuredName", "[data-draw='1']", "[data-draw='10']"]:
        box = page.locator(target).bounding_box()
        assert box and 0 <= box["x"] and box["x"] + box["width"] <= width + 1, target
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    badge = page.locator("#costBadge")
    draw = page.locator("[data-draw='10']")
    click = (lambda locator: locator.tap()) if touch else (lambda locator: locator.click())
    spend_to_lever(page, draw, click)
    expect(page.locator("#pullConfirm")).to_be_visible()
    expect(page.locator("#lever")).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(page.locator("#pullSkip")).to_be_focused()
    page.keyboard.press("Shift+Tab")
    expect(page.locator("#pullConfirm")).to_be_focused()
    click(page.locator("#pullCancel"))
    expect(draw).to_be_focused()
    expect(badge).to_contain_text("共 0 抽")
    # Recreate the recorded ordering pattern: 4★, 4★, featured 6★, then
    # seven more ordinary slots, with deliberate duplicated operators.
    page.evaluate("""() => {
        const rolls = [.5,.99, .5,0, 0,0, .5,0, .5,0, .5,.2, .5,.4, .5,.4, .5,.99, .5,.4];
        Math.random = () => rolls.length ? rolls.shift() : .5;
    }""")
    featured = page.locator("#featuredName").inner_text()
    expected_names = ["安塔爾", "秋栗", featured, "秋栗", "秋栗", "卡契爾", "埃特拉", "埃特拉", "安塔爾", "埃特拉"]
    spend_to_lever(page, draw, click)
    if touch or reduced:
        click(page.locator("#pullConfirm"))
    else:
        grip = page.locator(".arm-grip").bounding_box()
        x, y = grip["x"] + grip["width"] / 2, grip["y"] + grip["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x, y + height * .50, steps=14)
        page.mouse.up()
    page.clock.run_for(361)
    overlay = page.locator("#reveal-overlay")
    strips = page.locator(".reveal-strip")
    if not reduced:
        expect(page.locator("#pod-overlay")).to_have_attribute("data-star", "6")
        expect(page.locator("#podSkip")).to_be_focused()
        expect(page.locator("#pod-overlay")).to_have_attribute("data-shot", "orbit")
        page.clock.run_for(1900)
        expect(page.locator("#pod-overlay")).to_have_attribute("data-shot", "descent")
        page.clock.run_for(2850)
        expect(page.locator("#pod-overlay")).to_have_attribute("data-shot", "sky")
        page.clock.run_for(1830)
        expect(page.locator("#pod-overlay")).to_have_attribute("data-shot", "ground")
        page.clock.run_for(2440)
        expect(page.locator("#pod-overlay")).to_be_visible()
        page.clock.run_for(12)
        expect(page.locator("#pod-overlay")).to_be_hidden()
        expect(overlay).to_be_visible()
        # No highest-rarity spoiler from the presenter, DOM or live region:
        # the first scanner is 4★ even though the committed batch has 6★.
        expect(page.locator("#liveRegion")).to_be_empty()
        art_before_reveals = len(official_requests)
        for i, name in enumerate(expected_names):
            star = 6 if i == 2 else 4
            expect(overlay).to_have_attribute("data-scene", "scan")
            expect(overlay).to_have_attribute("data-card-index", str(i + 1))
            expect(overlay).to_have_attribute("data-card-star", str(star))
            expect(page.locator(".rarity-sigil")).to_have_count(star)
            expect(page.locator("#revealNext")).to_be_hidden()
            expect(strips).to_have_count(0)
            if touch and i == 2:
                # Skip at the rare scanner, before the current name can appear.
                click(page.locator("#revealSkip"))
                page.clock.run_for(2000)
                break
            page.clock.run_for(1451 if star == 6 else 731)
            expect(overlay).to_have_attribute("data-scene", "chamber")
            expect(page.locator("#revealNext")).to_be_hidden()
            page.clock.run_for(951 if star == 6 else 421)
            expect(page.locator(".reveal-single.lit .reveal-name")).to_have_text(name)
            expect(page.locator("#revealAnnounce")).to_contain_text(name)
            expect(page.locator("#revealNext")).to_be_focused()
            if i == 0:
                page.clock.run_for(15000)
                expect(page.locator(".reveal-single.lit .reveal-name")).to_have_text(name)
            if i == len(expected_names) - 1:
                expect(page.locator("#revealNext")).to_have_text("查看十抽結果")
            if not touch and i == 0:
                page.keyboard.press("ArrowRight")
                page.keyboard.press("ArrowRight")
                expect(overlay).to_have_attribute("data-card-index", "2")
            elif not touch and i == 1:
                page.keyboard.press("Enter")
            else:
                click(page.locator("#revealNext"))
        assert len(official_requests) == art_before_reveals
    else:
        expect(page.locator("#pod-overlay")).to_be_hidden()
        expect(page.locator("#rarityPreview")).to_be_hidden()
    expect(overlay).to_have_attribute("data-scene", "cards")
    expect(strips).to_have_count(10)
    expect(page.locator(".reveal-strip.lit")).to_have_count(10)
    expect(strips.locator(".reveal-strip-name")).to_have_text(expected_names)
    expect(strips.nth(2).locator(".reveal-badge.new")).to_have_text("NEW")
    expect(strips.nth(2)).to_have_attribute("aria-label", "第 3 個結果：6 星 " + featured + "，首次獲得")
    strip_box, stage_box = strips.last.bounding_box(), page.locator("#revealStage").bounding_box()
    assert strip_box["x"] + strip_box["width"] <= width and strip_box["y"] + strip_box["height"] <= stage_box["y"] + stage_box["height"] + 1
    art_before = len(official_requests)
    click(page.locator("#revealClose"))
    expect(draw).to_be_focused()
    assert len(official_requests) == art_before, "Result activity must not request art."
    expect(badge).to_contain_text("共 10 抽")
    expect(page.locator(".history-item")).to_have_count(10)
    if not touch and not reduced:
        # Escape during a normal scanner goes to the same committed summary,
        # then closes only on the next deliberate Escape.
        spend_to_lever(page, draw, click)
        click(page.locator("#pullConfirm"))
        page.clock.run_for(9391)
        expect(overlay).to_have_attribute("data-scene", "scan")
        page.keyboard.press("Escape")
        expect(overlay).to_have_attribute("data-scene", "cards")
        expect(page.locator(".reveal-strip.lit")).to_have_count(10)
        page.clock.run_for(2500)
        expect(overlay).to_have_attribute("data-scene", "cards")
        page.keyboard.press("Escape")
        expect(overlay).to_be_hidden()
        expect(draw).to_be_focused()
        expect(badge).to_contain_text("共 20 抽")
        assert len(official_requests) == art_before
    assert not bad_requests, bad_requests
    assert not errors, errors
    page.close()
    print(f"scenes {width}x{height} ({'touch' if touch else 'pointer'}; reduced motion={reduced}): OK")


def blocked_art(browser, url):
    page = browser.new_page(viewport={"width": 390, "height": 844})
    page.set_default_timeout(5000)
    stray, official = [], []
    setup_routes(page, url, stray, official, reject_art=True)
    page.goto(url)
    page.locator('[data-pool="renewal"]').click()
    expect(page.locator("#artFallback")).to_have_text("官方圖片暫時無法載入")
    expect(page.locator("#campaignImage")).to_be_hidden()
    expect(page.locator("#artCredit")).to_be_hidden()
    page.locator("#openRules").click()
    page.locator("#officialArtToggle").uncheck()
    page.keyboard.press("Escape")
    expect(page.locator("#artFallback")).to_have_text("官方圖片已關閉")
    page.locator("#skipLeverToggle").check()
    page.locator('[data-draw="1"]').click()
    expect(page.locator("#costBadge")).to_contain_text("共 1 抽")
    assert official and not stray, stray
    page.close()
    print("official CDN unavailable and artwork disabled: OK")


def result_art(browser, url, *, width, height, seed, denied=None):
    page = browser.new_page(
        viewport={"width": width, "height": height}, has_touch=width < 500,
        is_mobile=width < 500, reduced_motion="reduce")
    page.set_default_timeout(8000)
    stray, requests, errors = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    setup_routes(page, url, stray, requests, reject_art=lambda url: denied and url.endswith(denied), use_roster=True)
    page.goto(url, wait_until="networkidle")
    page.locator('[data-pool="standard"]').click()
    page.wait_for_load_state("networkidle")
    page.locator("#openRules").click()
    expect(page.locator("#resultArtToggle")).not_to_be_checked()
    expect(page.locator("#resultArtStatus")).to_contain_text("預設關閉")
    prefetch_start = len(requests)
    if not denied:
        page.keyboard.press("Escape")
        page.locator("#showPortraits").check()
        page.locator("#openRules").click()
        expect(page.locator("#resultArtToggle")).to_be_checked()
    else:
        page.locator("#resultArtToggle").check()
    expect(page.locator("#showPortraits")).to_be_checked()
    expected_images = 18 if denied else 19
    expect(page.locator("#resultArtStatus")).to_contain_text(f"{expected_images} / 19 張")
    page.wait_for_load_state("networkidle")
    prefetch = requests[prefetch_start:]
    assert len(prefetch) == 19 and len(set(prefetch)) == 19, prefetch
    page.keyboard.press("Escape")
    page.clock.install()
    page.clock.pause_at(page.evaluate("Date.now()") + 1000)
    page.evaluate("seed => { Math.random = () => seed; }", seed)
    before = len(requests)
    spend_to_lever(page, page.locator('[data-draw="10"]'))
    page.locator("#pullConfirm").click()
    page.clock.run_for(361)
    expect(page.locator(".reveal-strip.lit")).to_have_count(10)
    matched_name = "埃特拉" if seed == .5 else "安塔爾"
    expected_file = "estella.38c423af.png" if seed == .5 else "antal.763c87e4.png"
    first = page.locator(".reveal-strip.lit").first
    expect(first.locator(".reveal-strip-name")).to_have_text(matched_name)
    if denied:
        expect(first.locator("canvas")).to_have_count(0)
        expect(first.locator(".reveal-mark")).to_be_visible()
    else:
        canvas = first.locator("canvas")
        expect(canvas).to_be_visible()
        rgb = canvas.evaluate("(el) => [...el.getContext('2d').getImageData(10,10,1,1).data]")
        exact_source = next(item for item in prefetch if item.endswith(expected_file))
        assert rgb == [*fixture_rgb(exact_source), 255], rgb
    expect(page.locator(".reveal-strip img")).to_have_count(0)
    page.locator("#revealClose").click()
    page.wait_for_load_state("networkidle")
    assert len(requests) == before, "Changing draw outcome must not change image requests"
    assert not stray and not errors, (stray, errors)
    page.locator("#openRules").click()
    page.locator("#resultArtToggle").uncheck()
    expect(page.locator("#showPortraits")).not_to_be_checked()
    expect(page.locator("#resultArtStatus")).to_contain_text("預設關閉")
    page.keyboard.press("Escape")
    page.reload()
    page.locator("#openRules").click()
    expect(page.locator("#resultArtToggle")).not_to_be_checked()
    page.close()
    print(f"fixed public roster {width}x{height}: {len(prefetch)} requests; denied={bool(denied)}; no draw requests: OK")
    return prefetch


def live_news(browser, url, interact=False):
    """Exercise news -> real UI -> offline restore; no external connection."""
    page = browser.new_page()
    bad, images = [], []
    setup_routes(page, url, bad, images)
    source, title = "823456", "「測試遠景」版本更新說明"
    meta = dict(cid=source, title=title, tab="notices", sticky=False, displayTime=4800000000)
    def section(name, kind, who):
        label = f"「{name}」{kind}尋訪"
        return (f"<p>{label} · 開放時間：「測試遠景」版本更新後 ～ 版本更新維護前</p>"
                f"<p>· 尋訪說明：{label}中，6星幹員【{who}】獲得機率提升。 "
                f"{label}中，全部可能出現的6星幹員包括：{who}/餘燼/黎風/艾爾黛拉/別禮/駿衛。</p>")
    article = dict(meta, data="<p>Asia伺服器：2199/12/01 07:00 ~ 2199/12/01 12:00 (UTC+8)</p>"
                   + section("測試新特許", "特許", "無圖新角") + section("測試新重構", "重構", "另位幹員"))
    def rate(k):
        n = f"「{k}헤드헌팅」에서"
        return (n+"6성오퍼레이터를획득할기본확률은 0.8000% 최대80회 "+n+"5성오퍼레이터를획득할기본확률은 8.0000% "
                +n+"4성오퍼레이터를획득할기본확률은 91.2000% 최대10회 연속65회 5.0000%씩증가 50.0000% 120회 240회")
    rates = dict(cid="2664", data=" ".join(rate(k) for k in ("특별허가","재구축","기초")))
    by_path = {"/api/bulletin":dict(list=[meta], current=1, pageSize=9, total=1),
               "/api/bulletin/"+source:article, "/api/bulletin/2664":rates}
    calls, offline = [], False
    def news(route):
        req = route.request
        u = urlsplit(req.url)
        assert u.netloc == "web-news.gryphline.com" and u.path in by_path
        assert req.method == "GET" and not req.post_data and not req.header_value("cookie") and not req.header_value("referer")
        expected = {"code":["arknights_endfield_official"], "lang":["ko-kr" if u.path.endswith("/2664") else "zh-tw"]}
        if u.path == "/api/bulletin":
            expected.update(page=["1"], pageSize=["9"])
        assert parse_qs(u.query) == expected
        calls.append(u.path)
        if offline:
            return route.abort()
        return route.fulfill(json=dict(code=0, data=by_path[u.path]),
                             headers={"Access-Control-Allow-Origin": "*", "Content-Type": "application/json"})
    page.route("https://web-news.gryphline.com/api/bulletin**", news)
    page.add_init_script("""if (!localStorage.getItem('zmd-gacha-simulator:v2')) {
      localStorage.setItem('zmd-gacha-simulator:v2', JSON.stringify({bulletinSource:'0000',currentPool:'renewal',
       totalDraws:65,sharedSixPityNonStandard:65,historyRecords:[{star:4,result:'原紀錄'}]}));}""")
    if interact:
        # Delay only mocked CMS fetches until a real user gesture has switched pools.
        page.add_init_script("""(() => {
          const original = window.fetch.bind(window);
          const gate = new Promise(resolve => { window.releaseMockNews = resolve; });
          window.fetch = (input, options) => String(input).startsWith('https://web-news.gryphline.com/api/bulletin')
            ? gate.then(() => original(input, options)) : original(input, options);
        })();""")
    page.goto(url)
    if interact:
        page.locator('[data-pool="renewal"]').click()
        expect(page.locator("#infoTitle")).to_have_text("萬物更新")
        assert not calls
        page.evaluate("window.releaseMockNews()")
        expect(page.locator("#applyNews")).to_be_visible()
        expect(page.locator("#infoTitle")).to_have_text("萬物更新")
        expect(page.locator("#historyList")).to_contain_text("原紀錄")
        page.locator("#applyNews").click()
    expect(page.locator("#infoTitle")).to_have_text("測試新特許")
    expect(page.locator("#checkedAt")).to_contain_text("本次已核對")
    expect(page.locator("#artFallback")).to_have_text("沒有可驗證的官方圖片")
    expect(page.locator("#historyList")).to_contain_text("原紀錄")
    counter = page.locator("#pityIndicator .counter").first.locator("strong")
    expect(counter).to_have_text("5.8%")
    page.locator(".pool-tab").filter(has_text="測試新重構").click()
    expect(counter).to_have_text("0.8%")
    assert set(calls) == set(by_path)
    cached = page.evaluate("localStorage.getItem('zmd:verified-official-bulletins:v1')")
    assert json.loads(cached)["source"] == source
    offline = True
    page.reload()
    if interact:
        page.evaluate("window.releaseMockNews()")
    expect(page.locator("#sourceState")).to_contain_text("本次未能核對")
    expect(page.locator("#checkedAt")).to_contain_text("上次公告核對")
    expect(page.locator("#infoTitle")).to_have_text("測試新重構")
    expect(page.locator("#historyList")).to_contain_text("原紀錄")
    expect(counter).to_have_text("0.8%")
    assert page.evaluate("localStorage.getItem('zmd:verified-official-bulletins:v1')") == cached
    assert not bad
    page.close()
    print(f"Mock official live API -> {'manual apply after interaction' if interact else 'startup UI'} -> offline restore: OK")


def disabled_canvas(browser, url):
    # A browser can deny all external images and 2D drawing. Results, timing,
    # focus restoration and simulation history must remain available.
    page = browser.new_page(viewport={"width": 667, "height": 375})
    errors, stray, images = [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("HTMLCanvasElement.prototype.getContext = () => null;")
    setup_routes(page, url, stray, images, reject_art=True)
    page.goto(url, wait_until="networkidle")
    # Deliberately exercise a known-art pool, not an arbitrary new notice.
    page.locator('[data-pool="renewal"]').click()
    page.wait_for_load_state("networkidle")
    page.clock.install()
    page.clock.pause_at(page.evaluate("Date.now()") + 1000)
    page.evaluate("Math.random = () => .02")
    draw = page.locator('[data-draw="1"]')
    spend_to_lever(page, draw)
    page.keyboard.press("Enter")
    page.clock.run_for(361)
    expect(page.locator("#pod-overlay")).to_be_hidden()
    expect(page.locator("#reveal-overlay")).to_have_attribute("data-card-star", "5")
    expect(page.locator(".rarity-sigil")).to_have_count(5)
    page.clock.run_for(931)
    expect(page.locator("#reveal-overlay")).to_have_attribute("data-scene", "chamber")
    page.clock.run_for(571)
    expect(page.locator(".reveal-single.lit .reveal-name")).to_be_visible()
    expect(page.locator("#revealClose")).to_be_focused()
    page.keyboard.press("Enter")
    expect(draw).to_be_focused()
    expect(page.locator("#costBadge")).to_contain_text("共 1 抽")
    assert images and not errors and not stray, (stray, errors)
    page.close()
    print("Canvas denied, no CDN, five-star single draw: OK")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dist", action="store_true", help="check the generated Pages artifact")
    static = parser.parse_args().dist
    if static:
        dist = ROOT / "dist"
        assert (dist / "index.html").is_file(), "run node build-pages.mjs first"
        files = {path.relative_to(dist).as_posix() for path in dist.rglob("*") if path.is_file()}
        assert files == {"index.html", "styles.css", "cinema.js", "live-bulletins.js", "app.js", "config.json"}, files
    handler = partial(QuietHandler, directory=ROOT)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as p:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = p.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        try:
            for size in [(1280, 800), (390, 844)]:
                url = f"http://127.0.0.1:{server.server_port}/"
                smoke(browser, url + ("dist/" if static else ""), *size)
            app = url + ("dist/" if static else "")
            live_news(browser, app)
            live_news(browser, app, interact=True)
            scenes(browser, app, width=1360, height=824)
            scenes(browser, app, width=320, height=670, touch=True)
            scenes(browser, app, width=390, height=844, touch=True, reduced=True)
            blocked_art(browser, app)
            disabled_canvas(browser, app)
            desktop = result_art(browser, app, width=1280, height=800, seed=.5)
            mobile = result_art(browser, app, width=390, height=844, seed=.99, denied="antal.763c87e4.png")
            assert sorted(desktop) == sorted(mobile), "The fixed selected pool request set must be independent of private draw outcomes"
        finally:
            browser.close()
            server.shutdown()
