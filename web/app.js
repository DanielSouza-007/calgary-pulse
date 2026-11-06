import { timeFmt, dayFmt, fullFmt, hourFmt, escapeHtml, distanceM, agoText, ageText } from './lib.js';
import * as helicopters from './layers/helicopters.js';
import * as transit from './layers/transit.js';
import * as cameras from './layers/cameras.js';
import * as region from './layers/region.js';

const { createApp, ref, shallowRef, reactive, computed, watch, onMounted } = Vue;

const API = 'https://data.calgary.ca/resource/35ra-9556.json';
const CENTER = [51.0447, -114.0719];
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const REFRESH_MS = 60 * 1000;
const CAMERA_LINK_M = 800; // incident popups show a camera within this distance

const RANGES = [
  { key: '6h', label: '6 h', hours: 6, bucketMin: 15 },
  { key: '24h', label: '24 h', hours: 24, bucketMin: 60 },
  { key: '7d', label: '7 d', hours: 168, bucketMin: 360 },
  { key: '30d', label: '30 d', hours: 720, bucketMin: 1440 },
];
const MAX_HOURS = Math.max(...RANGES.map(r => r.hours));

// Map shortcuts. Helicopters already cover all of these (40 nm around downtown).
const TOWNS = [
  { key: 'calgary', label: 'Calgary', center: CENTER, zoom: 11 },
  { key: 'airdrie', label: 'Airdrie', center: [51.2917, -114.0144], zoom: 13 },
  { key: 'cochrane', label: 'Cochrane', center: [51.1894, -114.4669], zoom: 13 },
  { key: 'okotoks', label: 'Okotoks', center: [50.7256, -113.9749], zoom: 13 },
];

// Descriptions are free text; first matching rule wins.
const CATEGORIES = [
  { key: 'pedestrian', label: 'Pedestrian', color: '#ff5a6e', test: /pedestrian/i },
  { key: 'cyclist', label: 'Cyclist', color: '#ffb347', test: /cyclist|bicycl/i },
  { key: 'multi', label: 'Multi-vehicle', color: '#c77dff', test: /two vehicle|multi-vehicle|multi vehicle|multiple vehicle/i },
  { key: 'single', label: 'Single vehicle', color: '#4cc9f0', test: /single vehicle/i },
  { key: 'stalled', label: 'Stalled', color: '#8d99ae', test: /stall/i },
  { key: 'signals', label: 'Signals', color: '#f9e04b', test: /signal/i },
  { key: 'general', label: 'General', color: '#3ddc97', test: /./ },
];
const CAT_BY_KEY = Object.fromEntries(CATEGORIES.map(c => [c.key, c]));

// ---- Layer registry ----
// Incidents live in this file (they drive the timeline); every other tracker is a
// module in layers/ exporting `meta`, `initialState()` and `create(map, state)`.
const INCIDENTS = {
  id: 'incidents',
  label: 'Traffic incidents',
  color: '#3ddc97',
  staleMs: 5 * 60 * 1000,
  icon: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M8 1.5 15 14H1Z" fill="currentColor"/><rect x="7.3" y="6" width="1.4" height="4.2" fill="#0b0f14"/><rect x="7.3" y="11" width="1.4" height="1.4" fill="#0b0f14"/></svg>`,
};
const MODULES = { helicopters, transit, cameras, region };
const LAYERS = [INCIDENTS, region.meta, helicopters.meta, transit.meta, cameras.meta];
const DEFAULT_ON = { incidents: true, region: true, helicopters: true, transit: false, cameras: false };
const STORE_KEY = 'calgary-pulse:layers';

function loadEnabled() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    // Ignore layers that no longer exist.
    return Object.fromEntries(Object.keys(DEFAULT_ON).map(id => [id, saved[id] ?? DEFAULT_ON[id]]));
  } catch {
    return { ...DEFAULT_ON };
  }
}
function saveEnabled(v) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch { /* storage blocked: not critical */ }
}

const iso = t => new Date(t).toISOString().slice(0, 19);

function normalize(r) {
  const lat = parseFloat(r.latitude);
  const lng = parseFloat(r.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !r.start_dt_utc) return null;
  const desc = (r.description || '').replace(/\s+/g, ' ').trim();
  return {
    id: r.id,
    where: (r.incident_info || 'Unknown location').trim(),
    desc,
    t: Date.parse(r.start_dt_utc + 'Z'),
    quadrant: r.quadrant || '',
    lat,
    lng,
    cat: CATEGORIES.find(c => c.test.test(desc)).key,
    blocking: /blocking/i.test(desc),
  };
}

async function query(where) {
  const params = new URLSearchParams({ $where: where, $order: 'start_dt_utc DESC', $limit: '5000' });
  const res = await fetch(`${API}?${params}`);
  if (!res.ok) throw new Error(`API returned ${res.status}`);
  return (await res.json()).map(normalize).filter(Boolean);
}

createApp({
  setup() {
    const mapEl = ref(null);
    const incidents = shallowRef([]);
    const freshIds = shallowRef(new Set());
    const status = ref('loading');
    const lastUpdated = ref(null);
    const now = ref(Date.now());
    const rangeKey = ref('24h');
    const mode = ref('points');
    const enabled = reactive(Object.fromEntries(CATEGORIES.map(c => [c.key, true])));
    const playhead = ref(null); // null = live
    const playing = ref(false);
    const spot = ref(null);
    const panelOpen = ref(window.innerWidth > 760);
    const clock = ref(Date.now()); // 1 s tick for "updated … ago" labels

    const enabledLayers = reactive(loadEnabled());
    const layerState = reactive(Object.fromEntries(LAYERS.map(l => [
      l.id,
      { status: 'off', count: 0, label: null, ...MODULES[l.id]?.initialState() },
    ])));
    const ctrl = {}; // id -> module controller

    const range = computed(() => RANGES.find(r => r.key === rangeKey.value));
    const windowStart = computed(() => now.value - range.value.hours * HOUR);
    const cursor = computed(() => playhead.value ?? now.value);
    const cursorPct = computed(() => ((cursor.value - windowStart.value) / (now.value - windowStart.value)) * 100);

    const inRange = computed(() => incidents.value.filter(i => i.t >= windowStart.value));
    const visible = computed(() => inRange.value.filter(i => enabled[i.cat] && i.t <= cursor.value));
    const latest = computed(() => visible.value.slice(0, 8));
    const blockingCount = computed(() => visible.value.filter(i => i.blocking).length);

    const catCounts = computed(() => {
      const m = {};
      for (const i of inRange.value) if (i.t <= cursor.value) m[i.cat] = (m[i.cat] || 0) + 1;
      return m;
    });

    const busiestHour = computed(() => {
      if (!visible.value.length) return '-';
      const counts = new Array(24).fill(0);
      for (const i of visible.value) counts[parseInt(hourFmt.format(i.t), 10) % 24]++;
      const h = counts.indexOf(Math.max(...counts));
      return `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
    });

    const buckets = computed(() => {
      const size = range.value.bucketMin * MIN;
      const start = windowStart.value;
      const n = Math.ceil((now.value - start) / size);
      const out = Array.from({ length: n }, (_, k) => ({ start: start + k * size, n: 0 }));
      for (const i of inRange.value) {
        if (!enabled[i.cat]) continue;
        out[Math.min(n - 1, Math.floor((i.t - start) / size))].n++;
      }
      return out;
    });
    const maxBucket = computed(() => Math.max(1, ...buckets.value.map(b => b.n)));

    const spotHits = computed(() => {
      if (!spot.value) return [];
      return visible.value.filter(i => distanceM(spot.value, i) <= spot.value.radius);
    });

    watch([status, () => visible.value.length, lastUpdated], () => {
      layerState.incidents.status = status.value === 'ok' ? (visible.value.length ? 'live' : 'empty') : status.value;
      layerState.incidents.count = visible.value.length;
      layerState.incidents.updatedAt = lastUpdated.value;
    }, { immediate: true });

    // ---- Incident data ----
    let lastFetchAt = 0;
    let fetching = false;
    async function load() {
      if (fetching) return; // a slow response must not overlap the next refresh
      fetching = true;
      try {
        const initial = !incidents.value.length;
        const rows = initial
          ? await query(`start_dt_utc > '${iso(Date.now() - MAX_HOURS * HOUR)}'`)
          : await query(`start_dt_utc > '${iso(Date.now() - 3 * HOUR)}' OR modified_dt_utc > '${iso(lastFetchAt - 10 * MIN)}'`);
        lastFetchAt = Date.now();

        const byId = new Map(incidents.value.map(i => [i.id, i]));
        const fresh = new Set();
        for (const r of rows) {
          if (!initial && !byId.has(r.id)) fresh.add(r.id);
          byId.set(r.id, r);
        }
        const cutoff = Date.now() - MAX_HOURS * HOUR;
        incidents.value = [...byId.values()].filter(i => i.t >= cutoff).sort((a, b) => b.t - a.t);
        freshIds.value = fresh;
        now.value = Date.now();
        lastUpdated.value = now.value;
        status.value = 'ok';
      } catch (err) {
        console.error(err);
        status.value = 'error';
      } finally {
        fetching = false;
      }
    }

    // ---- Map ----
    let map, pointLayer, heatLayer, spotLayer;
    let renderedKey = '';

    function popupHtml(i) {
      const c = CAT_BY_KEY[i.cat];
      const cam = cameras.nearest(i.lat, i.lng, CAMERA_LINK_M);
      return `<div class="pop-type" style="color:${c.color}">${c.label}</div>
        <div class="pop-where">${escapeHtml(i.where)}</div>
        <div>${escapeHtml(i.desc)}</div>
        <div class="pop-meta">${fullFmt.format(i.t)} · ${ago(i.t)}${i.quadrant ? ' · ' + escapeHtml(i.quadrant) : ''}</div>
        ${cam ? cameras.thumbHtml(cam) : ''}`;
    }
    const POPUP_OPTS = { minWidth: 240, maxWidth: 320 };

    function render() {
      if (!map) return;
      const key = `${enabledLayers.incidents}|${mode.value}|${freshIds.value.size}|${visible.value.map(i => i.id).join(',')}`;
      if (key === renderedKey) return; // keeps open popups alive when nothing changed
      renderedKey = key;

      pointLayer.clearLayers();
      if (!enabledLayers.incidents) {
        if (map.hasLayer(heatLayer)) map.removeLayer(heatLayer);
        return;
      }
      if (mode.value === 'heat') {
        if (!map.hasLayer(heatLayer)) heatLayer.addTo(map);
        heatLayer.setLatLngs(visible.value.map(i => [i.lat, i.lng, 0.7]));
        return;
      }
      if (map.hasLayer(heatLayer)) map.removeLayer(heatLayer);

      const recentCut = cursor.value - HOUR;
      // Oldest first so the newest end up on top.
      for (let k = visible.value.length - 1; k >= 0; k--) {
        const i = visible.value[k];
        const cls = ['dot', i.t >= recentCut && 'recent', freshIds.value.has(i.id) && 'fresh'].filter(Boolean).join(' ');
        const icon = L.divIcon({
          className: '',
          html: `<span class="${cls}" style="--c:${CAT_BY_KEY[i.cat].color}"></span>`,
          iconSize: [14, 14],
          iconAnchor: [7, 7],
        });
        // Built on open so the camera frame is current.
        L.marker([i.lat, i.lng], { icon, keyboard: false }).bindPopup(() => popupHtml(i), POPUP_OPTS).addTo(pointLayer);
      }
    }

    function renderSpot() {
      if (!map) return;
      spotLayer.clearLayers();
      if (!spot.value) return;
      const { lat, lng, radius } = spot.value;
      L.circle([lat, lng], { radius, color: '#e6edf3', weight: 1.5, dashArray: '4 6', fillColor: '#e6edf3', fillOpacity: 0.05, interactive: false }).addTo(spotLayer);
      L.circleMarker([lat, lng], { radius: 4, color: '#e6edf3', weight: 2, fillOpacity: 1, interactive: false }).addTo(spotLayer);
    }

    // ---- Layer switching ----
    const applied = {};
    function applyLayers() {
      saveEnabled({ ...enabledLayers });
      for (const id of Object.keys(MODULES)) {
        const on = !!enabledLayers[id];
        if (applied[id] === on) continue;
        applied[id] = on;
        if (on) {
          ctrl[id].enable();
          ctrl[id].setTime?.(cursor.value, playhead.value === null);
        } else {
          ctrl[id].disable();
          Object.assign(layerState[id], { status: 'off', count: 0, label: null });
        }
      }
    }

    function layerBadge(id) {
      if (!enabledLayers[id]) return '';
      const s = layerState[id];
      switch (s.status) {
        case 'loading': return '…';
        case 'offline': return 'offline';
        case 'error': return 'error';
        case 'paused': return 'live only';
        case 'nokey': return 'no key';
        default: return s.label ?? String(s.count);
      }
    }

    const isStale = l => {
      const s = layerState[l.id];
      return !!(l.staleMs && s.updatedAt && clock.value - s.updatedAt > l.staleMs);
    };

    // Second line of a layer row: data age, or what the layer is.
    function layerSub(l) {
      if (!enabledLayers[l.id]) return '';
      const s = layerState[l.id];
      if (s.status === 'loading') return 'Loading…';
      if (s.status === 'offline') return 'Feed offline';
      if (s.status === 'nokey') return 'Needs an Alberta 511 key';
      if (l.note) return l.note;
      if (!s.updatedAt) return '';
      return `${isStale(l) ? 'Stale · ' : ''}Updated ${ageText(s.updatedAt, Math.max(clock.value, s.updatedAt))}`;
    }

    onMounted(() => {
      map = L.map(mapEl.value, { zoomControl: true }).setView(CENTER, 11);
      // The container can measure 0 px at init if styles land late; re-measure on any size change.
      new ResizeObserver(() => map.invalidateSize()).observe(mapEl.value);
      // Standard OSM tiles (no key needed); styles.css darkens them.
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors · Data: City of Calgary',
        maxZoom: 19,
      }).addTo(map);
      pointLayer = L.layerGroup().addTo(map);
      spotLayer = L.layerGroup().addTo(map);
      heatLayer = L.heatLayer([], {
        radius: 24,
        blur: 20,
        maxZoom: 14,
        gradient: { 0.2: '#2b6cb0', 0.4: '#3ddc97', 0.6: '#f9e04b', 0.8: '#ff8c42', 1: '#ff3b5c' },
      });
      map.on('click', e => {
        spot.value = { lat: e.latlng.lat, lng: e.latlng.lng, radius: spot.value?.radius ?? 1000 };
      });

      for (const [id, mod] of Object.entries(MODULES)) ctrl[id] = mod.create(map, layerState[id]);
      cameras.load().catch(() => {}); // incident popups use the camera list even when the layer is off
      cameras.watchPopups(map);
      applyLayers();

      load();
      setInterval(load, REFRESH_MS);
      setInterval(() => { now.value = Date.now(); }, 30 * 1000);
      setInterval(() => { clock.value = Date.now(); }, 1000);
    });

    watch([visible, mode, freshIds, () => enabledLayers.incidents], render);
    watch(spot, renderSpot, { deep: true });
    watch(enabledLayers, applyLayers, { deep: true });
    watch(cursor, t => {
      for (const id of Object.keys(ctrl)) if (enabledLayers[id]) ctrl[id].setTime?.(t, playhead.value === null);
    });

    // ---- Timeline ----
    let timer = null;
    function stop() {
      clearInterval(timer);
      timer = null;
      playing.value = false;
    }
    function play() {
      if (playhead.value === null || playhead.value >= now.value) playhead.value = windowStart.value;
      playing.value = true;
      timer = setInterval(() => {
        // Recomputed each tick so changing the range mid-replay keeps ~12 s per replay.
        const next = playhead.value + (now.value - windowStart.value) / 200;
        if (next >= now.value) { stop(); playhead.value = null; }
        else playhead.value = next;
      }, 60);
    }
    const togglePlay = () => (playing.value ? stop() : play());
    function scrub(v) {
      stop();
      v = Number(v);
      playhead.value = v >= now.value - MIN ? null : v;
    }
    function goLive() { stop(); playhead.value = null; }
    function setRange(key) {
      rangeKey.value = key;
      if (playhead.value !== null && playhead.value < windowStart.value) goLive();
    }

    // ---- Panel helpers ----
    function focus(i) {
      map.flyTo([i.lat, i.lng], 15, { duration: 0.8 });
      L.popup({ offset: [0, -4], ...POPUP_OPTS }).setLatLng([i.lat, i.lng]).setContent(popupHtml(i)).openOn(map);
      if (window.innerWidth <= 760) panelOpen.value = false;
    }
    function focusHeli(a) {
      ctrl.helicopters.focus(a);
      if (window.innerWidth <= 760) panelOpen.value = false;
    }
    function focusRegion(e) {
      ctrl.region.focus(e);
      if (window.innerWidth <= 760) panelOpen.value = false;
    }
    function jumpTo(t) {
      map.flyTo(t.center, t.zoom, { duration: 0.8 });
      if (window.innerWidth <= 760) panelOpen.value = false;
    }
    function clearSpot() { spot.value = null; }

    const ago = t => agoText(t, now.value);
    const fmt = t => (range.value.hours <= 6 ? timeFmt : dayFmt).format(t);
    const fmtFull = t => fullFmt.format(t);
    const barH = n => (n ? `${Math.max(8, (n / maxBucket.value) * 100)}%` : '2px');
    const color = key => CAT_BY_KEY[key].color;
    const catLabel = key => CAT_BY_KEY[key].label;

    return {
      RANGES, CATEGORIES, LAYERS, TOWNS, HELI_OPS: helicopters.HELI_OPS, EVENT_TYPES: region.EVENT_TYPES,
      mapEl, status, lastUpdated, now, rangeKey, mode, enabled, playhead, playing, spot, panelOpen,
      enabledLayers, layerState, layerBadge, layerSub, isStale,
      windowStart, cursor, cursorPct, visible, latest, blockingCount, catCounts, busiestHour, buckets, spotHits,
      togglePlay, scrub, goLive, setRange, focus, focusHeli, focusRegion, jumpTo, clearSpot, ago, fmt, fmtFull, barH, color, catLabel,
      heliName: helicopters.heliName, heliAlt: helicopters.heliAlt, eventTitle: region.eventTitle,
    };
  },
}).mount('#app');
