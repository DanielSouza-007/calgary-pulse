"""Calgary Transit live vehicles.

The realtime feed (GTFS-RT, refreshed every 30 s) only carries trip IDs and
positions. Route numbers and headsigns come from the static schedule (GTFS
zip, ~10 MB), downloaded once a day. Headings are not in the feed, so they
are computed from each vehicle's movement between fetches.
"""

import csv
import io
import math
import threading
import time
import urllib.request
import zipfile

import gtfs_rt

VEHICLES_URL = "https://data.calgary.ca/download/am7c-qe3u/application%2Foctet-stream"
SCHEDULE_URL = "https://data.calgary.ca/download/npk7-z3bj/application%2Fzip"
SCHEDULE_MAX_AGE = 24 * 3600
CACHE_SECONDS = 15
MIN_MOVE_M = 15  # ignore GPS jitter when computing headings

_lock = threading.Lock()
_fetch_lock = threading.Lock()
_trips = {}         # trip_id -> (route, route_name, headsign, kind)
_last_pos = {}       # vehicle_id -> (lat, lon, bearing)
_cache = {"at": 0, "payload": None}


def _get(url, user_agent, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": user_agent})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        return res.read()


def _load_schedule(path, user_agent):
    if not path.exists() or time.time() - path.stat().st_mtime > SCHEDULE_MAX_AGE:
        tmp = path.with_suffix(".tmp")
        try:
            tmp.write_bytes(_get(SCHEDULE_URL, user_agent, timeout=180))
            tmp.replace(path)
        except Exception as err:
            tmp.unlink(missing_ok=True)
            if not path.exists():
                raise
            print(f"[transit] schedule refresh failed, using the old copy: {err}", flush=True)
    with zipfile.ZipFile(path) as z:
        read = lambda name: csv.DictReader(io.TextIOWrapper(z.open(name), "utf-8-sig"))
        routes = {r["route_id"]: r for r in read("routes.txt")}
        trips = {}
        for t in read("trips.txt"):
            r = routes.get(t["route_id"])
            if r:
                kind = "train" if r["route_type"] == "0" else "bus"
                trips[t["trip_id"]] = (r["route_short_name"], r["route_long_name"], t["trip_headsign"], kind)
    return trips


def schedule_forever(path, user_agent):
    """Background thread: keep the trip lookup fresh."""
    global _trips
    while True:
        try:
            trips = _load_schedule(path, user_agent)
            with _lock:
                _trips = trips
            print(f"[transit] schedule loaded: {len(trips)} trips", flush=True)
            # Retry sooner if the refresh failed and the file on disk is still old.
            age = time.time() - path.stat().st_mtime
            time.sleep(SCHEDULE_MAX_AGE - age if age < SCHEDULE_MAX_AGE else 3600)
        except Exception as err:
            print(f"[transit] schedule error: {err}", flush=True)
            time.sleep(300)


def _bearing(lat1, lon1, lat2, lon2):
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


def _distance_m(lat1, lon1, lat2, lon2):
    dy = (lat2 - lat1) * 111_320
    dx = (lon2 - lon1) * 111_320 * math.cos(math.radians(lat1))
    return math.hypot(dx, dy)


def payload(user_agent):
    """Current vehicles, cached for CACHE_SECONDS so page reloads do not hit the City."""
    with _fetch_lock:  # one upstream fetch at a time; also guards _last_pos
        if _cache["payload"] and time.time() - _cache["at"] < CACHE_SECONDS:
            return _cache["payload"]
        result = _build(user_agent)
        _cache.update(at=time.time(), payload=result)
        return result


def _build(user_agent):
    with _lock:
        trips = _trips
    feed_ts, raw = gtfs_rt.parse_vehicle_positions(_get(VEHICLES_URL, user_agent, timeout=30))
    now = time.time()
    vehicles = []
    for v in raw:
        pos = v["position"]
        vid = v.get("vehicle", {}).get("id") or v.get("trip", {}).get("trip_id")
        if not vid:
            continue
        lat, lon = pos["lat"], pos["lon"]
        bearing = pos.get("bearing")
        prev = _last_pos.get(vid)
        if bearing is None and prev:
            moved = _distance_m(prev[0], prev[1], lat, lon) >= MIN_MOVE_M
            bearing = _bearing(prev[0], prev[1], lat, lon) if moved else prev[2]
        if not prev or _distance_m(prev[0], prev[1], lat, lon) >= MIN_MOVE_M or bearing != prev[2]:
            _last_pos[vid] = (lat, lon, bearing)

        route, name, headsign, kind = trips.get(v.get("trip", {}).get("trip_id"), (None, None, None, "bus"))
        vehicles.append({
            "id": vid,
            "lat": round(lat, 6),
            "lon": round(lon, 6),
            "bearing": None if bearing is None else round(bearing),
            "route": route,
            "name": name,
            "headsign": headsign,
            "kind": kind,
            "age": max(0, round(now - v.get("timestamp", now))),
        })

    return {"feedTime": feed_ts, "scheduleLoaded": bool(trips), "vehicles": vehicles}
