"""Alberta 511: region filter, cleaning, caching and errors. No network, no real key."""
import os
import unittest
from unittest import mock

import alberta511

INSIDE = {"ID": 1, "Latitude": 51.29, "Longitude": -114.01, "EventType": "closures",
          "Description": "  Ramp   closed ", "Severity": "No Data", "IsFullClosure": True}
OUTSIDE = {"ID": 2, "Latitude": 53.54, "Longitude": -113.49, "EventType": "roadwork"}
CAMERA = {"Latitude": 51.19, "Longitude": -114.47, "Location": "Hwy 1A", "Views": [
    {"Id": 10, "Status": "Enabled"}, {"Id": 11, "Status": "Disabled"}, {"Id": "x/../y", "Status": "Enabled"}]}


class Alberta511Test(unittest.TestCase):
    def setUp(self):
        for entry in alberta511._cache.values():
            entry.update(at=0, tried=0, data=[], error=None)
        env = mock.patch.dict(os.environ, {"AB511_KEY": "test-key"})
        env.start()
        self.addCleanup(env.stop)

    def fetch(self, events=(INSIDE, OUTSIDE), cameras=(CAMERA,)):
        answers = {"event": list(events), "cameras": list(cameras)}
        return mock.patch.object(alberta511, "_get", side_effect=lambda endpoint, agent: answers[endpoint])

    def test_keeps_only_the_calgary_region(self):
        with self.fetch():
            result = alberta511.payload("test")
        self.assertEqual([e["id"] for e in result["events"]], ["1"])

    def test_cleans_text_and_unknown_types(self):
        event = alberta511._event(dict(INSIDE, EventType="somethingNew"))
        self.assertEqual((event["description"], event["severity"], event["type"]), ("Ramp closed", None, "generalInfo"))

    def test_camera_keeps_only_enabled_numeric_views(self):
        self.assertEqual([v["id"] for v in alberta511._camera(CAMERA)["views"]], ["10"])

    def test_missing_key_is_reported(self):
        with mock.patch.dict(os.environ, {"AB511_KEY": ""}):
            result = alberta511.payload("test")
        self.assertTrue(result["needsKey"])
        self.assertEqual(result["events"], [])

    def test_second_call_uses_the_cache(self):
        with self.fetch() as get:
            alberta511.payload("test")
            alberta511.payload("test")
        self.assertEqual(get.call_count, 2)  # events and cameras, once each

    def test_failure_keeps_the_last_good_data(self):
        with self.fetch():
            alberta511.payload("test")
        for entry in alberta511._cache.values():
            entry["tried"] = 0
        with mock.patch.object(alberta511, "_get", side_effect=OSError("down")), mock.patch("builtins.print"):
            result = alberta511.payload("test")
        self.assertEqual((len(result["events"]), result["error"]), (1, "down"))
