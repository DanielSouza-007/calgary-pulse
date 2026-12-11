"""The GTFS-Realtime decoder, fed hand-built protobuf bytes."""
import struct
import unittest

import gtfs_rt


def varint(n):
    out = bytearray()
    while True:
        byte, n = n & 0x7F, n >> 7
        out.append(byte | (0x80 if n else 0))
        if not n:
            return bytes(out)


def number(field, value):
    return varint(field << 3) + varint(value)


def block(field, data):
    return varint(field << 3 | 2) + varint(len(data)) + data


def float32(field, value):
    return varint(field << 3 | 5) + struct.pack("<f", value)


def feed(*entities, timestamp=1_700_000_000):
    return block(1, number(3, timestamp)) + b"".join(block(2, e) for e in entities)


def entity(vehicle_id="8001", trip_id="T1", lat=51.05, lon=-114.07, timestamp=None, position=True):
    body = block(1, block(1, trip_id.encode()))
    if position:
        body += block(2, float32(1, lat) + float32(2, lon))
    if timestamp:
        body += number(5, timestamp)
    body += block(8, block(1, vehicle_id.encode()))
    return block(1, b"e1") + block(4, body)


class ParseTest(unittest.TestCase):
    def test_reads_time_position_and_ids(self):
        ts, vehicles = gtfs_rt.parse_vehicle_positions(feed(entity(timestamp=1_699_999_990)))
        self.assertEqual(ts, 1_700_000_000)
        v = vehicles[0]
        self.assertEqual((v["vehicle"]["id"], v["trip"]["trip_id"], v["timestamp"]), ("8001", "T1", 1_699_999_990))
        self.assertAlmostEqual(v["position"]["lat"], 51.05, places=4)
        self.assertAlmostEqual(v["position"]["lon"], -114.07, places=4)

    def test_skips_a_vehicle_with_no_position(self):
        _, vehicles = gtfs_rt.parse_vehicle_positions(feed(entity(position=False), entity("8002")))
        self.assertEqual([v["vehicle"]["id"] for v in vehicles], ["8002"])

    def test_ignores_fields_it_does_not_know(self):
        _, vehicles = gtfs_rt.parse_vehicle_positions(feed(entity() + number(99, 5)))
        self.assertEqual(len(vehicles), 1)

    def test_rejects_an_unknown_wire_type(self):
        with self.assertRaises(ValueError):
            gtfs_rt.parse_vehicle_positions(varint(1 << 3 | 3))
