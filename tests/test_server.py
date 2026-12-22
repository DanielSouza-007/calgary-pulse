"""Server: helicopter rules, the position log and the HTTP endpoints. No outside network."""
import http.client
import json
import tempfile
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import server


def aircraft(**changes):
    return dict({"hex": "ABC123", "category": "A7", "lat": 51.0, "lon": -114.0}, **changes)


class HelicopterTest(unittest.TestCase):
    def test_what_counts_as_a_helicopter(self):
        self.assertTrue(server.is_helicopter(aircraft()))
        self.assertTrue(server.is_helicopter(aircraft(category="A1", t="R44")))
        self.assertFalse(server.is_helicopter(aircraft(category="A3", t="B738")))

    def test_operator_from_register_or_callsign(self):
        self.assertEqual(server.classify(aircraft(hex="C01751")), "police")
        self.assertEqual(server.classify(aircraft(flight="STARS7 ")), "stars")
        self.assertEqual(server.classify(aircraft()), "other")

    def test_normalize_handles_ground_and_age(self):
        out = server.normalize(aircraft(alt_baro="ground", seen_pos=5), now=1000)
        self.assertEqual((out["alt"], out["ground"], out["ts"], out["hex"]), (0, True, 995, "abc123"))


class LogTest(unittest.TestCase):
    def test_payload_has_the_trail_and_drops_stale_aircraft(self):
        now = time.time()
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(server, "DB_PATH", Path(folder) / "h.db"):
            db = server.connect()
            db.executescript(server.SCHEMA)
            live = server.normalize(aircraft(hex="c01751"), now)
            db.execute("INSERT INTO positions VALUES (:ts, :hex, :reg, :type, :flight, :operator,"
                       " :lat, :lon, :alt, :ground, :gs, :track)", live)
            db.commit()
            db.close()
            old = dict(live, hex="old000", ts=now - 600)
            with mock.patch.dict(server.state, {"aircraft": [live, old]}):
                result = server.helicopter_payload()
        self.assertEqual([a["hex"] for a in result["aircraft"]], ["c01751"])
        self.assertEqual(result["aircraft"][0]["trail"], [[51.0, -114.0]])
        self.assertEqual(result["log"]["positions"], 1)


class HttpTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)  # port 0: any free port
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def get(self, path):
        conn = http.client.HTTPConnection(*self.httpd.server_address, timeout=5)
        self.addCleanup(conn.close)
        with mock.patch.object(server.Handler, "log_message"):
            conn.request("GET", path)
            res = conn.getresponse()
            return res.status, res.read()

    def test_serves_the_page(self):
        status, body = self.get("/")
        self.assertEqual(status, 200)
        self.assertIn(b"<html", body.lower())

    def test_browsers_check_for_a_newer_page(self):
        # Without this rule a returning visitor keeps the old page for about a day after an update.
        for path in ("/", "/app.js", "/styles.css"):
            conn = http.client.HTTPConnection("127.0.0.1", self.httpd.server_port, timeout=5)
            with mock.patch.object(server.Handler, "log_message"):
                conn.request("GET", path)
                first = conn.getresponse()
                first.read()
                self.assertEqual(first.getheader("Cache-Control"), "no-cache", path)
                conn.request("GET", path, headers={"If-Modified-Since": first.getheader("Last-Modified")})
                again = conn.getresponse()
                again.read()
            conn.close()
            self.assertEqual(again.status, 304, path)  # unchanged files are not sent again

    def test_camera_id_cannot_point_anywhere_else(self):
        for bad in ("../etc", "http://example.com", "loc1/..", "511:abc", ""):
            with mock.patch("urllib.request.urlopen") as urlopen:
                status, _ = self.get(f"/api/camera?id={bad}")
            self.assertEqual(status, 400, bad)
            urlopen.assert_not_called()

    def test_upstream_failure_becomes_502(self):
        with mock.patch.object(server.transit, "payload", side_effect=OSError("down")):
            status, body = self.get("/api/transit")
        self.assertEqual((status, json.loads(body)), (502, {"error": "down"}))


class HostingTest(unittest.TestCase):
    def setUp(self):
        server._camera_cache.clear()
        server._camera_calls.clear()

    def head(self):
        response = mock.MagicMock()
        response.__enter__.return_value.headers = {"Last-Modified": "Thu, 10 Dec 2026 20:00:00 GMT"}
        return mock.patch("urllib.request.urlopen", return_value=response)

    def test_listens_only_on_this_computer_unless_told(self):
        self.assertEqual(server.listen_host({}), "127.0.0.1")
        self.assertEqual(server.listen_host({"HOST": "0.0.0.0"}), "0.0.0.0")

    def test_many_visitors_share_one_camera_lookup(self):
        with self.head() as urlopen:
            first = server.camera_payload("id=loc65")
            second = server.camera_payload("id=loc65")
        self.assertEqual(first, second)
        self.assertEqual(urlopen.call_count, 1)

    def test_camera_lookups_are_capped_per_minute(self):
        with self.head() as urlopen:
            for n in range(server.CAMERA_CALLS_PER_MINUTE):
                server.camera_payload(f"id=loc{n}")
            with self.assertRaises(RuntimeError):
                server.camera_payload("id=loc9999")
        self.assertEqual(urlopen.call_count, server.CAMERA_CALLS_PER_MINUTE)
