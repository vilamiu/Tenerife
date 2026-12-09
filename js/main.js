// Tenerife: hash router and views. Routes: #/trails, #/beaches, #/trail/<id>, #/beach/<id>.
import { h, fold, debounce, km, m, markClass, KIND, SHAPE, SURFACE, yesNo, icon } from './util.js';
import * as D from './data.js';
import * as MV from './map.js';
import { store, mine, setMine } from './store.js';
import { ensureSignedIn, isAdmin, signOut } from './auth.js';
import * as G from './google.js';
import { placeLink, trailLink } from './tenerifeon.js';

const view = document.getElementById('view');
const put = (...nodes) => view.append(...nodes.filter(Boolean)); // Element.append would print null as "null"
let shown = '';            // signature of what the map currently draws, so views don't redraw it needlessly
let fittedFor = '';       // which tab the map was last fitted to; switching tabs refits, filtering doesn't

const F = {
  trails: ((t) => ({ q: '', all: false, sort: 'code', ...t,
    // length ranges ticked (several allowed; none = any length). Older saves kept one range as a string.
    len: Array.isArray(t.len) ? t.len : t.len && t.len !== 'any' ? [t.len] : [] }))(store.get('f:trails', {})),
  beaches: { q: '', sand: false, dogs: false, guard: false, sort: 'name', ...store.get('f:beaches', {}) },
  // Google score is the default sort; switched on once over any older saved choice (gdef marks that).
  camp: ((c) => ({ q: '', kind: 'tents', ...c, sort: c.gdef ? c.sort || 'google' : 'google', gdef: true }))(store.get('f:camp', {})),
  picnic: { q: '', sort: 'name', ...store.get('f:picnic', {}) },
};
// Camping and picnic tabs share one data file (data/places.json); an item can be in both.
const PLACE = {
  camp: { tab: 'camping', title: 'campsites', one: 'campsite', color: '--camp', icon: 'tent', search: 'Search campsites or towns' },
  picnic: { tab: 'picnic', title: 'picnic areas', one: 'picnic area', color: '--picnic', icon: 'picnic', search: 'Search picnic areas or towns' },
};
let lastPlaceCat = 'camp';
// What kind of camping a place offers, from the Cabildo's type or OpenStreetMap.
const CAMP = { tents: 'Tents', caravans: 'Caravans & campers', camp: 'Group camp', bivouac: 'Bivouac', private: 'Private campsite' };
// The Camping tab offers only these two; Tents is the default.
const CAMP_TABS = ['tents', 'private'];
if (!CAMP_TABS.includes(F.camp.kind)) F.camp.kind = 'tents';
function campKind(p) {
  if (p.src === 'osm') return 'private';
  const t = fold(p.type);
  if (t.includes('caravana')) return 'caravans';
  if (t.includes('campamento')) return 'camp';
  if (t.includes('vivac')) return 'bivouac';
  return 'tents';
}
const saveF = (k) => store.set(`f:${k}`, F[k]);

const LEN = { short: '< 5 km', mid: '5–12 km', long: '> 12 km' };
const lenOf = (km) => (km < 5 ? 'short' : km <= 12 ? 'mid' : 'long');
const TSORT = { code: 'Code', name: 'Name', short: 'Shortest first', long: 'Longest first', high: 'Highest point', mine: 'My score' };
const BSORT = { name: 'Name', near: 'Nearest first', google: 'Google score', muni: 'Municipality', big: 'Biggest first', mine: 'My score' };
const PSORT = { name: 'Name', near: 'Nearest first', google: 'Google score', muni: 'Municipality', mine: 'My score' };

// ---------- where am I ----------
// Straight-line distance from the phone's location. Asked only when "Nearest first" is chosen; kept 5 minutes.
let here = null;
let locating = null;
function locate() {
  if (here && Date.now() - here.at < 5 * 60e3) return Promise.resolve(here);
  if (!locating) {
    locating = new Promise((resolve, reject) => {
      if (!navigator.geolocation) { reject(new Error('This browser cannot share its location.')); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => { here = { lat: pos.coords.latitude, lon: pos.coords.longitude, at: Date.now() }; MV.showMe(here.lat, here.lon); resolve(here); },
        (err) => reject(new Error(err.code === 1 ? 'Location permission was refused. Allow it for this site in the browser settings to sort by distance.' : 'Could not get your location right now.')),
        { enableHighAccuracy: false, timeout: 12000, maximumAge: 5 * 60e3 });
    }).finally(() => { locating = null; });
  }
  return locating;
}
function kmFrom(p) {
  if (!here) return null;
  const R = 6371, rad = Math.PI / 180;
  const dLat = (p.lat - here.lat) * rad, dLon = (p.lon - here.lon) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(here.lat * rad) * Math.cos(p.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
const kmLabel = (p) => { const d = kmFrom(p); return d == null ? null : d < 10 ? `${d.toFixed(1)} km away` : `${Math.round(d)} km away`; };
const byNear = (a, b) => (kmFrom(a) ?? 1e9) - (kmFrom(b) ?? 1e9);

// ---------- filtering ----------

function filterTrails(items) {
  const f = F.trails, q = fold(f.q);
  let out = items.filter((t) => t.kind === 'walk'
    && (!f.len.length || (t.km != null && f.len.includes(lenOf(t.km))))
    && (!q || fold([t.code, t.name, ...(t.munis || []), ...(t.areas || [])].join(' ')).includes(q)));
  const by = {
    code: () => 0,
    name: (a, b) => a.name.localeCompare(b.name, 'es'),
    short: (a, b) => (a.km ?? 1e9) - (b.km ?? 1e9),
    long: (a, b) => (b.km ?? -1) - (a.km ?? -1),
    high: (a, b) => (b.alt_max ?? -1) - (a.alt_max ?? -1),
    mine: (a, b) => (mine('trail', b.id)?.score ?? -1) - (mine('trail', a.id)?.score ?? -1),
  }[f.sort] || (() => 0);
  out = [...out].sort(by);
  return out;
}

function filterBeaches(items) {
  const f = F.beaches, q = fold(f.q);
  const out = items.filter((b) => (!f.sand || b.surface === 'sand')
    && (!f.dogs || ['yes', 'leashed', 'designated'].includes(String(b.dog || '').toLowerCase()))
    && (!f.guard || String(b.lifeguard || '').toLowerCase() === 'yes')
    && (!q || fold([b.name, b.name_en, b.alt_name, b.muni].join(' ')).includes(q)));
  const by = {
    name: (a, b) => a.name.localeCompare(b.name, 'es'),
    muni: (a, b) => (a.muni || '~').localeCompare(b.muni || '~', 'es') || a.name.localeCompare(b.name, 'es'),
    big: (a, b) => (b.area ?? -1) - (a.area ?? -1),
    near: here ? byNear : (a, b) => a.name.localeCompare(b.name, 'es'),
    google: (a, b) => G.sortValue(b, 'beach') - G.sortValue(a, 'beach') || a.name.localeCompare(b.name, 'es'),
    mine: (a, b) => (mine('beach', b.id)?.score ?? -1) - (mine('beach', a.id)?.score ?? -1),
  }[f.sort] || ((a, b) => a.name.localeCompare(b.name, 'es'));
  return [...out].sort(by);
}

function filterPlaces(items, cat) {
  const f = F[cat], q = fold(f.q);
  const out = items.filter((p) => p.cats.includes(cat)
    && (cat !== 'camp' || campKind(p) === f.kind)
    && (!q || fold([p.name, p.muni, p.type, p.area].join(' ')).includes(q)));
  const by = {
    name: (a, b) => a.name.localeCompare(b.name, 'es'),
    muni: (a, b) => (a.muni || '~').localeCompare(b.muni || '~', 'es') || a.name.localeCompare(b.name, 'es'),
    near: here ? byNear : (a, b) => a.name.localeCompare(b.name, 'es'),
    google: (a, b) => G.sortValue(b, cat) - G.sortValue(a, cat) || a.name.localeCompare(b.name, 'es'),
    mine: (a, b) => (mine('place', b.id)?.score ?? -1) - (mine('place', a.id)?.score ?? -1),
  }[f.sort] || ((a, b) => a.name.localeCompare(b.name, 'es'));
  return [...out].sort(by);
}

// ---------- lists follow the map ----------
// A list always shows only what is inside the map's current view, and follows every pan and zoom.
// The map itself keeps drawing everything else the filters allow, so there is always something to pan to.
let onMapMove = null; // set by the list on screen; cleared on every route change
let currentList = null; // which list is on screen, so its map view can be restored after a detail page
const listViews = {};
function enterList(k, render) {
  currentList = k;
  onMapMove = render;
  if (listViews[k]) MV.setView(listViews[k]); // back from a place: the map returns to where the list was
}
const pointIn = (p, b) => p.lat >= b.s && p.lat <= b.n && p.lon >= b.w && p.lon <= b.e;
const trailIn = (t, b) => (t.bbox
  ? !(t.bbox[0] > b.n || t.bbox[2] < b.s || t.bbox[1] > b.e || t.bbox[3] < b.w)
  : Boolean(t.start) && pointIn({ lat: t.start[0], lon: t.start[1] }, b));
let fitPending = false; // a tab just opened and the map is about to zoom to fit it: don't filter until then
function inMap(k, all, test) {
  const b = fitPending ? null : MV.bounds();
  return b ? all.filter((x) => test(x, b)) : all;
}
function countText(k, items, all, one, many) {
  return items.length === all.length ? `${all.length} ${all.length === 1 ? one : many}`
    : `${items.length} of ${all.length} ${all.length === 1 ? one : many} in map view`;
}

// ---------- map sync ----------

const FLAGS_ZOOM = 13; // on the Trails list map: small start/end dots below this zoom, full flags from it

async function drawTrails(list, extraId) {
  const ids = new Set(list.map((t) => t.id));
  if (extraId) ids.add(extraId);
  const sig = `t|${[...ids].join(',')}`;
  if (sig === shown) return;
  const geo = await D.trailLines();
  const all = (await D.trails())?.items || [];
  const byId = new Map(all.map((t) => [t.id, t]));
  MV.showTrails(geo, ids, (id) => popup(byId.get(id), 'trail'), (id) => byId.get(id));
  shown = sig;
  if (fittedFor !== 'trails') { MV.fitVisible(); fittedFor = 'trails'; }
  fitPending = false;
}

function drawBeaches(items) {
  const sig = `b|${items.map((b) => b.id).join(',')}`;
  if (sig === shown) return;
  const byId = new Map(items.map((b) => [b.id, b]));
  MV.showBeaches(items, (id) => popup(byId.get(id), 'beach'));
  shown = sig;
  if (fittedFor !== 'beaches') { MV.fitVisible(); fittedFor = 'beaches'; }
  fitPending = false;
}

function drawPlaces(items, cat) {
  const sig = `p:${cat}|${items.map((p) => p.id).join(',')}`;
  if (sig === shown) return;
  const byId = new Map(items.map((p) => [p.id, p]));
  MV.showPoints(items, (id) => popup(byId.get(id), 'place'), PLACE[cat].color);
  shown = sig;
  if (fittedFor !== cat) { MV.fitVisible(); fittedFor = cat; }
  fitPending = false;
}

function popup(item, kind) {
  if (!item) return h('div', {}, '');
  const sub = kind === 'trail'
    ? [item.code, km(item.km), item.alt_max != null ? `up to ${m(item.alt_max)}` : null]
    : kind === 'place' ? [item.muni, item.type] : [item.muni, SURFACE[item.surface] || item.surface];
  return h('div', {},
    h('a', { class: 'pop', href: `#/${kind}/${encodeURIComponent(item.id)}` }, item.name),
    h('div', { class: 'ps' }, sub.filter(Boolean).join(' · ')));
}

// ---------- shared bits ----------

function tabs(active) {
  for (const a of document.querySelectorAll('.tabs a')) a.classList.toggle('on', a.dataset.tab === active);
  for (const a of document.querySelectorAll('.tabs a')) a.setAttribute('aria-current', a.dataset.tab === active ? 'page' : 'false');
}

function noData(what) {
  return h('div', { class: 'notice' },
    h('h2', {}, `${what} data is on its way`),
    h('p', {}, 'The data job has not finished its first run yet. It downloads the Cabildo and OpenStreetMap data and builds the files this page reads; try again in a few minutes.'));
}

function searchBox(k, placeholder, onChange) {
  const input = h('input', { type: 'search', placeholder, value: F[k].q, 'aria-label': placeholder, enterkeyhint: 'search' });
  input.addEventListener('input', debounce(() => { F[k].q = input.value.trim(); saveF(k); onChange(); }, 160));
  return h('label', { class: 'search' }, h('span', { html: icon.search }), input);
}

function chip(label, on, click) {
  return h('button', { class: 'chip', type: 'button', 'aria-pressed': on ? 'true' : 'false', onclick: click }, label);
}

function sortSelect(k, options, onChange) {
  const sel = h('select', { 'aria-label': 'Sort by' },
    Object.entries(options).filter(([v]) => (v !== 'mine' || isAdmin()) && (v !== 'google' || (gOn && (k === 'beaches' || k === 'picnic' || k === 'camp'))))
      .map(([v, label]) => h('option', { value: v, selected: F[k].sort === v }, label)));
  sel.addEventListener('change', () => {
    F[k].sort = sel.value; saveF(k);
    if (sel.value === 'near') withLocation(onChange);
    else onChange();
  });
  return sel;
}

// Gets the location (showing progress and errors above the list), then re-renders.
function withLocation(onChange) {
  const note = document.getElementById('locnote');
  if (note) { note.hidden = false; note.textContent = 'Finding your location…'; }
  locate().then(() => { if (note) note.hidden = true; onChange(); })
    .catch((e) => { if (note) note.textContent = e.message; onChange(); });
}
const locNote = () => h('p', { class: 'locnote', id: 'locnote', role: 'status', hidden: true });

// Fetches the Google scores the list still lacks or that are over 30 days old (progress above the list),
// then re-renders. Usually nothing to fetch, so no Google request at all.
async function withScores(k, onChange) {
  const kind = k === 'beaches' ? 'beach' : k;
  let items = kind === 'beach' ? (await D.beaches())?.items || [] : ((await D.places())?.items || []).filter((p) => p.cats.includes(kind));
  if (kind === 'camp') items = items.filter((p) => CAMP_TABS.includes(campKind(p))); // only what the tabs can show
  const note = document.getElementById('locnote');
  if (items.some((it) => !G.cachedScore(it, kind))) {
    if (note) { note.hidden = false; note.textContent = 'Getting Google scores…'; }
    await G.scores(items, kind, (d, n) => { if (note) note.textContent = `Getting Google scores… ${d} of ${n}`; });
  }
  if (note) note.hidden = true;
  onChange();
}

function scoreBadge(kind, id) {
  const s = mine(kind, id)?.score;
  return s ? h('span', { class: 'mine', title: 'My score' }, s) : h('span');
}

// ---------- list views ----------

async function trailsView() {
  tabs('trails');
  const data = await D.trails();
  view.replaceChildren();
  if (!data) { view.append(noData('Trail')); MV.showTrails(null); shown = ''; return; }
  const list = h('ul', { class: 'list' });
  const count = h('span');
  const chips = h('div', { class: 'chips' });
  if (listViews.trails) fittedFor = 'trails'; // coming back: restore the saved view instead of zooming out to fit
  fitPending = fittedFor !== 'trails';
  const render = () => {
    const all = filterTrails(data.items);
    const items = inMap('trails', all, trailIn);
    count.textContent = countText('trails', items, all, 'trail', 'trails');
    chips.replaceChildren(
      ...Object.entries(LEN).map(([v, label]) => chip(label, F.trails.len.includes(v), () => {
        F.trails.len = F.trails.len.includes(v) ? F.trails.len.filter((x) => x !== v) : [...F.trails.len, v];
        saveF('trails'); render();
      })),
    );
    list.replaceChildren(...(items.length ? items.map(trailRow) : [h('li', { class: 'empty' }, all.length ? 'No trails in this part of the map. Zoom out or move the map.' : 'No trails match. Try a different search or length.')]));
    drawTrails(all).then(() => MV.showEnds(items, (id) => popup(data.items.find((t) => t.id === id), 'trail'), MV.zoom() < FLAGS_ZOOM, true));
  };

  put(
    searchBox('trails', 'Search trails, codes, places', render),
    chips,
    h('div', { class: 'sortrow' }, count, sortSelect('trails', TSORT, render)),
    list,
  );
  MV.unfocus(); // a trail highlighted on its page stays highlighted no more
  render();
  enterList('trails', render);
}

function trailRow(t) {
  const sub = [km(t.km), t.alt_max != null ? `↑ ${m(t.alt_max)}` : null, t.shape === 'Circular' ? 'Loop' : null,
    t.kind !== 'walk' ? KIND[t.kind] : null, (t.munis || []).slice(0, 2).join(', ') || null];
  return h('li', {}, h('a', { class: 'row', href: `#/trail/${encodeURIComponent(t.id)}` },
    h('span', { class: `code ${markClass(t.code)}` }, t.code || '—'),
    h('div', {}, h('div', { class: 't' }, t.name), h('div', { class: 's' }, sub.filter(Boolean).map((s) => h('span', {}, s)))),
    scoreBadge('trail', t.id)));
}

async function beachesView() {
  tabs('beaches');
  const data = await D.beaches();
  view.replaceChildren();
  if (!data) { view.append(noData('Beach')); MV.showBeaches([]); shown = ''; return; }
  const list = h('ul', { class: 'list' });
  const count = h('span');
  const chips = h('div', { class: 'chips' });
  const toggle = (k) => () => { F.beaches[k] = !F.beaches[k]; saveF('beaches'); render(); };
  if (listViews.beaches) fittedFor = 'beaches'; // coming back: restore the saved view instead of zooming out to fit
  fitPending = fittedFor !== 'beaches';
  const render = () => {
    const all = filterBeaches(data.items);
    const items = inMap('beaches', all, pointIn);
    count.textContent = countText('beaches', items, all, 'beach', 'beaches');
    chips.replaceChildren(
      chip('Sand', F.beaches.sand, toggle('sand')),
      chip('Dogs allowed', F.beaches.dogs, toggle('dogs')),
      chip('Lifeguards', F.beaches.guard, toggle('guard')),
    );
    list.replaceChildren(...(items.length ? items.map(beachRow) : [h('li', { class: 'empty' }, all.length ? 'No beaches in this part of the map. Zoom out or move the map.' : 'No beaches match. Try fewer filters.')]));
    MV.unfocus();
    drawBeaches(all);
  };

  view.append(
    searchBox('beaches', 'Search beaches or towns', render),
    chips,
    h('div', { class: 'sortrow' }, count, sortSelect('beaches', BSORT, render)),
    locNote(),
    list,
  );
  render();
  enterList('beaches', render);
  if (F.beaches.sort === 'near' && !here) withLocation(render);
  if (gOn) withScores('beaches', render);
}

function beachRow(b) {
  const dog = yesNo(b.dog);
  const sub = [kmLabel(b), b.muni, SURFACE[b.surface] || b.surface, dog && dog !== 'No' ? 'Dogs allowed' : null];
  const grate = gScore(b, 'beach');
  return h('li', {}, h('a', { class: 'row', href: `#/beach/${encodeURIComponent(b.id)}` },
    h('span', { class: 'dot', html: icon.wave }),
    h('div', {}, h('div', { class: 't' }, b.name), h('div', { class: 's' }, sub.filter(Boolean).map((s) => h('span', {}, s))), grate),
    scoreBadge('beach', b.id)));
}

async function placesView(cat) {
  const P = PLACE[cat];
  lastPlaceCat = cat;
  tabs(P.tab);
  const data = await D.places();
  view.replaceChildren();
  if (!data) { view.append(noData(P.one[0].toUpperCase() + P.one.slice(1))); MV.showPoints([], () => h('div')); shown = ''; return; }
  const list = h('ul', { class: 'list' });
  const count = h('span');
  const chips = h('div', { class: 'chips' });
  if (listViews[cat]) fittedFor = cat; // coming back: restore the saved view instead of zooming out to fit
  fitPending = fittedFor !== cat;
  const render = () => {
    const all = filterPlaces(data.items, cat);
    const items = inMap(cat, all, pointIn);
    count.textContent = countText(cat, items, all, P.one, P.title);
    const kinds = [];
    if (cat === 'camp') {
      kinds.push(...CAMP_TABS.map((k) => chip(CAMP[k], F.camp.kind === k, () => { F.camp.kind = k; saveF('camp'); render(); })));
    }
    chips.replaceChildren(...kinds);
    list.replaceChildren(...(items.length ? items.map((p) => placeRow(p, cat)) : [h('li', { class: 'empty' }, all.length ? `No ${P.title} in this part of the map. Zoom out or move the map.` : `No ${P.title} match.`)]));
    MV.unfocus();
    drawPlaces(all, cat);
  };

  put(
    searchBox(cat, P.search, render),
    chips,
    h('div', { class: 'sortrow' }, count, sortSelect(cat, PSORT, render)),
    locNote(),
    list,
  );
  render();
  enterList(cat, render);
  if (F[cat].sort === 'near' && !here) withLocation(render);
  if (gOn) withScores(cat, render);
}

// Saved Google score for a list row (fetched at most once per place every 30 days; see google.js).
let gOn = false;
G.enabled().then((on) => { gOn = on; });
const nf = new Intl.NumberFormat('en-GB');
function gScore(item, kind) {
  const v = gOn ? G.cachedScore(item, kind)?.v : null;
  return v ? h('div', { class: 'gscore' }, h('b', {}, `★ ${v.r.toFixed(1)}`), ` ${nf.format(v.n)} reviews on Google`) : null;
}

function placeRow(p, cat) {
  const sub = [kmLabel(p), ...(cat === 'camp' ? [p.muni, CAMP[campKind(p)]] : [p.muni, p.type])];
  const grate = gScore(p, cat);
  return h('li', {}, h('a', { class: 'row', href: `#/place/${encodeURIComponent(p.id)}` },
    h('span', { class: `dot ${cat}`, html: icon[PLACE[cat].icon] }),
    h('div', {}, h('div', { class: 't' }, p.name), h('div', { class: 's' }, sub.filter(Boolean).map((x) => h('span', {}, x))), grate),
    scoreBadge('place', p.id)));
}

// ---------- detail views ----------

function back(href, label) {
  return h('a', { class: 'back', href }, h('span', { html: icon.back }), label);
}

function stat(value, label) {
  return h('div', { class: 'stat' }, h('b', {}, value ?? '—'), h('span', {}, label));
}

function facts(pairs) {
  const rows = pairs.filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length));
  return rows.length ? h('dl', { class: 'facts' }, rows.map(([k, v]) => [h('dt', {}, k), h('dd', {}, Array.isArray(v) ? v.join(', ') : v)])) : null;
}

function directions(lat, lon) {
  return h('a', { class: 'btn', href: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lon}`, target: '_blank', rel: 'noopener' },
    h('span', { html: icon.route }), 'Directions');
}

function myRating(kind, id) {
  const wrap = h('div', { class: 'section rating' }, h('h2', {}, 'My rating'));
  const bar = h('div', { class: 'scorebar', role: 'group', 'aria-label': 'My score from 1 to 10' });
  const note = h('div', { class: 'scorenote' });
  const text = h('textarea', { placeholder: 'Notes for next time: parking, shade, best season…', 'aria-label': 'My notes' });
  text.value = mine(kind, id)?.note || '';
  const paint = () => {
    const s = mine(kind, id)?.score || 0;
    bar.replaceChildren(...Array.from({ length: 10 }, (_, i) => {
      const n = i + 1;
      return h('button', {
        type: 'button', class: n === s ? 'on' : n < s ? 'in' : '', 'aria-pressed': n === s ? 'true' : 'false',
        onclick: () => { setMine(kind, id, { score: n === s ? null : n }); paint(); },
      }, n);
    }));
    note.replaceChildren(
      h('span', {}, s ? `You gave it ${s}/10` : 'Not rated yet'),
      s ? h('button', { class: 'linkbtn', type: 'button', onclick: () => { setMine(kind, id, { score: null }); paint(); } }, 'Clear') : h('span'),
    );
  };
  text.addEventListener('input', debounce(() => setMine(kind, id, { note: text.value }), 400));
  paint();
  wrap.append(bar, note, text);
  return wrap;
}

async function trailView(id) {
  tabs('trails');
  const t = await D.trailById(id);
  view.replaceChildren();
  if (!t) { view.append(back('#/trails', 'All trails'), h('p', { class: 'empty' }, 'That trail is not in the data.')); return; }
  await drawTrails(filterTrails((await D.trails()).items), t.id);
  const onMap = MV.focus(t.id);
  MV.showEnds([t]);
  if (!onMap && t.start) MV.showPoint(t.start[0], t.start[1]);
  const links = h('div', { class: 'links' },
    t.start ? directions(t.start[0], t.start[1]) : null,
    h('a', { class: 'btn', href: trailLink(t).url, target: '_blank', rel: 'noopener' }, h('span', { html: icon.info }), 'Find on Tenerife ON'),
    t.osm ? h('a', { class: 'btn', href: `https://www.openstreetmap.org/relation/${t.osm}`, target: '_blank', rel: 'noopener' }, h('span', { html: icon.map }), 'OpenStreetMap') : null);
  put(
    back('#/trails', 'All trails'),
    h('div', { class: 'head' }, t.code ? h('span', { class: `code big ${markClass(t.code)}` }, t.code) : null, h('h1', {}, t.name)),
    h('p', { class: 'sub' }, [KIND[t.kind], (t.munis || []).join(', ')].filter(Boolean).join(' · ')),
    h('div', { class: 'stats' }, stat(km(t.km), 'Distance'), stat(m(t.alt_max), 'Highest point'), stat(m(t.alt_min), 'Lowest point'), stat(m(t.gain), 'Total climb')),
    facts([['Route', SHAPE[t.shape] || t.shape], ['Starts at', t.from], ['Ends at', t.to], ['Total descent', m(t.loss)], ['Type', t.type],
      ['Natural areas', t.areas], ['Difficulty', t.difficulty], ['Duration', t.duration]]),
    t.description ? h('p', {}, t.description) : null,
    onMap ? null : h('p', { class: 'empty' }, 'This trail has no line on the map in the data yet.'),
    links,
    myRating('trail', t.id),
  );
  window.scrollTo({ top: 0 });
}

function size(area) {
  if (!area) return null;
  return area >= 10000 ? `${(area / 10000).toFixed(1)} ha` : `${Math.round(area / 10) * 10} m²`;
}

function wiki(tag) {
  const mt = /^([a-z-]+):(.+)$/.exec(tag || '');
  return mt ? `https://${mt[1]}.wikipedia.org/wiki/${encodeURIComponent(mt[2].replace(/ /g, '_'))}` : null;
}

async function beachView(id) {
  tabs('beaches');
  const b = await D.beachById(id);
  view.replaceChildren();
  if (!b) { view.append(back('#/beaches', 'All beaches'), h('p', { class: 'empty' }, 'That beach is not in the data.')); return; }
  const list = filterBeaches((await D.beaches()).items);
  drawBeaches(list.some((x) => x.id === b.id) ? list : [...list, b]);
  MV.focus(b.id);
  const w = wiki(b.wikipedia);
  const gbox = h('div', { class: 'gbox' }, h('p', { class: 'empty' }, 'Loading Google Maps…'));
  const gsec = h('div', { class: 'gsec', hidden: true }, gbox);
  put(
    back('#/beaches', 'All beaches'),
    h('div', { class: 'head' }, h('span', { class: 'dot', html: icon.wave }), h('h1', {}, b.name)),
    h('p', { class: 'sub' }, [b.muni, b.name_en && b.name_en !== b.name ? b.name_en : null].filter(Boolean).join(' · ')),
    gsec,
    facts([['Surface', SURFACE[b.surface] || b.surface], ['Dogs', yesNo(b.dog)], ['Lifeguards', yesNo(b.lifeguard)],
      ['Wheelchair access', yesNo(b.wheelchair)], ['Nudism', yesNo(b.nudism)], ['Size', size(b.area)], ['Also called', b.alt_name]]),
    h('div', { class: 'links' },
      directions(b.lat, b.lon),
      h('a', { class: 'btn', href: G.mapsLink(b), target: '_blank', rel: 'noopener' }, h('span', { html: icon.map }), 'Google Maps'),
      h('a', { class: 'btn', href: `https://www.openstreetmap.org/${b.osm}`, target: '_blank', rel: 'noopener' }, h('span', { html: icon.map }), 'OpenStreetMap'),
      w ? h('a', { class: 'btn', href: w, target: '_blank', rel: 'noopener' }, 'Wikipedia') : null),
    myRating('beach', b.id),
  );
  window.scrollTo({ top: 0 });
  if (await G.enabled()) {
    gsec.hidden = false;
    const ok = await G.card(gbox, b, (why) => gbox.replaceChildren(
      h('p', { class: 'empty' }, "Google's card didn't load."), h('p', { class: 'gerr' }, why)), 'beach');
    if (!ok) gbox.replaceChildren(h('p', { class: 'empty' }, 'Google Maps has no match for this beach nearby.'));
  }
}

function tonButton(p, cat) {
  const { url, direct } = placeLink(p, cat, cat === 'camp' ? campKind(p) : null);
  const label = direct ? (cat === 'camp' ? 'Book & status on Tenerife ON' : 'Tenerife ON page') : 'Find on Tenerife ON';
  return h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, h('span', { html: icon.info }), label);
}

async function placeView(id) {
  const p = await D.placeById(id);
  const cat = p && p.cats.includes(lastPlaceCat) ? lastPlaceCat : p?.cats[0] || 'camp';
  const P = PLACE[cat];
  tabs(P.tab);
  view.replaceChildren();
  if (!p) { view.append(back(`#/${P.tab}`, `All ${P.title}`), h('p', { class: 'empty' }, 'That place is not in the data.')); return; }
  const list = filterPlaces((await D.places()).items, cat);
  drawPlaces(list.some((x) => x.id === p.id) ? list : [...list, p], cat);
  MV.focus(p.id);
  const site = p.info?.Website || p.info?.Web || p.info?.web;
  const gbox = h('div', { class: 'gbox' }, h('p', { class: 'empty' }, 'Loading Google Maps…'));
  const gsec = h('div', { class: 'gsec', hidden: true }, gbox);
  put(
    back(`#/${P.tab}`, `All ${P.title}`),
    h('div', { class: 'head' }, h('span', { class: `dot ${cat}`, html: icon[P.icon] }), h('h1', {}, p.name)),
    h('p', { class: 'sub' }, [cat === 'camp' ? CAMP[campKind(p)] : p.type, p.muni].filter(Boolean).join(' · ')),
    gsec,
    facts([['Cabildo type', p.src === 'cabildo' ? p.type : null], ['Natural area', p.area], ['Capacity', p.capacity],
      ...Object.entries(p.info || {}).filter(([k]) => !/^web/i.test(k))]),
    h('div', { class: 'links' },
      directions(p.lat, p.lon),
      h('a', { class: 'btn', href: G.mapsLink(p), target: '_blank', rel: 'noopener' }, h('span', { html: icon.map }), 'Google Maps'),
      p.src === 'cabildo' ? tonButton(p, cat) : null,
      /^https?:\/\//.test(site || '') ? h('a', { class: 'btn', href: site, target: '_blank', rel: 'noopener' }, 'Website') : null,
      p.osm ? h('a', { class: 'btn', href: `https://www.openstreetmap.org/${p.osm}`, target: '_blank', rel: 'noopener' }, h('span', { html: icon.map }), 'OpenStreetMap') : null),
    myRating('place', p.id),
  );
  window.scrollTo({ top: 0 });
  if (await G.enabled()) {
    gsec.hidden = false;
    const ok = await G.card(gbox, p, (why) => gbox.replaceChildren(
      h('p', { class: 'empty' }, "Google's card didn't load."), h('p', { class: 'gerr' }, why)), cat);
    if (!ok) gbox.replaceChildren(h('p', { class: 'empty' }, 'Google Maps has no match for this place nearby.'));
  }
}

// ---------- router ----------

async function route() {
  onMapMove = null;
  fitPending = false;
  currentList = null;
  const [, kind, raw] = /^#\/([a-z]+)(?:\/(.+))?$/.exec(location.hash) || [];
  const id = raw ? decodeURIComponent(raw) : null;
  try {
    if (kind === 'trail' && id) await trailView(id);
    else if (kind === 'beach' && id) await beachView(id);
    else if (kind === 'beaches') await beachesView();
    else if (kind === 'camping') await placesView('camp');
    else if (kind === 'picnic') await placesView('picnic');
    else if (kind === 'place' && id) await placeView(id);
    else await trailsView();
  } catch (e) {
    console.error(e);
    view.replaceChildren(h('div', { class: 'notice' }, h('h2', {}, 'Something went wrong'), h('p', {}, String(e.message || e))));
  }
  MV.refresh();
}

async function footer() {
  const meta = await D.meta();
  const el = document.getElementById('updated');
  if (meta?.built && el) el.textContent = `Data updated ${new Date(meta.built).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

document.getElementById('signOut')?.addEventListener('click', (e) => { e.preventDefault(); signOut(); });
(async () => {
  await ensureSignedIn();
  gOn = await G.enabled();
  if (!isAdmin()) for (const k of Object.keys(F)) if (F[k].sort === 'mine') F[k].sort = 'name';
  MV.init();
  MV.onMove(() => { if (currentList) listViews[currentList] = MV.getView(); });
  MV.onMove(debounce(() => onMapMove?.(), 150));
  window.addEventListener('hashchange', route);
  route();
  footer();
})();
