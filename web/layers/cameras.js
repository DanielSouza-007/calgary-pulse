// City of Calgary traffic cameras. Images are JPG snapshots the City replaces about once a minute.
// The camera list is also used by incident popups to show the nearest camera.
// Capture times come from server.py (/api/camera), since the image hosts block cross-origin reads.
// Other layers (region.js) register their own cameras here to get the same live popups.
import { escapeHtml, distanceM, secFmt, ageText } from '../lib.js';

const API = 'https://data.calgary.ca/resource/k7p9-kppz.json?$limit=1000';
const TIME_API = '/api/camera';
const CHECK_MS = 15 * 1000;
const STALE_MS = 5 * 60 * 1000; // older than this, the camera is probably frozen

export const meta = {
  id: 'cameras',
  label: 'Traffic cameras',
  color: '#9bd1ff',
  note: 'Snapshots, about one per minute',
  icon: `<svg viewBox="0 0 16 16" width="16" height="16"><rect x="1.5" y="4" width="10" height="8" rx="1.5" fill="currentColor"/><path d="M11.5 7 L15 5 V11 L11.5 9 Z" fill="currentColor"/></svg>`,
};

let cameras = [];
const byId = new Map();
let loading = null;

export function load() {
  loading ??= fetch(API)
    .then(res => {
      if (!res.ok) throw new Error(`Cameras API returned ${res.status}`);
      return res.json();
    })
    .then(rows => {
      cameras = rows
        .filter(r => r.point && /\/(loc\d+)\.jpg$/.test(r.camera_url?.url || ''))
        .map(r => ({
          id: /\/(loc\d+)\.jpg$/.exec(r.camera_url.url)[1],
          url: r.camera_url.url,
          where: r.camera_location || r.camera_url.description || 'Traffic camera',
          quadrant: r.quadrant || '',
          lat: r.point.coordinates[1],
          lng: r.point.coordinates[0],
        }));
      for (const cam of cameras) byId.set(cam.id, cam);
      return cameras;
    })
    .catch(err => {
      loading = null; // allow a retry next time
      throw err;
    });
  return loading;
}

// Make a camera from another source ({ id, url, where }) work in popups. Returns it.
export function register(cam) {
  byId.set(cam.id, cam);
  return cam;
}

export function nearest(lat, lng, maxM) {
  let best = null;
  for (const cam of cameras) {
    const d = distanceM({ lat, lng }, cam);
    if (d <= maxM && (!best || d < best.dist)) best = { cam, dist: d };
  }
  return best;
}

// The image src is set once the capture time is known (see watchPopups).
export const blockHtml = (cam, caption) => `<div class="pop-cam" data-cam="${escapeHtml(cam.id)}">
    <img alt="Traffic camera at ${escapeHtml(cam.where)}" onerror="this.classList.add('broken')">
    <div class="pop-meta cam-time">Loading snapshot…</div>
    ${caption ? `<div class="pop-meta">${caption}</div>` : ''}
  </div>`;

export function thumbHtml({ cam, dist }) {
  return blockHtml(cam, `Nearest camera · ${escapeHtml(cam.where)} · ${Math.round(dist)} m`);
}

function popupHtml(cam) {
  return `<div class="pop-type" style="color:${meta.color}">Traffic camera</div>
    <div class="pop-where">${escapeHtml(cam.where)}</div>
    ${blockHtml(cam, cam.quadrant ? escapeHtml(cam.quadrant) : '')}`;
}

// Every camera block in an open popup (camera, incident or highway) gets a capture time
// that ticks, and a fresh image whenever a new snapshot is published.
export function watchPopups(map) {
  map.on('popupopen', ({ popup }) => {
    for (const box of popup.getElement()?.querySelectorAll('.pop-cam[data-cam]') ?? []) {
      const cam = byId.get(box.dataset.cam);
      if (cam) watchBlock(popup, box, cam);
    }
  });
}

function watchBlock(popup, box, cam) {
  const img = box.querySelector('img');
  const label = box.querySelector('.cam-time');
  let captured = null;
  let fallback = false;

  const paint = () => {
    if (fallback) {
      label.textContent = 'Snapshot · updates about every minute';
      return;
    }
    if (!captured) return;
    const stale = Date.now() - captured > STALE_MS;
    label.textContent = `${stale ? 'Camera may be frozen · ' : ''}Captured ${secFmt.format(captured)} · ${ageText(captured)}`;
    label.classList.toggle('stale', stale);
  };

  async function check() {
    try {
      const res = await fetch(`${TIME_API}?id=${encodeURIComponent(cam.id)}`);
      if (!res.ok) throw new Error(`Camera time returned ${res.status}`);
      const at = (await res.json()).capturedAt;
      if (!at) throw new Error('No capture time for this camera');
      const t = at * 1000;
      if (t !== captured) {
        captured = t;
        img.src = `${cam.url}?t=${t}`;
      }
      fallback = false;
    } catch {
      // No local server (static hosting) or no capture time: reload on a one-minute schedule instead.
      fallback = true;
      img.src = `${cam.url}?t=${Math.floor(Date.now() / 60000)}`;
    }
    paint();
  }

  check();
  const checkTimer = setInterval(check, CHECK_MS);
  const paintTimer = setInterval(paint, 1000);
  popup.once('remove', () => {
    clearInterval(checkTimer);
    clearInterval(paintTimer);
  });
}

export const initialState = () => ({});

const ICON = L.divIcon({ className: '', iconSize: [20, 20], iconAnchor: [10, 10], html: `<div class="cam-ic">${meta.icon}</div>` });

export function create(map, state) {
  const layer = L.layerGroup();
  let built = false;
  let active = false;

  function build() {
    for (const cam of cameras) {
      L.marker([cam.lat, cam.lng], { icon: ICON, keyboard: false })
        .bindPopup(() => popupHtml(cam), { minWidth: 300, maxWidth: 320 })
        .addTo(layer);
    }
    built = true;
  }

  return {
    async enable() {
      active = true;
      layer.addTo(map);
      state.status = 'loading';
      try {
        await load();
        if (!active) return; // switched off while loading
        if (!built) build();
        Object.assign(state, { status: cameras.length ? 'live' : 'empty', count: cameras.length });
      } catch {
        if (active) state.status = 'offline';
      }
    },
    disable() {
      active = false;
      layer.remove();
    },
  };
}
