"""Transit: schedule join, headings from movement, caching. No network."""
import tempfile
import time
import unittest
import zipfile
from pathlib import Path
from unittest import mock

import transit
from tests.test_gtfs_rt import entity, feed


class TransitTest(unittest.TestCase):
    def setUp(self):
        transit._trips = {}
        transit._last_pos.clear()
        transit._cache.update(at=0, payload=None)

    def build(self, data):
        with mock.patch.object(transit, "_get", return_value=data):
            return transit._build("test")

    def test_schedule_names_routes_and_tells_trains_from_buses(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "gtfs.zip"
            with zipfile.ZipFile(path, "w") as z:
                z.writestr("routes.txt", "route_id,route_short_name,route_long_name,route_type\n"
                                         "R1,201,Red Line,0\nR2,3,Sandstone,3\n")
                z.writestr("trips.txt", "route_id,trip_id,trip_headsign\nR1,T1,Tuscany\nR2,T2,Downtown\nR9,T9,Nowhere\n")
            trips = transit._load_schedule(path, "test")  # the file is fresh, so nothing is downloaded
        self.assertEqual(trips["T1"], ("201", "Red Line", "Tuscany", "train"))
        self.assertEqual(trips["T2"][3], "bus")
        self.assertNotIn("T9", trips)

    def test_vehicle_is_joined_to_its_trip(self):
        transit._trips = {"T1": ("201", "Red Line", "Tuscany", "train")}
        result = self.build(feed(entity(timestamp=int(time.time()) - 20)))
        v = result["vehicles"][0]
        self.assertTrue(result["scheduleLoaded"])
        self.assertEqual((v["route"], v["headsign"], v["kind"]), ("201", "Tuscany", "train"))
        self.assertAlmostEqual(v["age"], 20, delta=2)

    def test_heading_comes_from_movement_and_survives_jitter(self):
        first = self.build(feed(entity(lat=51.0500, lon=-114.07)))
        north = self.build(feed(entity(lat=51.0510, lon=-114.07)))
        jitter = self.build(feed(entity(lat=51.05101, lon=-114.07)))
        self.assertIsNone(first["vehicles"][0]["bearing"])
        self.assertEqual(north["vehicles"][0]["bearing"], 0)
        self.assertEqual(jitter["vehicles"][0]["bearing"], 0)

    def test_payload_is_cached(self):
        with mock.patch.object(transit, "_get", return_value=feed(entity())) as get:
            transit.payload("test")
            transit.payload("test")
        self.assertEqual(get.call_count, 1)
