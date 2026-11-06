# Calgary Pulse

A live map of activity in Calgary and the towns around it (Airdrie, Cochrane, Okotoks): traffic incidents, highway events, helicopters, transit vehicles and traffic cameras, on one full-screen map with a replayable timeline.

## Layers

| Layer | Source | Refresh |
|---|---|---|
| Traffic incidents | [City of Calgary Open Data](https://data.calgary.ca/) - Traffic Incidents | 60 s |
| Region highways: incidents, closures, roadwork and highway cameras around Airdrie, Cochrane and Okotoks | [Alberta 511](https://511.alberta.ca/developers/doc) API, via the local server (needs a key, see below) | 2 min |
| Helicopters (Police HAWCS, STARS, other) | [adsb.lol](https://adsb.lol/) ADS-B data, via the local server | 10 s |
| Transit (buses, CTrain) | City of Calgary GTFS-Realtime vehicle positions + static GTFS schedule | 15 s |
| Traffic cameras | City of Calgary Open Data - Traffic Cameras | snapshots about once a minute |

Each layer can be switched on and off and shows how old its data is. Incident popups include the nearest traffic camera.

## Features

- Timeline with replay over 6 h, 24 h, 7 d or 30 d of incidents
- Heatmap view and incident type filters
- Spot check: click the map to list incidents within a radius
- Go to buttons for Calgary, Airdrie, Cochrane and Okotoks
- Helicopter positions logged to SQLite, so flights can be reviewed later
- Live capture times on camera images, with a warning when a camera looks frozen

## Run locally

Requires Python 3.10+. No packages to install.

```bash
python server.py
```

Then open http://127.0.0.1:5173.

The server only listens on your own machine. On first start it downloads the Calgary Transit schedule (~10 MB) into `data/`.

Set `PORT` to use another port, for example `PORT=5174 python server.py`.

### Alberta 511 key (Region highways layer)

Highway events and cameras outside Calgary come from the Alberta 511 API, which needs a free developer key:

1. Create an account at https://511.alberta.ca/my511/register.
2. While signed in, request a developer key on https://511.alberta.ca/developers/doc.
3. Start the server with the key:

```bash
AB511_KEY=your-key python server.py
```

Without a key the rest of the map works and the Region highways layer says a key is needed. The API allows ten calls a minute; the server caches events for two minutes and the camera list for six hours.

## How it works

- `web/` - the page: Vue 3 and Leaflet loaded from a CDN, no build step. Each tracker is a module in `web/layers/`.
- `server.py` - serves the page and four JSON endpoints: `/api/helicopters`, `/api/transit`, `/api/region`, `/api/camera`. Upstream addresses are fixed in the code, so the server cannot be used as an open proxy.
- `transit.py` - joins realtime vehicle positions to routes from the static schedule and works out headings from movement.
- `alberta511.py` - fetches Alberta 511 events and cameras, keeps those in the area around Calgary, and caches them.
- `gtfs_rt.py` - a small protobuf decoder for GTFS-Realtime vehicle positions, written to avoid third-party dependencies.

## Data and limits

- Incident types come from keyword matching on free-text descriptions, so some are labelled "General".
- Helicopter IDs for Police and STARS come from public registration databases and are not officially confirmed. Aircraft only appear when they broadcast ADS-B.
- Camera images are snapshots, not video.
- Region highways cover Alberta 511 data only: highway incidents, not crashes on town streets. There are no live transit feeds for Airdrie, Cochrane or Okotoks, so the Transit layer is Calgary only. Highway events are live only and hide while replaying the timeline.

Contains information licensed under the Open Government Licence - City of Calgary. Highway events and cameras from Alberta 511. Map data © OpenStreetMap contributors. Aircraft data from adsb.lol (ODbL).
