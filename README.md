# Calgary Pulse

A live map of activity in Calgary and the towns around it (Airdrie, Cochrane, Okotoks): traffic incidents, highway events, helicopters, transit vehicles and traffic cameras, on one full-screen map with a replayable timeline.

![Calgary Pulse: incidents, transit and the layer panel on a dark map of Calgary](docs/screenshots/overview.png)

## Layers

| Layer | Source | Refresh |
|---|---|---|
| Traffic incidents | [City of Calgary Open Data](https://data.calgary.ca/) - Traffic Incidents | 60 s |
| Region highways: incidents, closures, roadwork and highway cameras around Airdrie, Cochrane and Okotoks | [Alberta 511](https://511.alberta.ca/developers/doc) API, via the local server (needs a key, see below) | 2 min |
| Helicopters | [adsb.lol](https://adsb.lol/) ADS-B data, via the local server | 3 min, or 15 s with a free adsb.lol key (see below) |
| Transit (buses, CTrain) | City of Calgary GTFS-Realtime vehicle positions + static GTFS schedule | 15 s |
| Traffic cameras | City of Calgary Open Data - Traffic Cameras | snapshots about once a minute |

Each layer can be switched on and off and shows how old its data is. Incident popups include the nearest traffic camera.

## Features

- Timeline with replay over 6 h, 24 h, 7 d or 30 d of incidents
- Incident type filters
- Spot check: click the map to list incidents within a radius
- Go to buttons for Calgary, Airdrie, Cochrane and Okotoks
- Helicopter positions logged to SQLite on your machine, so flights can be reviewed later
- Live capture times on camera images, with a warning when a camera looks frozen

## Run it yourself, or host a free copy

By default the server only listens on your own machine. [`render.yaml`](render.yaml) describes a free hosted copy on [Render](https://render.com/docs/free): set `HOST=0.0.0.0` and enter your own keys there.

- Keep a hosted copy non-commercial: that is what 511 Alberta's terms allow without written permission.
- Visitors share the server's calls to the data sources, and camera lookups are cached and capped.
- A free Render copy sleeps when unused and takes about a minute to wake. The helicopter log is lost on each restart.

## Run locally

Requires Python 3.10+. No packages to install.

Get the code with Git, or use the green **Code** button on GitHub and pick **Download ZIP**:

```bash
git clone https://github.com/DanielSouza-007/calgary-pulse.git
cd calgary-pulse
```

Then start the server. On macOS and Linux the command may be `python3`.

```bash
python server.py
```

Then open http://127.0.0.1:5173.

On first start it downloads the Calgary Transit schedule (~10 MB) into `data/`.

Set `PORT` to use another port, for example `PORT=5174 python server.py`.

### Setting a key

The examples below are for macOS and Linux. In Windows PowerShell, set the variable first:

```powershell
$env:AB511_KEY = "your-key"
python server.py
```

### adsb.lol key (optional, faster helicopter updates)

The adsb.lol API allows 500 requests a day per IP address without a key. The server therefore asks every 180 seconds by default (480 a day). A free key raises the limit; request one at https://www.adsb.lol/docs/open-data/api. Then:

```bash
ADSB_KEY=your-key python server.py
```

With a key the server asks every 15 seconds. Set `ADSB_POLL_SECONDS` to choose another interval. Mind the daily limit of your key: 7,200 requests a day allows 12 seconds.

### Alberta 511 key (Region highways layer)

Highway events and cameras outside Calgary come from the Alberta 511 API, which needs a free developer key:

1. Create an account at https://511.alberta.ca/my511/register.
2. While signed in, request a developer key on https://511.alberta.ca/developers/doc.
3. Start the server with the key:

```bash
AB511_KEY=your-key python server.py
```

Use your own key. [511 Alberta's terms](https://511.alberta.ca/about/about) allow reuse of its information for personal and non-commercial use; commercial reuse needs written permission. This repository holds no 511 data.

Without a key the rest of the map works and the Region highways layer says a key is needed. The API allows ten calls a minute; the server caches events for two minutes and the camera list for six hours.

## Tests

```bash
python -m unittest discover
```

They use made-up data. No keys, packages or outside network are needed. The page code in `web/` has no tests.

## How it works

- `web/` - the page: Vue 3 and Leaflet loaded from a CDN, no build step. Each tracker is a module in `web/layers/`.
- `server.py` - serves the page and four JSON endpoints: `/api/helicopters`, `/api/transit`, `/api/region`, `/api/camera`. Upstream addresses are fixed in the code, so the server cannot be used as an open proxy.
- `transit.py` - joins realtime vehicle positions to routes from the static schedule and works out headings from movement.
- `alberta511.py` - fetches Alberta 511 events and cameras, keeps those in the area around Calgary, and caches them.
- `gtfs_rt.py` - a small protobuf decoder for GTFS-Realtime vehicle positions, written to avoid third-party dependencies.

## Data and limits

- Incident types come from keyword matching on free-text descriptions, so some are labelled "General".
- Helicopter operators are matched from public registration databases and are not officially confirmed. Aircraft only appear when they broadcast ADS-B.
- Camera images are snapshots, not video.
- Region highways cover Alberta 511 data only: highway incidents, not crashes on town streets. There are no live transit feeds for Airdrie, Cochrane or Okotoks, so the Transit layer is Calgary only. Highway events are live only and hide while replaying the timeline.

Contains information licensed under the [Open Government Licence – City of Calgary](https://data.calgary.ca/stories/s/Open-Calgary-Terms-of-Use/u45n-7awa/). Highway events and cameras from Alberta 511. Map data © OpenStreetMap contributors. Aircraft data from adsb.lol (ODbL).

## How it was built

- Written with an AI coding agent (Claude Code). The author decided the scope and each layer, one step at a time, and reviewed the result.
- No packages to install: the server is the Python standard library, the page is Vue 3 and Leaflet from a CDN.
- This is a personal learning project. It is not affiliated with the City of Calgary, Alberta 511 or any operator shown on the map.

## Licence

Code: MIT, see [LICENSE](LICENSE). Data and map tiles keep the licences named above.
