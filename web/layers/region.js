// Alberta 511 highway events and cameras around Calgary (Airdrie, Cochrane, Okotoks),
// from server.py (/api/region). Events are live only; cameras stay up while replaying.
import { escapeHtml, fullFmt, agoText } from '../lib.js';
import * as cameras from './cameras.js';

const API = '/api/region';
const POLL_MS = 60 * 1000; // the server caches 511 for two minutes
const CAM_COLOR = '#ffb347';
const DUPLICATE_CAM_M = 150; // skip 511 cameras that sit on top of a City camera

export const EVENT_TYPES = {
  accidentsAndIncidents: { label: 'Incident', color: '#ff5a6e' },
  closures: { label: 'Closure', color: '#ff8c42' },
  roadwork: { label: 'Roadwork', color: '#f9e04b' },
  specialEvents: { label: 'Special event', color: '#c77dff' },
  generalInfo: { label: 'Info', color: '#8d99ae' },
};

export const meta = {
  id: 'region',
  label: 'Region highways',
  color: '#ff8c42',
  staleMs: 5 * 60 * 1000,
  icon: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M6 1.5h4l3 13H3Z" fill="currentColor"/><rect x="7.4" y="3" width="1.2" height="2.2" fill="#0b0f14"/><rect x="7.4" y="7" width="1.2" height="2.2" fill="#0b0f14"/><rect x="7.4" y="11" width="1.2" height="2.2" fill="#0b0f14"/></svg>`,
};

export const eventTitle = e => e.road || EVENT_TYPES[e.type].label;

function eventPopupHtml(e) {
  const t = EVENT_TYPES[e.type];
  const kind = e.subtype ? `${t.label} · ${e.subtype}` : t.label;
  const road = [e.road, e.direction && e.direction !== 'None' ? e.direction : null].filter(Boolean).join(' · ');
  const times = [
    e.reported && `Reported ${fullFmt.format(e.reported * 1000)} · ${agoText(e.reported * 1000)}`,
    e.plannedEnd && `Planned end ${fullFmt.format(e.plannedEnd * 1000)}`,
  ].filter(Boolean);
  return `<div class="pop-type" style="color:${t.color}">${escapeHtml(kind)}${e.fullClosure ? ' · full closure' : ''}</div>
    ${road ? `<div class="pop-where">${escapeHtml(road)}</div>` : ''}
    ${e.description ? `<div>${escapeHtml(e.description)}</div>` : ''}
    ${e.lanes ? `<div class="pop-meta">Lanes: ${escapeHtml(e.lanes)}</div>` : ''}
    ${times.map(s => `<div class="pop-meta">${s}</div>`).join('')}
    <div class="pop-meta">Source: Alberta 511</div>`;
}

function eventIcon(e) {
  return L.divIcon({
    className: '',
    iconSize: [14, 14],
    iconAnchor: [7, 7],
    html: `<span class="ev${e.fullClosure ? ' closed' : ''}" style="--c:${EVENT_TYPES[e.type].color}"></span>`,
  });
}

const CAM_ICON = L.divIcon({ className: '', iconSize: [20, 20], iconAnchor: [10, 10], html: `<div class="cam-ic ab511">${cameras.meta.icon}</div>` });

export const initialState = () => ({ needsKey: false, events: [], cameraCount: 0, live: true });

export function create(map, state) {
  const layer = L.layerGroup();
  const eventLayer = L.layerGroup().addTo(layer);
  const camLayer = L.layerGroup().addTo(layer);
  const eventMarkers = new Map(); // event id -> marker
  let camerasKey = '';
  let timer = null;
  let active = false;
  let live = true;
  let events = [];

  async function load() {
    try {
      await cameras.load().catch(() => {}); // City cameras, used to skip duplicates
      const res = await fetch(API);
      if (!res.ok) throw new Error(`Region API returned ${res.status}`);
      const data = await res.json();
      if (!active) return; // switched off while fetching
      events = data.events.sort((a, b) => (b.reported || 0) - (a.reported || 0));
      const cams = data.cameras.filter(c => !cameras.nearest(c.lat, c.lon, DUPLICATE_CAM_M));
      Object.assign(state, {
        needsKey: data.needsKey,
        status: data.needsKey ? 'nokey' : data.error ? 'error' : live ? (events.length ? 'live' : 'empty') : 'paused',
        count: events.length,
        cameraCount: cams.length,
        updatedAt: data.updatedAt ? data.updatedAt * 1000 : null,
        events: Vue.markRaw(events),
      });
      renderCameras(cams);
    } catch {
      if (!active) return;
      events = [];
      Object.assign(state, { status: 'offline', count: 0, cameraCount: 0, events: [] });
    }
    renderEvents();
  }

  // Updates markers in place so an open popup survives each refresh.
  function renderEvents() {
    const list = live ? events : [];
    const seen = new Set();
    for (const e of list) {
      seen.add(e.id);
      const m = eventMarkers.get(e.id);
      if (m) m.setLatLng([e.lat, e.lon]).setIcon(eventIcon(e)).setPopupContent(eventPopupHtml(e));
      else eventMarkers.set(e.id, L.marker([e.lat, e.lon], { icon: eventIcon(e), keyboard: false, zIndexOffset: 500 }).bindPopup(eventPopupHtml(e), { minWidth: 240, maxWidth: 320 }).addTo(eventLayer));
    }
    for (const [id, m] of eventMarkers) {
      if (seen.has(id)) continue;
      eventLayer.removeLayer(m);
      eventMarkers.delete(id);
    }
  }

  // The camera list changes rarely; rebuild only when it does.
  function renderCameras(cams) {
    const key = cams.map(c => c.views.map(v => v.id).join('+')).join(',');
    if (key === camerasKey) return;
    camerasKey = key;
    camLayer.clearLayers();
    for (const c of cams) {
      const views = c.views.map(v => cameras.register({
        id: `511:${v.id}`,
        url: v.url,
        where: c.location,
        caption: [v.description, 'Alberta 511'].filter(Boolean).join(' · '),
      }));
      const html = () => `<div class="pop-type" style="color:${CAM_COLOR}">Highway camera</div>
        <div class="pop-where">${escapeHtml(c.location)}</div>
        ${views.map(cam => cameras.blockHtml(cam, escapeHtml(cam.caption))).join('')}`;
      L.marker([c.lat, c.lon], { icon: CAM_ICON, keyboard: false }).bindPopup(html, { minWidth: 300, maxWidth: 320 }).addTo(camLayer);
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
      eventLayer.clearLayers();
      eventMarkers.clear();
      camLayer.clearLayers();
      camerasKey = '';
      layer.remove();
    },
    setTime(cursor, isLive) {
      if (isLive === live) return;
      live = isLive;
      state.live = live;
      if (['live', 'empty', 'paused'].includes(state.status)) {
        state.status = live ? (events.length ? 'live' : 'empty') : 'paused';
      }
      renderEvents();
    },
    focus(e) {
      map.flyTo([e.lat, e.lon], 13, { duration: 0.8 });
      map.once('moveend', () => eventMarkers.get(e.id)?.openPopup());
    },
  };
}
