"""Read official operator notices as data. Never evaluate scripts or download artwork."""
import argparse
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import tempfile
from urllib.request import build_opener, HTTPRedirectHandler, Request

TW = "https://endfield.gryphline.com/zh-tw/news"
RATES = "https://endfield.gryphline.com/ko-kr/news/2664"
PUBLISHED = "https://kyle0518.github.io/zmd-gacha-simulator/config.json"
# Bootstrap from the verified pre-feed Pages configuration only. A later
# truncated response must not pass for a fresh installation and discard history.
LEGACY_CONFIG_SHA = "07b7aaef4357a01f2faee4a0b064c56cd83420fccc8b5affd47a27a1597b2cc2"
ASIA = timezone(timedelta(hours=8))
ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "config.json"
ID = r"[0-9]{4,10}"
NAME = r"[\u3400-\u9fffA-Za-z0-9·・，、！？：｡。－—… 〜～]{1,48}"
UNIT = r"[\u3400-\u9fffA-Za-z0-9·・]{1,20}"
TIME = r"[0-9]{4}/[0-9]{2}/[0-9]{2} [0-9]{2}:[0-9]{2}"
LABEL = rf"「(?P<title>{NAME})」(?P<kind>特許|重構)尋訪(?:#(?P<edition>[1-9][0-9]?))?"
VERSION = re.compile(rf"「({NAME})」版本更新說明")
ROSTER = "全部可能出現的6星幹員包括"
KINDS = {"特許": "chartered", "重構": "refactor"}
BASE = frozenset(("餘燼", "黎風", "艾爾黛拉", "別禮", "駿衛"))


class InvalidNotice(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise InvalidNotice(message)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise InvalidNotice("Unexpected redirect")


def read_public(url):
    require(url in (TW, RATES, PUBLISHED) or re.fullmatch(re.escape(TW) + "/" + ID, url),
            "Source is not allowlisted")
    request = Request(url, headers={"User-Agent": "ZMD-public-notice-validator/1.0"})
    with build_opener(NoRedirect).open(request, timeout=30) as response:
        expected = "application/json" if url == PUBLISHED else "text/html"
        require(response.status == 200 and response.headers.get_content_type() == expected,
                "Unexpected response type")
        data = response.read(2_000_001)
        require(len(data) <= 2_000_000, "Unexpectedly large document")
        return data.decode("utf-8")


class NoticeHTML(HTMLParser):
    """Keep visible text separate from the unexecuted Next.js data blocks."""
    def __init__(self, html):
        super().__init__()
        self.chunks, self.title, self.scripts = [], [], []
        self.hidden = self.heading = None
        self.feed(html)
        self.close()
        self.text = " ".join(" ".join(self.chunks).split())
        self.title = "".join(self.title).strip()

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript"):
            self.hidden = tag
        elif tag == "h1":
            self.heading = True

    def handle_endtag(self, tag):
        if tag == self.hidden:
            self.hidden = None
        elif tag == "h1":
            self.heading = False

    def handle_data(self, data):
        if self.hidden == "script":
            self.scripts.append(data.strip())
        elif not self.hidden:
            self.chunks.append(data)
            if self.heading:
                self.title.append(data)


def latest_version(html):
    # JSON decoding, not eval: the bulletin array can span several flight chunks.
    chunks = []
    for script in NoticeHTML(html).scripts:
        match = re.fullmatch(r"self\.__next_f\.push\((\[1,.*\])\);?", script, re.S)
        if match:
            chunk = json.loads(match[1])
            if len(chunk) == 2 and isinstance(chunk[1], str):
                chunks.append(chunk[1])
    data = "".join(chunks)
    marker = '"bulletins":'
    require(data.count(marker) == 1, "Missing or ambiguous bulletin feed")
    entries, _ = json.JSONDecoder().raw_decode(data.split(marker, 1)[1])
    versions = []
    for item in entries:
        if item["tab"] != "notices" or not VERSION.fullmatch(item["title"]):
            continue
        require(re.fullmatch(ID, item["cid"]) and type(item["displayTime"]) is int,
                "Invalid version identifier or timestamp")
        versions.append((item["displayTime"], item["cid"], item["title"]))
    require(versions, "No complete version notice on the public index")
    versions.sort(reverse=True)
    require(len(versions) == 1 or versions[0][0] > versions[1][0], "Ambiguous latest version")
    return versions[0][1:]


def asia_time(value):
    return datetime.strptime(value, "%Y/%m/%d %H:%M").replace(tzinfo=ASIA)


def schedule(value, version, release):
    parts = re.split(r"\s*[~～]\s*", value.strip())
    require(len(parts) == 2, "Unrecognised event window")
    timed = re.compile(rf"({TIME})[（(]伺服器時間[）)]")
    estimated = parts[0] == f"「{version}」版本更新後"
    if estimated:
        start = release
    else:
        match = timed.fullmatch(parts[0])
        require(match, "Opening time not specified in server time")
        start = asia_time(match[1])
    end = None
    if parts[1] != "版本更新維護前":
        match = timed.fullmatch(parts[1])
        require(match, "Closing time not specified in server time")
        end = asia_time(match[1])
        require(start < end <= start + timedelta(days=120), "Implausible event window")
    require(release <= start <= release + timedelta(days=120), "Event outside version")
    return start.isoformat(), estimated, end.isoformat() if end else None


def read_version(html, cid, title):
    article = NoticeHTML(html)
    match = VERSION.fullmatch(article.title)
    require(match and title == article.title, "Version index and detail disagree")
    version = match[1]
    times = re.findall(rf"Asia伺服器[：:]\s*({TIME})\s*[~～]\s*({TIME})\s*[(（]UTC\+8[)）]",
                       article.text)
    require(len(times) == 1, "Cannot verify Asia maintenance window")
    maintenance, release = map(asia_time, times[0])
    require(maintenance < release <= maintenance + timedelta(days=1), "Invalid maintenance")
    sections = list(re.finditer(LABEL + r"(?:開放)?\s*·\s*開放時間[：:]\s*(.*?)\s*·\s*尋訪說明[：:]",
                                article.text))
    announced = list(re.finditer(LABEL + r"(?:開放)?\s*·\s*開放時間", article.text))
    require(sections and len(sections) == len(announced) == article.text.count(ROSTER),
            "Missing operator roster or schedule")
    result = []
    for event in sections:
        title, kind, edition, window = event.groups()
        suffix = "#" + edition if edition else ""
        label = f"「{title}」{kind}尋訪{suffix}"
        pattern = (re.escape(label) + rf"中，6星幹員【({UNIT})】獲得機率提升。\s*" +
                   re.escape(label) + rf"中，{ROSTER}[：:]({UNIT}(?:/{UNIT})+)。")
        detail = re.match(pattern, article.text[event.end():].lstrip())
        require(detail, "Unrecognised or mismatched operator list")
        featured, roster = detail[1], detail[2].split("/")
        require(len(set(roster)) == len(roster) and featured in roster and BASE <= set(roster)
                and featured not in BASE and 6 <= len(roster) <= 12, "Unexpected six-star pool")
        start, estimate, end = schedule(window, version, release)
        result.append(dict(source=cid, version=version, title=title, kind=KINDS[kind],
                           edition=int(edition) if edition else 0, featured6=featured,
                           six=roster, startsAt=start, estimatedStart=estimate, endsAt=end))
    require(any(item["kind"] == "chartered" for item in result), "No chartered operator pool")
    return result


def verify_rates(html):
    """Check the three operator types against the audited model, not ad copy."""
    text = "".join(NoticeHTML(html).text.split())
    for kind in ("특별허가", "재구축", "기초"):
        name = f"「{kind}헤드헌팅」"
        start = name + "에서6성오퍼레이터를획득할기본확률은"
        require(start in text, "Missing operator probability section")
        section = re.split(r"「(?:특별허가|재구축|기초)헤드헌팅」에서6성오퍼레이터를획득할기본확률은",
                           text.split(start, 1)[1], maxsplit=1)[0][:2350]
        require(section.startswith("0.8000%") and "최대80회" in section[:400],
                "Six-star base rate or guarantee changed")
        for rarity, value in ((5, "8.0000"), (4, "91.2000")):
            require(f"{name}에서{rarity}성오퍼레이터를획득할기본확률은{value}%" in section,
                    "Base probability has changed")
        require("최대10회" in section and "연속65회" in section and "5.0000%씩증가" in section,
                "Unexpected soft pity or five-star guarantee")
        if kind != "기초":
            require(all(re.search(r"(?<![0-9.])" + re.escape(value), section)
                        for value in ("50.0000%", "120회", "240회")),
                    "Unexpected featured rate or milestones")


def event_key(event):
    # A new edition of a named RE-Factor event shares the same one-time
    # guarantee and token progress. Chartered progress is per event.
    fields = [event["kind"], event["title"], event["featured6"]]
    if event["kind"] == "chartered":
        fields.extend((event["source"], event["startsAt"]))
    return "tw-" + sha256("|".join(fields).encode()).hexdigest()[:16]


def validate_event(event):
    require(set(event) - {"key"} == {"source", "version", "title", "kind", "edition", "featured6",
                           "six", "startsAt", "estimatedStart", "endsAt"}, "Unexpected event fields")
    require(re.fullmatch(ID, event["source"]) and event["kind"] in KINDS.values()
            and re.fullmatch(NAME, event["title"]) and re.fullmatch(NAME, event["version"])
            and type(event["edition"]) is int and 0 <= event["edition"] <= 99
            and type(event["estimatedStart"]) is bool, "Invalid event metadata")
    roster = event["six"]
    require(isinstance(roster, list) and 6 <= len(roster) <= 12
            and len(set(roster)) == len(roster) and BASE <= set(roster)
            and all(re.fullmatch(UNIT, unit) for unit in roster)
            and event["featured6"] in roster and event["featured6"] not in BASE,
            "Invalid operator roster")
    dates = [event["startsAt"]]
    if event["endsAt"] is not None:
        dates.append(event["endsAt"])
    for date in dates:
        require(datetime.fromisoformat(date).utcoffset() == timedelta(hours=8), "Expected UTC+8")
    require(len(dates) == 1 or dates[0] < dates[1], "Invalid event dates")
    require(event.get("key", event_key(event)) == event_key(event), "Invalid event key")


def merged(events, checked, *archives):
    require(events and len({event_key(x) for x in events}) == len(events), "Duplicate event")
    latest = min(item["startsAt"] for item in events)
    result = {}
    for archive in archives:
        if not archive:
            continue
        require(archive["schema"] == 1 and 1 <= len(archive["events"]) <= 256
                and any(a["source"] == archive["source"] for a in archive["events"])
                and datetime.fromisoformat(archive["checkedAt"]).tzinfo is not None,
                "Unknown archive")
        for previous in archive["events"]:
            validate_event(previous)
            key = event_key(previous)
            if key not in result or previous["startsAt"] > result[key]["startsAt"]:
                result[key] = previous
    # Do not silently lose a row when a notice format only partially parses.
    latest_source = events[0]["source"]
    keys = {event_key(item) for item in events}
    for key, previous in result.items():
        if previous["source"] == latest_source:
            require(key in keys, "Current notice unexpectedly dropped a known banner")
        else:
            require(previous["startsAt"] < latest, "Refusing to roll back a newer deployment")
    for event in events:
        validate_event(event)
        result[event_key(event)] = {**event, "key": event_key(event)}
    require(len(result) <= 256, "Manual archive review required")
    return {"schema": 1, "checkedAt": checked, "source": latest_source,
            "events": sorted(result.values(), key=lambda item: item["startsAt"], reverse=True)}


def refresh(config, fetch=read_public, include_live=False):
    cid, title = latest_version(fetch(TW))
    events = read_version(fetch(TW + "/" + cid), cid, title)
    verify_rates(fetch(RATES))
    live = {}
    if include_live:
        previous = fetch(PUBLISHED)
        live = json.loads(previous)
        require(isinstance(live.get("pools"), list) and live["pools"], "No previous public config")
        require(live.get("official") or sha256(previous.encode()).hexdigest() == LEGACY_CONFIG_SHA,
                "Published snapshot missing; review before replacing banner history")
    checked = datetime.now(timezone.utc).isoformat(timespec="seconds")
    snapshot = merged(events, checked, config.get("official"), live.get("official"))
    return {**config, "official": snapshot}


def write_atomic(config, destination):
    temp = tempfile.NamedTemporaryFile("w", dir=destination.parent, encoding="utf-8", delete=False)
    try:
        with temp:
            json.dump(config, temp, ensure_ascii=False, indent="\t")
            temp.write("\n")
        os.chmod(temp.name, destination.stat().st_mode & 0o777)
        os.replace(temp.name, destination)
    finally:
        Path(temp.name).unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="replace only the local config after validation")
    parser.add_argument("--include-live", action="store_true", help="carry forward deployed banner history")
    args = parser.parse_args()
    updated = refresh(json.loads(CONFIG.read_text(encoding="utf-8")), include_live=args.include_live)
    snapshot = updated["official"]
    print("Checked", snapshot["checkedAt"], TW + "/" + snapshot["source"])
    for row in snapshot["events"]:
        if row["source"] == snapshot["source"]:
            print(row["kind"], row["title"], row["featured6"], row["startsAt"],
                  "(scheduled)" if row["estimatedStart"] else "", "to", row["endsAt"] or "maintenance")
    if args.write:
        write_atomic(updated, CONFIG)
    else:
        print("Dry run: no files changed.")
