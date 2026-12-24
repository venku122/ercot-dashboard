import io
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import server
import social


class SocialTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        (root / "index.html").write_text(
            (Path(__file__).parents[1] / "frontend" / "index.html").read_text()
        )
        chart = {
            "title": "Supply & demand",
            "description": "Texas",
            "unit": "MW",
            "view": "market",
            "series": [
                {"id": k, "label": k, "metric": k, "gap": 600, "color": "#60a5fa"}
                for k in ["demand", "capacity"]
            ],
        }
        views = {
            key: {"label": key.title(), "description": "Texas"}
            for key in ("overview", "market", "diagnostics")
        }
        (root / "social-catalog.json").write_text(
            json.dumps({"views": views, "charts": {"supply": chart}})
        )
        settings = patch.multiple(server, WEB_DIR=str(root), DB_PATH=str(root / "db"))
        settings.start()
        self.addCleanup(settings.stop)
        app = server.Server(("127.0.0.1", 0))
        self.addCleanup(app.server_close)
        worker = threading.Thread(target=app.serve_forever, args=(0.01,), daemon=True)
        worker.start()
        self.addCleanup(app.shutdown)
        self.origin = "http://127.0.0.1:" + str(app.server_port)
        self.path = "/share/supply/1700000000/1700000900/demand"

    def get(self, path, method="GET"):
        with urlopen(Request(self.origin + path, method=method), timeout=10) as response:
            return response.headers, response.read()

    def test_public_metadata_and_sitemap(self):
        html = self.get("/?view=market&secret=ignored")[1].decode()
        self.assertEqual(html.count('rel="canonical"'), 1)
        self.assertIn('https://ercot.tarazevits.io/?view=market"', html)
        self.assertIn("/share/cards/market.png", html)
        self.assertIn("application/ld+json", html)
        self.assertNotIn("ignored", html)
        self.assertIn("sitemap.xml", self.get("/robots.txt")[1].decode())
        sitemap = self.get("/sitemap.xml")[1].decode()
        self.assertIn("?view=market", sitemap)
        self.assertNotIn("diagnostics", sitemap)
        self.assertNotIn("/share/", sitemap)

    def test_fixed_link_and_rejected_paths(self):
        html = self.get(self.path)[1].decode()
        self.assertIn('property="og:image" content="' + social.ORIGIN + self.path + '.png"', html)
        self.assertIn("hidden=supply%3Acapacity", html)
        self.assertIn("Supply &amp; demand", html)
        self.assertIn('content="noindex"', html)
        for invalid in ("missing", "demand,demand", "capacity,demand", "demand%22", ""):
            with self.assertRaises(HTTPError) as exc:
                self.get(self.path.rsplit("/", 1)[0] + "/" + invalid + ".png")
            self.assertEqual(exc.exception.code, 404)
        for end in ("1700000010", "1699990000", "1800000000"):
            with self.assertRaises(HTTPError):
                self.get(self.path.replace("1700000900", end))

    def test_preview_cache_and_head(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Install the receiver image dependency Pillow")
        with patch.object(social, "series_data", wraps=social.series_data) as query:
            headers, data = self.get(self.path + ".png")
            self.assertEqual(headers["Content-Type"], "image/png")
            self.assertEqual(Image.open(io.BytesIO(data)).size, (1200, 630))
            head, body = self.get(self.path + ".png", "HEAD")
            self.assertEqual(int(head["Content-Length"]), len(data))
            self.assertEqual(body, b"")
            self.assertEqual(query.call_count, 1)
            self.assertEqual(
                Image.open(io.BytesIO(self.get("/share/cards/market.png")[1])).size, (1200, 630)
            )

    def test_no_fabricated_derived_values(self):
        self.assertEqual(social.derive("sum_abs", [[(1, -2), (2, 1)], [(1, 3)]], float("inf")), [(1, 5)])
        self.assertEqual(
            social.derive("absolute_error_slope", [[(0, -3), (60, 2), (120, 1)]], float("inf")),
            [(120, -1)],
        )
        with patch.object(social, "series_data", side_effect=sqlite3.OperationalError):
            with self.assertRaises(HTTPError) as error:
                self.get(self.path + ".png")
            self.assertEqual(error.exception.code, 503)
