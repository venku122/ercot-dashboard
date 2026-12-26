import gzip
import hashlib
import io
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import server


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        server.init_db(db)
        self.db = db
        settings = patch.multiple(
            server, WEB_DIR=str(self.root), get_db=lambda: db,
            ALLOWED_ORIGINS={"https://example.test"},
        )
        settings.start()
        self.addCleanup(settings.stop)
        self.app = SimpleNamespace(
            cache=server.Cache(60), singleflight=server.SingleFlight(), limiter=server.RateLimiter(),
        )

    def request(self, path, status=200, condition=None, method="GET", forwarded=None):
        handler = server.Handler.__new__(server.Handler)
        handler.server = self.app
        handler.client_address = ("127.0.0.1", 9999)
        handler.command = method
        handler.path = path
        handler.headers = {"Origin": "https://example.test", **(forwarded or {})}
        if condition:
            handler.headers["If-None-Match"] = condition
        headers = {}
        handler.send_response = lambda code: self.assertEqual(code, status)
        handler.send_header = headers.__setitem__
        handler.end_headers = lambda: None
        handler.wfile = io.BytesIO()
        getattr(handler, "do_" + method)()
        body = handler.wfile.getvalue()
        if status == 304 or method == "HEAD":
            self.assertEqual(body, b"")
        if status == 304:
            self.assertNotIn("Content-Length", headers)
        return headers, body

    def test_public_http_upgrade_preserves_links_and_excludes_origin_traffic(self):
        path = "/?view=generation&from=101&tag=a%3Ab&tag=c"
        public = {"Host": "ercot.tarazevits.io", "X-Forwarded-Proto": "http"}
        for method in ("GET", "HEAD", "POST", "OPTIONS"):
            headers, body = self.request(path, 308, method=method, forwarded=public)
            self.assertEqual(headers["Location"], "https://ercot.tarazevits.io" + path)
            self.assertEqual(body, b"")
        headers, _ = self.request("//example.org/a", 308, forwarded={
            "Host": "ercot.tarazevits.io:80", "CF-Visitor": '{"scheme":"http"}',
        })
        self.assertEqual(headers["Location"], "https://ercot.tarazevits.io//example.org/a")
        for forwarded in (
            {**public, "X-Forwarded-Proto": "https"},
            {**public, "CF-Visitor": '{"scheme":"https"}'},
            {**public, "Host": "receiver:8080"},
            {**public, "Host": "ercot.tarazevits.io.example.org"},
            {"Host": "ercot.tarazevits.io"},
        ):
            headers, _ = self.request("/api/v2/tile-catalog", forwarded=forwarded)
            self.assertNotIn("Location", headers)

    def test_versioned_and_mutable_assets(self):
        (self.root / "assets").mkdir()
        path = "/assets/app-A1b2c3d4.js"
        (self.root / path[1:]).write_bytes(b"/* release */")
        headers, data = self.request(path)
        self.assertIn("immutable", headers["Cache-Control"])
        self.assertEqual(headers["ETag"], '"' + hashlib.sha256(data).hexdigest() + '"')
        head, _ = self.request(path, method="HEAD")
        self.assertEqual(head, headers)
        repeat, _ = self.request(path, 304, '"old", W/' + headers["ETag"])
        self.assertEqual(repeat["ETag"], headers["ETag"])
        self.assertEqual(repeat["Cache-Control"], headers["Cache-Control"])
        mutable = self.root / "assets/app.js"
        mutable.write_text("v1")
        before, _ = self.request("/assets/app.js")
        self.assertEqual(before["Cache-Control"], "no-cache")
        mutable.write_text("v2")
        after, _ = self.request("/assets/app.js", condition=before["ETag"])
        self.assertNotEqual(before["ETag"], after["ETag"])
        for missing, status in [("/assets/missing-ABcd1234.js", 404), ("/assets/../../x.js", 403)]:
            headers, _ = self.request(missing, status, "*")
            self.assertEqual(headers["Cache-Control"], "no-store")

    def test_precompressed_javascript_and_variant_validation(self):
        (self.root / "assets").mkdir()
        path = "/assets/app-ABcd1234.js"
        js = self.root / path[1:]
        js.write_bytes(b"console.log(1);" * 400)
        compressed = gzip.compress(js.read_bytes())
        js.with_suffix(".js.gz").write_bytes(compressed)
        accept = {"Accept-Encoding": "br, gzip, zstd"}
        raw, body = self.request(path, forwarded={"Accept-Encoding": "*, gzip;q=0"})
        self.assertNotIn("Content-Encoding", raw)
        self.assertEqual(raw["Vary"], "Accept-Encoding")
        headers, data = self.request(path, condition=raw["ETag"], forwarded=accept)
        self.assertEqual(gzip.decompress(data), body)
        self.assertEqual(headers["Content-Encoding"], "gzip")
        self.assertNotEqual(raw["ETag"], headers["ETag"])
        head, _ = self.request(path, method="HEAD", forwarded=accept)
        self.assertEqual(head["Content-Length"], str(len(compressed)))
        conditional, _ = self.request(path, 304, headers["ETag"], forwarded=accept)
        self.assertEqual(conditional["Vary"], "Accept-Encoding")
        identity, plain = self.request(path, condition=headers["ETag"])
        self.assertEqual(plain, body)
        self.assertEqual(identity["ETag"], raw["ETag"])

    def test_share_refresh_and_no_negative_caching(self):
        (self.root / "social-catalog.json").write_text(json.dumps({
            "views": {"overview": {"label": "Grid", "description": "Texas"}}, "charts": {},
        }))
        with patch.object(server.social, "view_card", return_value=b"png-one") as image:
            path = "/share/cards/overview.png"
            headers, _ = self.request(path)
            self.assertEqual(headers["Cache-Control"], "no-cache")
            self.assertIn("max-age=60", headers["CDN-Cache-Control"])
            head, _ = self.request(path, 304, headers["ETag"], method="HEAD")
            self.assertEqual(head["CDN-Cache-Control"], headers["CDN-Cache-Control"])
            image.return_value = b"png-two"
            changed, _ = self.request(path, condition=headers["ETag"])
            self.assertNotEqual(headers["ETag"], changed["ETag"])
        missing, _ = self.request("/share/cards/missing.png", 404, "*")
        self.assertEqual(missing["CDN-Cache-Control"], "no-store")
        self.assertNotIn("ETag", missing)

    def test_live_and_emergency(self):
        for path in ("/api/v1/source-health", "/api/v1/overview", "/api/latest?metric=ercot.pricing"):
            headers, _ = self.request(path)
            self.assertIn("no-cache", headers["Cache-Control"])
            self.assertEqual(headers["CDN-Cache-Control"], "no-store")
            repeat, _ = self.request(path, 304, headers["ETag"])
            self.assertEqual(repeat["Cache-Control"], headers["Cache-Control"])
        for path in ("/api/v1/events?active=1&limit=500", "/healthz"):
            headers, body = self.request(path, condition="*")
            self.assertTrue(body)
            self.assertNotIn("ETag", headers)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertEqual(headers["CDN-Cache-Control"], "no-store")
        with patch.object(server, "now_ts", return_value=200000):
            for end in (1000, 190000, 200005):
                policy = server.historical_cache_policy(end)[2]
                self.assertIn("must-revalidate", policy)
                self.assertNotIn("immutable", policy)
                self.assertNotIn("stale-", policy)

    def test_api_validators_and_cors(self):
        url = "/api/v1/source-health"
        headers, _ = self.request(url, status=204, method="OPTIONS")
        self.assertIn("If-None-Match", headers["Access-Control-Allow-Headers"])
        self.assertIn("HEAD", headers["Access-Control-Allow-Methods"])
        headers, _ = self.request(url)
        repeat, _ = self.request(url, 304, condition=headers["ETag"], method="HEAD")
        self.assertEqual(repeat["Access-Control-Allow-Origin"], "https://example.test")
        self.assertEqual(repeat["Vary"], "Origin")
        with patch.object(server, "ALLOWED_ORIGINS", set()):
            blocked, _ = self.request(url, 304, condition=headers["ETag"])
            self.assertNotIn("Access-Control-Allow-Origin", blocked)
            self.assertEqual(blocked["Vary"], "Origin")

    def test_history_correction_and_revalidation(self):
        def write(value):
            result = server.ingest_metrics(self.db, [{
                "metric_name": "ercot_ancillary.prc",
                "tags": ["group:ercotWidePhysicalResponsiveCapabilityGroup"],
                "points": [dict(timestamp=90000, value=value, dedupe_key="prc")],
            }], current_ts=100000)
            self.app.cache.invalidate_changes(result["changes"])

        write(91)
        url = "/api/v2/history/reserves.prc/1d.86400.15m"
        first, _ = self.request(url, 302)
        resource = first["Location"]
        headers, compressed = self.request(resource)
        head, _ = self.request(resource, method="HEAD")
        self.assertEqual(headers, head)
        digest = hashlib.sha256(gzip.decompress(compressed)).hexdigest()
        tag = '"' + digest + '"'
        self.assertEqual(first["ETag"], tag)
        self.assertEqual(headers["ETag"], tag)
        self.assertIn("immutable", headers["Cache-Control"])
        self.assertEqual(first["Cache-Control"], "no-store")
        for path in (url, resource):
            verified, _ = self.request(path, 304, "W/" + tag)
            self.assertEqual(verified["ETag"], tag)
            self.assertNotIn("Location", verified)
            self.assertEqual(verified["Access-Control-Expose-Headers"], "ETag")
        write(92)
        changed, _ = self.request(url, 302, tag)
        self.assertNotEqual(changed["Location"], resource)
        self.assertNotEqual(changed["ETag"], tag)
        conflict, _ = self.request(resource, 409, tag)
        self.assertEqual(conflict["Cache-Control"], "no-store")
