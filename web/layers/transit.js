// Calgary Transit buses and CTrains from server.py (/api/transit).
import { escapeHtml } from '../lib.js';

const API = '/api/transit';
const POLL_MS = 15 * 1000;
const LABEL_ZOOM = 14;
const BUS_COLOR = '#ffd43b';
const LINE_COLORS = { 201: '#ff3b3b', 202: '#3b8bff' }; // Red Line, Blue Line

export const meta = {
  id: 'transit',
  label: 'Transit',
  color: BUS_COLOR,
  staleMs: 2 * 60 * 1000,
  icon: `<svg viewBox="0 0 16 16" width="16" height="16"><rect x="3" y="1.5" width="10" height="11" rx="2" fill="currentColor"/><rect x="4.5" y="3.5" width="7" height="4" rx=".8" fill="#0b0f14"/><circle cx="5.5" cy="10" r="1" fill="#0b0f14"/><circle cx="10.5" cy="10" r="1" fill="#0b0f14"/><rect x="4" y="12.5" width="2" height="2" fill="currentColor"/><rect x="10" y="12.5" width="2" height="2" fill="currentColor"/></svg>`,
};

const colorOf = v => (v.kind === 'train' ? LINE_COLORS[v.route] || '#ff3b3b' : BUS_COLOR);

function icon(v) {
  const arrow = v.bearing == null ? '' : `<span class="veh-arrow" style="transform:rotate(${v.bearing}deg)"></span>`;
  return L.divIcon({
    className: '',
    iconSize: [16, 16],
    iconAnchor: [8, 8],
    html: `<div class="veh ${v.kind}" style="--c:${colorOf(v)}">${arrow}<span class="veh-dot"></span>${v.route ? `<span class="veh-label">${escapeHtml(v.route)}</span>` : ''}</div>`,
  });
}

function popupHtml(v) {
  const title = v.kind === 'train' ? (v.name || 'CTrain').split(' - ')[0] : `Route ${v.route ?? '?'}`;
  return `<div class="pop-type" style="color:${colorOf(v)}">${v.kind === 'train' ? 'CTrain' : 'Bus'}</div>
    <div class="pop-where">${escapeHtml(title)}</div>
    ${v.name && v.kind !== 'train' ? `<div>${escapeHtml(v.name)}</div>` : ''}
    ${v.headsign ? `<div>To ${escapeHtml(v.headsign)}</div>` : ''}
    <div class="pop-meta">Vehicle ${escapeHtml(v.id)} · position ${v.age} s old</div>`;
}

export const initialState = () => ({ buses: 0, trains: 0, showBus: true, showTrain: true });

export function create(map, state) {
  const layer = L.layerGroup();
  const markers = new Map(); // vehicle id -> marker
  let vehicles = [];
  let timer = null;
  let active = false;

  const onZoom = () => map.getContainer().classList.toggle('transit-labels', map.getZoom() >= LABEL_ZOOM);

  async function load() {
    try {
      const res = await fetch(API);
      if (!res.ok) throw new Error(`Transit API returned ${res.status}`);
      const data = await res.json();
      if (!active) return; // switched off while fetching
      vehicles = data.vehicles;
      const trains = vehicles.filter(v => v.kind === 'train').length;
      Object.assign(state, {
        status: vehicles.length ? 'live' : 'empty',
        trains,
        buses: vehicles.length - trains,
        updatedAt: data.feedTime ? data.feedTime * 1000 : null, // when the City published the feed
      });
    } catch {
      if (!active) return;
      vehicles = [];
      Object.assign(state, { status: 'offline', buses: 0, trains: 0 });
    }
    render();
  }

  function render() {
    const list = vehicles.filter(v => (v.kind === 'train' ? state.showTrain : state.showBus));
    state.count = list.length;
    const seen = new Set();
    for (const v of list) {
      seen.add(v.id);
      const look = `${v.kind}|${v.route}|${v.bearing}`;
      const m = markers.get(v.id);
      if (m) {
        m.setLatLng([v.lat, v.lon]).setPopupContent(popupHtml(v));
        if (m.look !== look) m.setIcon(icon(v));
        m.look = look;
      } else {
        const marker = L.marker([v.lat, v.lon], { icon: icon(v), keyboard: false }).bindPopup(popupHtml(v)).addTo(layer);
        marker.look = look;
        markers.set(v.id, marker);
      }
    }
    for (const [id, m] of markers) {
      if (!seen.has(id)) {
        layer.removeLayer(m);
        markers.delete(id);
      }
    }
  }

  Vue.watch(() => [state.showBus, state.showTrain], render);

  return {
    enable() {
      active = true;
      layer.addTo(map);
      map.on('zoomend', onZoom);
      onZoom();
      state.status = 'loading';
      load();
      timer = setInterval(load, POLL_MS);
    },
    disable() {
      active = false;
      clearInterval(timer);
      map.off('zoomend', onZoom);
      map.getContainer().classList.remove('transit-labels');
      layer.clearLayers();
      markers.clear();
      layer.remove();
    },
  };
}
