"""Small synthetic notices. No live network or copyrighted banner images."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import unittest

from scripts import refresh_banners as data


TITLE = "「測試季」版本更新說明"
CID = "0012"
STAMP = "2026-12-15T05:00:00+00:00"
ROSTER = "範例/餘燼/黎風/艾爾黛拉/別禮/駿衛"
SCHEDULE = "「測試季」版本更新後 ~ 2026/12/23 11:59（伺服器時間）"


def index(title=TITLE, cid=CID):
    values = [{"tab": "notices", "title": title, "cid": cid, "displayTime": 15}]
    payload = json.dumps({"bulletins": values}, ensure_ascii=False, separators=(",", ":"))
    return "".join("<script>self.__next_f.push(" + json.dumps([1, piece]) + ")</script>"
                   for piece in (payload[:16], payload[16:]))


def article(window=SCHEDULE, roster=ROSTER):
    return f"""<h1>{TITLE}</h1><p>Asia伺服器：2026/11/25 06:00 ~ 2026/11/25 12:00 (UTC+8)</p>
    <p>「測試池」特許尋訪</p><p>· 開放時間：{window}</p>
    <p>· 尋訪說明: 「測試池」特許尋訪中，6星幹員【範例】獲得機率提升。
    「測試池」特許尋訪中，全部可能出現的6星幹員包括：{roster}。</p>"""


def rates():
    return "".join(
        f"<p>「{kind}헤드헌팅」에서6성오퍼레이터를획득할기본확률은0.8000% 최대80회 "
        f"「{kind}헤드헌팅」에서5성오퍼레이터를획득할기본확률은8.0000% 최대10회 "
        f"「{kind}헤드헌팅」에서4성오퍼레이터를획득할기본확률은91.2000% "
        "연속65회 5.0000%씩증가 50.0000% 120회 240회</p>"
        for kind in ("특별허가", "재구축", "기초"))


class RefreshTest(unittest.TestCase):
    def test_next_data_only(self):
        self.assertEqual(data.latest_version(index()), (CID, TITLE))
        for malformed in (index(cid="bad/path"), "<script>alert(1)</script>", index() + index()):
            with self.assertRaises(data.InvalidNotice):
                data.latest_version(malformed)

    def test_estimate_and_exact_window(self):
        event = data.read_version(article(), CID, TITLE)[0]
        self.assertEqual(event["startsAt"], "2026-11-25T12:00:00+08:00")
        self.assertTrue(event["estimatedStart"])
        self.assertEqual(event["endsAt"], "2026-12-23T11:59:00+08:00")
        text = article("2026/12/16 12:00（伺服器時間） ~ 版本更新維護前")
        event = data.read_version(text, CID, TITLE)[0]
        self.assertFalse(event["estimatedStart"])
        self.assertIsNone(event["endsAt"])

    def test_fail_closed_for_changes_in_format_or_roster(self):
        for text in [article().replace("UTC+8", "UTC-5"), article().replace("測試季", "錯誤"),
                     article().replace("6星幹員", "角色"), article(roster=ROSTER + "/範例"),
                     article(roster=ROSTER.replace("範例", "無關")), article("明天"),
                     article().replace("2026/12/23", "2026/10/01"),
                     article() + "「另外一池」特許尋訪 · 開放時間：錯誤"]:
            with self.assertRaises(data.InvalidNotice):
                data.read_version(text, CID, TITLE)

    def test_milestone_or_probability_change_blocks_refresh(self):
        data.verify_rates(rates())
        for token in ("0.8000%", "8.0000%", "80회", "10회", "65회", "5.0000%", "120회", "240회"):
            with self.assertRaises(data.InvalidNotice):
                data.verify_rates(rates().replace(token, "changed"))

    def test_progress_key_and_archive(self):
        event = data.read_version(article(), CID, TITLE)[0]
        snapshot = data.merged([event], STAMP)
        newer = dict(event, source="0013", startsAt="2026-12-26T12:00:00+08:00",
                     endsAt=None, version="下季")
        self.assertNotEqual(data.event_key(event), data.event_key(newer))
        self.assertEqual(data.event_key(dict(event, kind="refactor", edition=1)),
                         data.event_key(dict(newer, kind="refactor", edition=2)))
        current = data.merged([newer], STAMP, snapshot)
        self.assertEqual(len(current["events"]), 2)
        with self.assertRaises(data.InvalidNotice):
            data.merged([event], STAMP, current)
        with self.assertRaises(data.InvalidNotice):
            data.merged([dict(event, title="漏列")], STAMP, snapshot)

    def test_no_overwrite_or_untrusted_urls(self):
        config = {"pools": [{"key": "standard"}]}
        original = deepcopy(config)
        pages = {data.TW: index(), data.TW + "/" + CID: article(),
                 data.RATES: rates(), data.PUBLISHED: json.dumps(config)}
        with self.assertRaises(data.InvalidNotice):
            data.refresh(config, pages.__getitem__, include_live=True)
        pages[data.PUBLISHED] = json.dumps(data.refresh(config, pages.__getitem__))
        result = data.refresh(config, pages.__getitem__, include_live=True)
        self.assertEqual(result["official"]["source"], CID)
        self.assertEqual(config, original)
        pages[data.RATES] = ""
        with self.assertRaises(data.InvalidNotice):
            data.refresh(config, pages.__getitem__)
        self.assertEqual(config, original)
        with self.assertRaises(data.InvalidNotice):
            data.read_public("https://example.invalid/")

    def test_individual_rates_and_atomic_local_output(self):
        with self.assertRaises(data.InvalidNotice):
            data.verify_rates(rates().replace("120회", "1120회", 1))
        with TemporaryDirectory() as folder:
            path = Path(folder) / "config.json"
            path.write_text("previous")
            with self.assertRaises(TypeError):
                data.write_atomic({"bad": object()}, path)
            self.assertEqual(path.read_text(), "previous")
            self.assertEqual(list(path.parent.iterdir()), [path])
            data.write_atomic({"ok": "測試"}, path)
            self.assertEqual(json.loads(path.read_text()), {"ok": "測試"})

    def test_packaged_data_is_bounded_operator_metadata(self):
        config = json.loads((Path(__file__).resolve().parents[1] / "config.json").read_text())
        archive = config["official"]
        self.assertEqual(archive["schema"], 1)
        self.assertTrue(archive["events"])
        for event in archive["events"]:
            data.validate_event(event)
            self.assertEqual(event["key"], data.event_key(event))
            bad = dict(event, html="<script>")
            with self.assertRaises(data.InvalidNotice):
                data.validate_event(bad)


if __name__ == "__main__":
    unittest.main()
