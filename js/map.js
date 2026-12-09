// The one Leaflet map, shared by every view. Lines and markers draw on a canvas with a wide click
// tolerance so thin trails are easy to tap on a phone.
import { store } from './store.js';

const L = window.L;
let map, canvas, trailLayer, beachLayer, focused = null;
const lines = new Map();
const dots = new Map();
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

export function init() {
  map = L.map('map', { zoomControl: true, worldCopyJump: false, minZoom: 9 }).setView([28.29, -16.56], 10);
  canvas = L.canvas({ tolerance: 10 });
  const bases = {
    Streets: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }),
    Terrain: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
      maxZoom: 17, subdomains: 'abc',
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM · © <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
    }),
  };
  (bases[store.get('base', 'Terrain')] || bases.Terrain).addTo(map);
  L.control.layers(bases, null, { position: 'topright' }).addTo(map);
  map.attributionControl.setPrefix(false); // Leaflet is credited in the README; keeps the map's credit line short
  map.on('baselayerchange', (e) => store.set('base', e.name));
  map.setMaxBounds([[27.6, -17.4], [29.0, -15.6]]);
  window.addEventListener('resize', () => map.invalidateSize());
  return map;
}

function trailStyle(kind, on) {
  const color = on ? css('--lava') : kind === 'walk' ? css('--laurel') : css('--faint');
  return {
    color, weight: on ? 6 : kind === 'walk' ? 3 : 2.5, opacity: on ? 1 : 0.85,
    dashArray: kind === 'bike' ? '7 6' : kind === 'horse' ? '2 6' : null, lineCap: 'round',
  };
}

function dotStyle(on, colorVar = '--sea') {
  return { radius: on ? 10 : 7, color: '#fff', weight: 2, fillColor: on ? css('--lava') : css(colorVar), fillOpacity: 1 };
}

function clearLayers() {
  endsLayer?.clearLayers();
  selLayer?.clearLayers(); selected = null;
  if (trailLayer) { trailLayer.remove(); trailLayer = null; }
  if (beachLayer) { beachLayer.remove(); beachLayer = null; }
  lines.clear(); dots.clear(); focused = null;
  map.closePopup();
}

// geojson: FeatureCollection from data/trails.geojson; visible: Set of ids; popup(id) -> Element;
// info(id) -> the trail's record (start, end, shape, km) for its flags when selected.
export function showTrails(geojson, visible, popup, info) {
  clearLayers();
  trailInfo = info || null;
  if (!geojson) return;
  trailLayer = L.geoJSON(geojson, {
    renderer: canvas,
    filter: (f) => visible.has(f.properties.id),
    style: (f) => trailStyle(f.properties.kind, false),
    onEachFeature: (f, layer) => {
      lines.set(f.properties.id, layer);
      layer.on('click', (e) => selectTrail(f.properties.id, e.latlng, popup(f.properties.id)));
    },
  }).addTo(map);
}

// items: records with id, lat, lon (beaches, campsites, recreation areas); popup(id) -> Element.
export function showPoints(items, popup, colorVar = '--sea') {
  clearLayers();
  beachLayer = L.layerGroup().addTo(map);
  for (const b of items) {
    const dot = L.circleMarker([b.lat, b.lon], { renderer: canvas, ...dotStyle(false, colorVar) }).addTo(beachLayer);
    dot.tfColor = colorVar;
    dot.on('click', () => L.popup({ maxWidth: 260, offset: [0, -4] }).setLatLng([b.lat, b.lon]).setContent(popup(b.id)).openOn(map));
    dots.set(b.id, dot);
  }
}

export function focus(id, { fit = true } = {}) {
  unfocus();
  const line = lines.get(id);
  const dot = dots.get(id);
  if (line) {
    line.setStyle(trailStyle(line.feature.properties.kind, true));
    line.bringToFront();
    focused = { line };
    if (fit) map.fitBounds(line.getBounds(), { padding: [28, 28], maxZoom: 17 });
  } else if (dot) {
    dot.setStyle(dotStyle(true, dot.tfColor));
    dot.bringToFront();
    focused = { dot };
    if (fit) map.setView(dot.getLatLng(), Math.max(map.getZoom(), 14));
  }
  return Boolean(line || dot);
}

export function unfocus() {
  if (focused?.line) focused.line.setStyle(trailStyle(focused.line.feature.properties.kind, false));
  if (focused?.dot) focused.dot.setStyle(dotStyle(false, focused.dot.tfColor));
  focused = null;
}

export function fitVisible() {
  const layer = trailLayer || beachLayer;
  if (!layer) return;
  const b = trailLayer ? trailLayer.getBounds() : L.featureGroup([...dots.values()]).getBounds();
  if (b.isValid()) map.fitBounds(b, { padding: [20, 20], maxZoom: 13 });
}

export function showPoint(lat, lon, zoom = 14) {
  map.setView([lat, lon], zoom);
}

// ---------- trail start and end flags ----------
// Start: green flag; end: checkered flag; a loop (or a trail that ends where it starts): one loop badge.
// Start and end follow the direction the Cabildo drew the trail's line in.
let endsLayer = null;
const SVG = {
  start: '<svg viewBox="0 0 24 24"><path d="M5 22V3" stroke="#1b1f22" stroke-width="2" stroke-linecap="round"/><path d="M6 3h13l-3.5 4.5L19 12H6z" fill="#2e9b4f" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  end: '<svg viewBox="0 0 24 24"><path d="M5 22V3" stroke="#1b1f22" stroke-width="2" stroke-linecap="round"/><rect x="6" y="3" width="13" height="9" fill="#fff" stroke="#1b1f22" stroke-width="1.2"/><path d="M6 3h3.25v3H6zM12.5 3h3.25v3H12.5zM9.25 6h3.25v3H9.25zM15.75 6H19v3h-3.25zM6 9h3.25v3H6zM12.5 9h3.25v3H12.5z" fill="#1b1f22"/></svg>',
  loop: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#2e9b4f" stroke="#fff" stroke-width="2"/><path d="M16.5 9.5a5 5 0 1 0 .6 4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/><path d="M17.8 6.5v3.6h-3.6" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
const FLAG = {};
function flagIcon(kind, small) {
  const key = kind + (small ? '-s' : '');
  if (!FLAG[key]) {
    FLAG[key] = small
      // zoomed out: a small dot (green start, dark end, green ring for a loop) so the island isn't buried in flags
      ? L.divIcon({ className: `tdot ${kind}`, html: '', iconSize: [10, 10], iconAnchor: [5, 5] })
      : L.divIcon({
        className: `tflag ${kind}`, html: SVG[kind], iconSize: [26, 26],
        iconAnchor: kind === 'loop' ? [13, 13] : [6, 24], // flags stand on their pole's foot
      });
  }
  return FLAG[key];
}

// A loop if the Cabildo says so, or if its ends are close compared with its length (not just close:
// a 50 m one-way path has ends 40 m apart).
function isLoop(t) {
  return t.shape === 'Circular' || map.distance(t.start, t.end) < Math.min(150, 0.2 * (t.km || 0) * 1000);
}

function addFlag(layer, t, kind, small, onTap) {
  const ll = kind === 'end' ? t.end : t.start;
  const title = { start: 'Start', end: 'End', loop: 'Start and finish' }[kind];
  const mk = L.marker(ll, { icon: flagIcon(kind, small), title: `${title}: ${t.code || t.name}`, keyboard: false, interactive: Boolean(onTap) }).addTo(layer);
  if (onTap) mk.on('click', () => onTap(t.id, mk.getLatLng()));
  return mk;
}

// trails: records with start/end [lat, lon]. On the list map (startsOnly) only start flags show; tapping one
// selects the trail (its route highlighted, its end flag shown). On a trail's page both flags show.
export function showEnds(trails, popup, small = false, startsOnly = false) {
  if (!endsLayer) endsLayer = L.layerGroup().addTo(map);
  endsLayer.clearLayers();
  const onTap = popup ? (id, ll) => selectTrail(id, ll, popup(id)) : null;
  for (const t of trails) {
    if (!t.start || !t.end) continue;
    if (isLoop(t)) addFlag(endsLayer, t, 'loop', small, onTap);
    else {
      addFlag(endsLayer, t, 'start', small, onTap);
      if (!startsOnly) addFlag(endsLayer, t, 'end', small, onTap);
    }
  }
}

// ---------- selecting a trail on the list map ----------
// Tapping a trail's line or start flag highlights its route, shows its start and end flags full size and
// opens its popup; closing the popup (or tapping another trail) clears it.
let selLayer = null;
let selected = null;
let trailInfo = null; // id -> trail record, from showTrails

function clearSelection() {
  selLayer?.clearLayers();
  if (selected) { selected = null; unfocus(); }
}

export function selectTrail(id, ll, content) {
  clearSelection();
  const t = trailInfo?.(id);
  focus(id, { fit: false });
  selected = id;
  if (!selLayer) selLayer = L.layerGroup().addTo(map);
  if (t?.start && t?.end) {
    if (isLoop(t)) addFlag(selLayer, t, 'loop', false);
    else { addFlag(selLayer, t, 'start', false); addFlag(selLayer, t, 'end', false); }
  }
  const pop = L.popup({ maxWidth: 260, offset: [0, -18], autoPanPadding: [20, 20] }).setLatLng(ll).setContent(content).openOn(map);
  pop.on('remove', () => { if (selected === id) clearSelection(); });
}

export const zoom = () => (map ? map.getZoom() : 0);

// "You are here" dot, drawn once location is known; it stays across views.
let me = null;
export function showMe(lat, lon) {
  if (!map) return;
  if (!me) {
    me = L.circleMarker([lat, lon], { radius: 7, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1, interactive: false }).addTo(map);
  } else me.setLatLng([lat, lon]);
}

// Current view as { s, w, n, e }, or null before the map has a size.
export function bounds() {
  if (!map || !map.getSize().x) return null;
  const b = map.getBounds();
  return { s: b.getSouth(), w: b.getWest(), n: b.getNorth(), e: b.getEast() };
}

export function getView() {
  const c = map.getCenter();
  return { lat: c.lat, lon: c.lng, z: map.getZoom() };
}

export function setView(v) {
  map.setView([v.lat, v.lon], v.z, { animate: false });
}

export function onMove(fn) {
  map.on('moveend', fn);
}

export function refresh() {
  map.invalidateSize();
}

export const showBeaches = (items, popup) => showPoints(items, popup, '--sea');
