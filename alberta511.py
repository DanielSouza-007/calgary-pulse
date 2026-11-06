"""Alberta 511 highway events and cameras around Calgary.

Covers the region outside the City's own data: Airdrie, Cochrane, Okotoks and
the highways between them. The 511 API needs a free developer key (register at
https://511.alberta.ca/my511/register, then request a key on
https://511.alberta.ca/developers/doc). Set it in the AB511_KEY environment
variable; without it the layer reports that a key is missing.

The API allows ten calls a minute, so results are cached: events for two
minutes, the camera list for six hours.
"""

import json
import os
import threading
import time
import urllib.request
from urllib.parse import urlencode

API = "https://511.alberta.ca/api/v2/get/"
CAMERA_IMAGE = "https://511.alberta.ca/map/Cctv/{}"
EVENTS_TTL = 120
CAMERAS_TTL = 6 * 3600
ERROR_RETRY = 60  # after a failure, wait this long before asking 511 again

# Calgary plus Airdrie (north), Cochrane (west) and Okotoks (south).
REGION = {"south": 50.60, "north": 51.45, "west": -114.80, "east": -113.55}

EVENT_TYPES = {"accidentsAndIncidents", "closures", "roadwork", "specialEvents", "generalInfo"}

_lock = threading.Lock()
_cache = {
    "event": {"at": 0, "tried": 0, "data": [], "error": None},
    "cameras": {"at": 0, "tried": 0, "data": [], "error": None},
}


class MissingKey(Exception):
    pass


def _key():
    key = os.environ.get("AB511_KEY", "").strip()
    if not key:
        raise MissingKey("AB511_KEY is not set")
    return key


def _get(endpoint, user_agent):
    query = urlencode({"key": _key(), "format": "json"})
    req = urllib.request.Request(f"{API}{endpoint}?{query}", headers={"User-Agent": user_agent})
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.load(res)


def _in_region(lat, lon):
    return (
        isinstance(lat, (int, float)) and isinstance(lon, (int, float))
        and REGION["south"] <= lat <= REGION["north"]
        and REGION["west"] <= lon <= REGION["east"]
    )


def _text(v):
    return " ".join(str(v).split()) if v not in (None, "", "No Data") else None


def _event(e):
    return {
        "id": str(e.get("ID")),
        "lat": e["Latitude"],
        "lon": e["Longitude"],
        "type": e.get("EventType") if e.get("EventType") in EVENT_TYPES else "generalInfo",
        "subtype": _text(e.get("EventSubType")),
        "road": _text(e.get("RoadwayName")),
        "direction": _text(e.get("DirectionOfTravel")),
        "description": _text(e.get("Description")),
        "lanes": _text(e.get("LanesAffected")),
        "severity": _text(e.get("Severity")),
        "fullClosure": bool(e.get("IsFullClosure")),
        "reported": e.get("Reported"),
        "updated": e.get("LastUpdated"),
        "plannedEnd": e.get("PlannedEndDate"),
    }


def _camera(c):
    views = [
        {"id": str(v["Id"]), "url": CAMERA_IMAGE.format(int(v["Id"])), "description": _text(v.get("Description"))}
        for v in c.get("Views") or []
        if v.get("Status") == "Enabled" and str(v.get("Id", "")).isdigit()
    ]
    return {
        "lat": c["Latitude"],
        "lon": c["Longitude"],
        "location": _text(c.get("Location")) or _text(c.get("Roadway")) or "Highway camera",
        "roadway": _text(c.get("Roadway")),
        "direction": _text(c.get("Direction")),
        "views": views,
    }


def _refresh(endpoint, ttl, user_agent, build):
    """Return cached data for endpoint, refetching when it is older than ttl."""
    entry = _cache[endpoint]
    now = time.time()
    wait = ERROR_RETRY if entry["error"] else ttl
    if now - entry["tried"] < wait:
        return entry
    entry["tried"] = now
    try:
        raw = _get(endpoint, user_agent)
        entry.update(at=now, data=[build(r) for r in raw if _in_region(r.get("Latitude"), r.get("Longitude"))], error=None)
    except MissingKey as err:
        entry.update(data=[], error=str(err))
    except Exception as err:  # keep the last good data and report the problem
        entry["error"] = str(err)
        print(f"[511] {endpoint} error: {err}", flush=True)
    return entry


def payload(user_agent):
    with _lock:  # one upstream call at a time, so the rate limit holds
        events = _refresh("event", EVENTS_TTL, user_agent, _event)
        cameras = _refresh("cameras", CAMERAS_TTL, user_agent, _camera)
        return {
            "needsKey": not os.environ.get("AB511_KEY", "").strip(),
            "updatedAt": events["at"] or None,
            "error": events["error"] or cameras["error"],
            "events": events["data"],
            "cameras": [c for c in cameras["data"] if c["views"]],
        }
