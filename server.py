"""Calgary Pulse local server.

Serves the site in web/ and exposes:
  /api/helicopters  rotorcraft near Calgary (adsb.lol), logged to SQLite
  /api/transit      Calgary Transit live vehicles (City GTFS-RT feed)
  /api/region       Alberta 511 highway events and cameras around Calgary (needs AB511_KEY)
  /api/camera?id=   capture time of one traffic camera image (City or Alberta 511)

Background threads poll adsb.lol and keep the transit schedule fresh. The page
only ever talks to this server: upstream addresses are fixed here and the page
cannot change them.

Run:  python server.py   then open http://127.0.0.1:5173
Standard library only.
"""

import json
import os
import re
import sqlite3
import threading
import time
import urllib.request
from email.utils import parsedate_to_datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import alberta511
import transit



def listen_host(env):
    """This computer only, unless HOST says otherwise (a hosted copy sets 0.0.0.0)."""
    return env.get("HOST") or "127.0.0.1"


HOST = listen_host(os.environ)
PORT = int(os.environ.get("PORT", "5173"))
ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
DB_PATH = ROOT / "data" / "helicopters.db"
SCHEDULE_PATH = ROOT / "data" / "gtfs.zip"

CENTER = (51.0447, -114.0719)
RADIUS_NM = 40
# adsb.lol: 500 requests a day per IP without a key, more with a free key (https://www.adsb.lol/docs/open-data/api).
# Without a key, poll every 180 s (480 a day). With ADSB_KEY, poll every 15 s. ADSB_POLL_SECONDS overrides both.
ADSB_KEY = os.environ.get("ADSB_KEY", "").strip()
POLL_SECONDS = int(os.environ.get("ADSB_POLL_SECONDS") or (15 if ADSB_KEY else 180))
STALE_SECONDS = 60          # drop aircraft with no position update for this long
TRAIL_SECONDS = 15 * 60
UPSTREAM = f"https://api.adsb.lol/v2/point/{CENTER[0]}/{CENTER[1]}/{RADIUS_NM}"
USER_AGENT = "calgary-pulse/0.1 (personal portfolio project)"

# Camera images do not allow cross-origin reads, so the page asks here for capture times.
# Only IDs like "loc65" (City camera) or "511:123" (Alberta 511 camera view) are accepted.
CAMERA_HOST = "https://trafficcam.calgary.ca/"
CAMERA_ID = re.compile(r"^loc\d{1,4}$")
AB511_CAMERA_ID = re.compile(r"^511:(\d{1,7})$")
# Visitors share camera lookups, so a hosted copy cannot be used to flood the camera servers.
CAMERA_CACHE_SECONDS = 30
CAMERA_CALLS_PER_MINUTE = 120
_camera_lock = threading.Lock()
_camera_cache = {}  # id -> (fetched at, payload)
_camera_calls = []  # times of recent upstream calls

# ICAO hex codes from public registration databases. Unverified against Transport Canada.
KNOWN = {
    "c01751": ("police", "C-FIVO"),
    "c006e1": ("police", "C-FCPS"),
    "c06047": ("stars", "C-GKLY"),
    "c01d49": ("stars", "C-FLCI"),
    "c01e69": ("stars", "C-FLNK"),
}
# Fallback for aircraft that do not send the rotorcraft category (A7).
ROTORCRAFT_TYPES = {
    "AS50", "AS55", "AS65", "EC20", "EC30", "EC35", "EC45", "EC55", "EC75", "H160",
    "A109", "A119", "A139", "A169", "B06", "B06T", "B407", "B412", "B429", "B505",
    "R22", "R44", "R66", "S76", "S92", "MD52", "MD60", "H500",
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS positions (
    ts       REAL NOT NULL,
    hex      TEXT NOT NULL,
    reg      TEXT,
    type     TEXT,
    flight   TEXT,
    operator TEXT NOT NULL,
    lat      REAL NOT NULL,
    lon      REAL NOT NULL,
    alt      INTEGER,
    ground   INTEGER NOT NULL,
    gs       REAL,
    track    REAL
);
CREATE INDEX IF NOT EXISTS idx_positions_ts ON positions(ts);
CREATE INDEX IF NOT EXISTS idx_positions_hex_ts ON positions(hex, ts);
"""

state_lock = threading.Lock()
state = {"aircraft": [], "polled_at": None, "ok_at": None, "error": None}


def connect():
    db = sqlite3.connect(DB_PATH, timeout=10)
    db.row_factory = sqlite3.Row
    return db


def is_helicopter(ac):
    return ac.get("category") == "A7" or ac.get("t") in ROTORCRAFT_TYPES or ac["hex"].lower() in KNOWN


def classify(ac):
    hex_ = ac["hex"].lower()
    if hex_ in KNOWN:
        return KNOWN[hex_][0]
    flight = (ac.get("flight") or "").strip().upper()
    if flight.startswith("STARS"):
        return "stars"
    if flight.startswith("HAWC"):
        return "police"
    return "other"


def normalize(ac, now):
    hex_ = ac["hex"].lower()
    alt = ac.get("alt_baro")
    ground = alt == "ground"
    return {
        "hex": hex_,
        "reg": ac.get("r") or KNOWN.get(hex_, (None, None))[1],
        "type": ac.get("t"),
        "flight": (ac.get("flight") or "").strip() or None,
        "operator": classify(ac),
        "lat": ac["lat"],
        "lon": ac["lon"],
        "alt": 0 if ground else alt,
        "ground": ground,
        "gs": ac.get("gs"),
        "track": ac.get("track"),
        "ts": now - ac.get("seen_pos", 0),
    }


def fetch_upstream():
    headers = {"User-Agent": USER_AGENT}
    if ADSB_KEY:
        headers["x-api-key"] = ADSB_KEY
    req = urllib.request.Request(UPSTREAM, headers=headers)
    with urllib.request.urlopen(req, timeout=20) as res:
        return json.load(res).get("ac", [])


def poll_forever():
    db = connect()
    while True:
        now = time.time()
        try:
            helis = [
                normalize(ac, now)
                for ac in fetch_upstream()
                if "lat" in ac and is_helicopter(ac) and ac.get("seen_pos", 0) <= STALE_SECONDS
            ]
            # Only log positions that changed since the previous poll.
            fresh = [h for h in helis if now - h["ts"] <= POLL_SECONDS]
            db.executemany(
                "INSERT INTO positions VALUES (:ts, :hex, :reg, :type, :flight, :operator,"
                " :lat, :lon, :alt, :ground, :gs, :track)",
                fresh,
            )
            db.commit()
            with state_lock:
                state.update(aircraft=helis, polled_at=now, ok_at=now, error=None)
            if fresh:
                print(f"[poll] {len(fresh)} helicopter position(s): "
                      + ", ".join(h["reg"] or h["hex"] for h in fresh), flush=True)
        except Exception as err:  # keep polling through network errors
            with state_lock:
                state.update(polled_at=now, error=str(err))
            print(f"[poll] error: {err}", flush=True)
        time.sleep(POLL_SECONDS)


def helicopter_payload():
    now = time.time()
    with state_lock:
        snap = dict(state)
    db = connect()
    try:
        aircraft = []
        for h in snap["aircraft"]:
            if now - h["ts"] > STALE_SECONDS:
                continue
            trail = db.execute(
                "SELECT lat, lon FROM positions WHERE hex = ? AND ts >= ? ORDER BY ts",
                (h["hex"], now - TRAIL_SECONDS),
            ).fetchall()
            aircraft.append({**h, "age": now - h["ts"], "trail": [list(p) for p in trail]})

        last_seen = [
            dict(r) for r in db.execute(
                "SELECT hex, reg, operator, MAX(ts) AS ts FROM positions"
                " WHERE operator IN ('police', 'stars') GROUP BY hex ORDER BY ts DESC"
            )
        ]
        log = dict(db.execute(
            "SELECT MIN(ts) AS since, COUNT(*) AS positions, COUNT(DISTINCT hex) AS aircraft FROM positions"
        ).fetchone())
    finally:
        db.close()
    return {
        "now": now,
        "polledAt": snap["polled_at"],
        "updatedAt": snap["ok_at"],  # last successful poll
        "error": snap["error"],
        "aircraft": aircraft,
        "lastSeen": last_seen,
        "log": log,
    }


def camera_payload(query):
    cam = parse_qs(query).get("id", [""])[0]
    ab511 = AB511_CAMERA_ID.match(cam)
    if ab511:
        url = alberta511.CAMERA_IMAGE.format(int(ab511.group(1)))
    elif CAMERA_ID.match(cam):
        url = f"{CAMERA_HOST}{cam}.jpg"
    else:
        raise ValueError("invalid camera id")
    now = time.time()
    with _camera_lock:
        hit = _camera_cache.get(cam)
        if hit and now - hit[0] < CAMERA_CACHE_SECONDS:
            return hit[1]
        _camera_calls[:] = [t for t in _camera_calls if now - t < 60]
        if len(_camera_calls) >= CAMERA_CALLS_PER_MINUTE:
            raise RuntimeError("too many camera lookups, try again in a minute")
        _camera_calls.append(now)
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=10) as res:
        modified = res.headers.get("Last-Modified")
    result = {"id": cam, "capturedAt": parsedate_to_datetime(modified).timestamp() if modified else None}
    with _camera_lock:
        if len(_camera_cache) >= 1000:
            _camera_cache.clear()
        _camera_cache[cam] = (now, result)
    return result


class Handler(SimpleHTTPRequestHandler):
    # Windows can map .js to text/plain via the registry, which breaks ES modules.
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_DIR), **kwargs)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/api/helicopters":
            return self.send_json(helicopter_payload)
        if url.path == "/api/transit":
            return self.send_json(lambda: transit.payload(USER_AGENT))
        if url.path == "/api/region":
            return self.send_json(lambda: alberta511.payload(USER_AGENT))
        if url.path == "/api/camera":
            return self.send_json(lambda: camera_payload(url.query))
        super().do_GET()

    def end_headers(self):
        if not getattr(self, "path", "").startswith("/api/"):  # path is unset when the request line was malformed
            self.send_header("Cache-Control", "no-cache")  # browsers ask for a newer page after an update
        super().end_headers()

    def send_json(self, build):
        try:
            status, body = 200, json.dumps(build()).encode()
        except ValueError as err:  # bad input from the page
            status, body = 400, json.dumps({"error": str(err)}).encode()
        except Exception as err:  # upstream down: tell the page, keep serving
            status, body = 502, json.dumps({"error": str(err)}).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        # path is unset when the request line itself was malformed.
        if "/api/" not in getattr(self, "path", ""):  # keep the console readable
            super().log_message(fmt, *args)


def main():
    DB_PATH.parent.mkdir(exist_ok=True)
    db = connect()
    try:
        # WAL lets page requests read the log while the poller writes to it.
        db.execute("PRAGMA journal_mode=WAL")
        db.executescript(SCHEMA)
    finally:
        db.close()
    threading.Thread(target=poll_forever, daemon=True).start()
    threading.Thread(target=transit.schedule_forever, args=(SCHEDULE_PATH, USER_AGENT), daemon=True).start()
    print(f"Calgary Pulse on http://{HOST}:{PORT}  (logging to {DB_PATH.relative_to(ROOT)})", flush=True)
    if not os.environ.get("AB511_KEY"):
        print("[511] AB511_KEY not set: the Region layer (Airdrie, Cochrane, Okotoks) stays empty", flush=True)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
