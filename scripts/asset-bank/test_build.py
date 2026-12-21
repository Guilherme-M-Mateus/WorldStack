import json
import unittest
from unittest.mock import patch
import urllib.error

import build


AIC = json.loads("""{"id":7,"image_id":"abc","is_public_domain":true,
"title":"Snow","date_display":"c. 1890","classification_titles":["Print"],
"subject_titles":["The snowy hills","Snow"],"term_titles":["Woodcut"]}""")
MET = json.loads("""{"objectID":8,"isPublicDomain":true,"title":"Sword",
"objectDate":"16th century","classification":"Arms and Armor",
"primaryImageSmall":"https://example.org/sword.jpg"}""")
WIKI = json.loads("""{"pageid":9,"title":"File:A_Troll.png","imageinfo":[{
"url":"https://example.org/a.png","thumburl":"https://example.org/800px-a.png",
"descriptionurl":"https://example.org/File:A.png","extmetadata":{
"LicenseShortName":{"value":"PD-old"},"Artist":{"value":"<b>A &amp; B</b>"},
"DateTimeOriginal":{"value":"<span>1910</span>"}}}]}""")


class AssetTests(unittest.TestCase):
    def test_aic(self):
        asset = build.parse("aic", AIC, "weather", "Snow winter")
        self.assertEqual(asset["tags"], ["snow", "winter", "snowy", "hills", "woodcut", "print"])
        self.assertEqual(asset["license"], "CC0")
        self.assertIn("/843,/", asset["image"])
        self.assertIn("/200,/", asset["thumb"])
        for change in (dict(is_public_domain="true"), dict(image_id=None),
                       dict(classification_titles=["Photograph"]), dict(title="Blank"),
                       dict(date_display="1920–1950"), dict(date_display="1920–35"), dict(date_display="undated")):
            self.assertIsNone(build.parse("aic", dict(AIC, **change), "weather", "snow"))

    def test_met(self):
        self.assertEqual(build.parse("met", MET, "item", "sword")["id"], "met:8")
        for change in (dict(isPublicDomain=False), dict(primaryImageSmall=""),
                       dict(primaryImageSmall="https://example.org/file.pdf"),
                       dict(title="Fragment of sword"), dict(objectEndDate=1950)):
            self.assertIsNone(build.parse("met", dict(MET, **change), "item", "sword"))

    def test_commons(self):
        asset = build.parse("wikimedia", WIKI, "person", "troll")
        self.assertEqual((asset["creator"], asset["date"], asset["title"]), ("A & B", "1910", "A Troll"))
        self.assertIn("/250px-", asset["thumb"])
        info = WIKI["imageinfo"][0]
        for label in ("Public domain", "CC0", "PD-old", "CC-BY", "CC-BY-SA", "GFDL", "fair use", "PD-GFDL", ""):
            with patch.dict(info["extmetadata"]["LicenseShortName"], value=label):
                self.assertEqual(bool(build.parse("wikimedia", WIKI, "person", "troll")),
                                 label in ("Public domain", "CC0", "PD-old"))
        for ext in ("svg", "tiff", "djvu", "pdf"):
            with patch.dict(info, url="https://example.org/a." + ext):
                self.assertIsNone(build.parse("wikimedia", WIKI, "person", "troll"))

    def test_merge_and_limit(self):
        queries = [("weather", "snow", "aic", "snow"), ("place", "hill", "aic", "hill")]
        first = dict(AIC, subject_titles=["abcdefghijklmnopqrstuvwxyz"[i:] for i in range(20)])
        with patch.object(build, "QUERIES", queries), patch.object(build, "rows", return_value=[first, dict(AIC, id=2)]):
            assets = json.loads(build.catalog(build.collect(["aic"], 1)))["assets"]
        self.assertEqual(len(assets), 1)
        self.assertEqual(assets[0]["kind"], "weather")
        self.assertEqual(assets[0]["tags"][:2], ["snow", "hill"])
        self.assertEqual(len(assets[0]["tags"]), 16)

    def test_size_and_order(self):
        group = [dict(id=str(i), title="é" * 500) for i in range(4001)]
        data = build.catalog({"item": [group]})
        self.assertLess(len(data), 2500000)
        ids = [row["id"] for row in json.loads(data)["assets"]]
        self.assertEqual(ids, sorted(ids))
        self.assertGreater(len(ids), 2000)

    @patch("build.time.sleep")
    @patch("build.urllib.request.urlopen")
    def test_retry(self, urlopen, sleep):
        for status, attempts in [(503, 4), (429, 4), (403, 1)]:
            urlopen.reset_mock()
            urlopen.side_effect = urllib.error.HTTPError("url", status, "error", {}, None)
            with self.assertRaises(urllib.error.HTTPError):
                build.fetch("https://api.artic.edu/test")
            self.assertEqual(urlopen.call_count, attempts)
            self.assertEqual(urlopen.call_args[0][0].get_header("Aic-user-agent"), build.AGENT)


if __name__ == "__main__":
    unittest.main()
