"""Minimal GTFS-Realtime decoder for VehiclePosition feeds.

Reads just the fields the map needs, straight from the protobuf wire format,
so the server has no third-party dependencies. Field numbers follow
https://gtfs.org/realtime/reference/ (gtfs-realtime.proto).
"""

import struct


def _varint(buf, i):
    result = shift = 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not b & 0x80:
            return result, i
        shift += 7


def _fields(buf):
    """Yield (field_number, value) for one message. Length-delimited values are bytes."""
    i, end = 0, len(buf)
    while i < end:
        key, i = _varint(buf, i)
        num, wire = key >> 3, key & 7
        if wire == 0:
            val, i = _varint(buf, i)
        elif wire == 1:
            val, i = buf[i:i + 8], i + 8
        elif wire == 2:
            n, i = _varint(buf, i)
            val, i = buf[i:i + n], i + n
        elif wire == 5:
            val, i = buf[i:i + 4], i + 4
        else:
            raise ValueError(f"unsupported wire type {wire}")
        yield num, val


def _float(b):
    return struct.unpack("<f", b)[0]


def _message(buf, spec):
    """Decode the fields named in spec: {field_number: (name, kind)}."""
    out = {}
    for num, val in _fields(buf):
        if num in spec:
            name, kind = spec[num]
            out[name] = kind(val)
    return out


_str = lambda b: b.decode("utf-8", "replace")
_POSITION = {1: ("lat", _float), 2: ("lon", _float), 3: ("bearing", _float), 5: ("speed", _float)}
_TRIP = {1: ("trip_id", _str), 5: ("route_id", _str), 6: ("direction_id", int)}
_VEHICLE_DESC = {1: ("id", _str), 2: ("label", _str)}
_VEHICLE = {
    1: ("trip", lambda b: _message(b, _TRIP)),
    2: ("position", lambda b: _message(b, _POSITION)),
    5: ("timestamp", int),
    7: ("stop_id", _str),
    8: ("vehicle", lambda b: _message(b, _VEHICLE_DESC)),
}
_ENTITY = {1: ("id", _str), 4: ("vehicle", lambda b: _message(b, _VEHICLE))}
_HEADER = {3: ("timestamp", int)}


def parse_vehicle_positions(data):
    """Return (feed_timestamp, [vehicle dicts]) from a VehiclePosition feed."""
    feed_ts, vehicles = None, []
    for num, val in _fields(data):
        if num == 1:
            feed_ts = _message(val, _HEADER).get("timestamp")
        elif num == 2:
            v = _message(val, _ENTITY).get("vehicle")
            if v and "position" in v:
                vehicles.append(v)
    return feed_ts, vehicles
