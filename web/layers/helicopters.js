// Helicopters from server.py (/api/helicopters), which proxies and logs adsb.lol.
// Live only: hidden while the timeline is scrubbed into the past.
import { escapeHtml } from '../lib.js';

const API = '/api/helicopters';
const POLL_MS = 10 * 1000;

export const HELI_OPS = {
  police: { label: 'Police', color: '#5aa9ff' },
  stars: { label: 'STARS', color: '#ff4d8d' },
  other: { label: 'Other', color: '#e6edf3' },
};

// Top-down helicopter; the dashed ring spins as the rotor.
const HELI_SVG = `<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
  <circle class="rotor" cx="16" cy="13" r="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="5 4" stroke-opacity=".7"/>
  <ellipse cx="16" cy="13" rx="4" ry="5.5" fill="currentColor"/>
  <rect x="15.2" y="17" width="1.6" height="11" rx=".8" fill="currentColor"/>
  <rect x="12.5" y="26.5" width="7" height="1.6" rx=".8" fill="currentColor"/>
</svg>`;

export const meta = {
  id: 'helicopters',
  label: 'Helicopters',
  color: '#ff4d8d',
  staleMs: 5 * 60 * 1000, // the server polls every 180 s without an adsb.lol key
  icon: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="6.5" r="5.5" fill="none" stroke="currentColor" stroke-dasharray="3 2"/><ellipse cx="8" cy="6.5" rx="2" ry="2.8" fill="currentColor"/><rect x="7.4" y="9" width="1.2" height="6" fill="currentColor"/></svg>`,
};

export const heliName = a => a.reg || a.flight || a.hex.toUpperCase();
export const heliAlt = a => (a.ground ? 'On ground' : a.alt == null ? 'Altitude unknown' : `${a.alt.toLocaleString()} ft`);

function popupHtml(a) {
  const op = HELI_OPS[a.operator];
  const sub = [a.type, a.flight].filter(Boolean).join(' · ');
  return `<div class="pop-type" style="color:${op.color}">${op.label} helicopter</div>
    <div class="pop-where">${escapeHtml(heliName(a))}</div>
    ${sub ? `<div>${escapeHtml(sub)}</div>` : ''}
    <div class="pop-meta">${heliAlt(a)} · ${Math.round(a.gs || 0)} kt · position ${Math.round(a.age)} s old</div>`;
}

function icon(a) {
  return L.divIcon({
    className: '',
    iconSize: [32, 32],
    iconAnchor: [16, 13],
    html: `<div class="heli${a.ground ? ' ground' : ''}" style="color:${HELI_OPS[a.operator].color};transform:rotate(${a.track || 0}deg)">${HELI_SVG}</div>`,
  });
}

export const initialState = () => ({ aircraft: [], lastSeen: [], log: null, live: true });

export function create(map, state) {
  const layer = L.layerGroup();
  const markers = new Map(); // hex -> { marker, trail }
  let timer = null;
  let active = false;
  let live = true;
  let aircraft = [];

  async function load() {
    try {
      const res = await fetch(API);
      if (!res.ok) throw new Error(`Helicopter API returned ${res.status}`);
      const data = await res.json();
      if (!active) return; // switched off while fetching
      aircraft = data.aircraft;
      // Server times are in seconds.
      Object.assign(state, {
        status: data.error ? 'error' : live ? (aircraft.length ? 'live' : 'empty') : 'paused',
        count: aircraft.length,
        updatedAt: data.updatedAt ? data.updatedAt * 1000 : null,
        aircraft: Vue.markRaw(aircraft),
        lastSeen: data.lastSeen.map(s => ({ ...s, ts: s.ts * 1000 })),
        log: data.log.since ? { ...data.log, since: data.log.since * 1000 } : null,
      });
    } catch {
      if (!active) return;
      aircraft = [];
      Object.assign(state, { status: 'offline', count: 0, aircraft: [], lastSeen: [], log: null });
    }
    render();
  }

  // Updates markers in place so an open popup survives each refresh.
  function render() {
    const list = live ? aircraft : [];
    const seen = new Set();
    for (const a of list) {
      seen.add(a.hex);
      const existing = markers.get(a.hex);
      if (existing) {
        existing.marker.setLatLng([a.lat, a.lon]).setIcon(icon(a)).setPopupContent(popupHtml(a));
        existing.trail.setLatLngs(a.trail);
      } else {
        const color = HELI_OPS[a.operator].color;
        const trail = L.polyline(a.trail, { color, weight: 2, opacity: 0.55, interactive: false }).addTo(layer);
        const marker = L.marker([a.lat, a.lon], { icon: icon(a), zIndexOffset: 1000 }).bindPopup(popupHtml(a)).addTo(layer);
        markers.set(a.hex, { marker, trail });
      }
    }
    for (const [hex, m] of markers) {
      if (seen.has(hex)) continue;
      layer.removeLayer(m.marker);
      layer.removeLayer(m.trail);
      markers.delete(hex);
    }
  }

  return {
    enable() {
      active = true;
      layer.addTo(map);
      state.status = 'loading';
      load();
      timer = setInterval(load, POLL_MS);
    },
    disable() {
      active = false;
      clearInterval(timer);
      layer.clearLayers();
      markers.clear();
      layer.remove();
    },
    setTime(cursor, isLive) {
      if (isLive === live) return;
      live = isLive;
      state.live = live;
      if (state.status !== 'offline' && state.status !== 'error') {
        state.status = live ? (aircraft.length ? 'live' : 'empty') : 'paused';
      }
      render();
    },
    focus(a) {
      map.flyTo([a.lat, a.lon], 13, { duration: 0.8 });
      map.once('moveend', () => markers.get(a.hex)?.marker.openPopup());
    },
  };
}
