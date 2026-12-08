// Google Maps content for a place, through Google's Places UI Kit: the only way Google's terms let
// Places content (rating, reviews, photos, hours) sit next to a non-Google map like ours for customers
// billed in the EEA. Place IDs may be stored freely, so each place's ID is looked up once with a free
// "IDs only" text search restricted to ~1.3 km around the Cabildo's coordinates, then cached on the device.
// The key lives in data/google.json ({"mapsKey": "..."}); without it this module does nothing.
import { store } from './store.js';

let keyP = null;
let libP = null;
let lastError = '';

// Google reports most setup problems (API not enabled, key not allowed) only in the console: keep the last one.
const origError = console.error.bind(console);
console.error = (...a) => {
  const msg = a.map(String).join(' ');
  if (/Google Maps|Places|ApiNotActivated|RefererNotAllowed|ApiTargetBlocked|InvalidKey|BillingNotEnabled/i.test(msg)) lastError = msg.slice(0, 300);
  origError(...a);
};
export const googleError = () => lastError;

function mapsKey() {
  if (!keyP) {
    keyP = fetch('data/google.json', { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j?.mapsKey || null)
      .catch(() => null);
  }
  return keyP;
}

export async function enabled() {
  return Boolean(await mapsKey());
}

// Google's inline bootstrap loader (Dynamic Library Import), which the Places UI Kit requires.
function bootstrap(g) {
  /* eslint-disable */
  (g=>{var h,a,k,p="The Google Maps JavaScript API",c="google",l="importLibrary",q="__ib__",m=document,b=window;b=b[c]||(b[c]={});var d=b.maps||(b.maps={}),r=new Set,e=new URLSearchParams,u=()=>h||(h=new Promise(async(f,n)=>{await (a=m.createElement("script"));e.set("libraries",[...r]+"");for(k in g)e.set(k.replace(/[A-Z]/g,t=>"_"+t[0].toLowerCase()),g[k]);e.set("callback",c+".maps."+q);a.src=`https://maps.${c}apis.com/maps/api/js?`+e;d[q]=f;a.onerror=()=>h=n(Error(p+" could not load."));a.nonce=m.querySelector("script[nonce]")?.nonce||"";m.head.append(a)}));d[l]?console.warn(p+" only loads once. Ignoring:",g):d[l]=(f,...n)=>r.add(f)&&u().then(()=>d[l](f,...n))})(g);
  /* eslint-enable */
}

function places() {
  if (!libP) {
    libP = mapsKey().then((key) => {
      if (!key) throw new Error('no key');
      if (!window.google?.maps?.importLibrary) bootstrap({ key, v: 'weekly', language: 'es', region: 'ES' });
      return window.google.maps.importLibrary('places');
    }).catch((e) => { libP = null; throw e; });
  }
  return libP;
}

// What to ask Google for each kind of place, most specific first.
const QUERIES = {
  picnic: (n) => [`Área recreativa ${n}`, n],
  beach: (n) => (/^(playa|charco|cala|caleta|piscina)/i.test(n) ? [n] : [`Playa ${n}`, n]),
};

// Google place ID for one of our places, or null. Cached for 90 days (misses for 7).
export async function placeId(item, kind = 'picnic') {
  const k = `gpid:${kind}:${item.id}`;
  const hit = store.get(k);
  if (hit && hit.exp > Date.now()) return hit.id;
  const { Place } = await places();
  const d = 0.012; // ~1.3 km
  const bounds = { south: item.lat - d, west: item.lon - d, north: item.lat + d, east: item.lon + d };
  let id = null;
  for (const textQuery of (QUERIES[kind] || QUERIES.picnic)(item.name)) {
    const { places: found } = await Place.searchByText({
      textQuery, fields: ['id'], locationRestriction: bounds, maxResultCount: 1, language: 'es', region: 'es',
    });
    if (found?.length) { id = found[0].id; break; }
  }
  store.set(k, { id, exp: Date.now() + (id ? 90 : 7) * 864e5 });
  return id;
}

// ---------- Google score, for sorting ----------
// Rating and review count read through the Places API (a "Place Details Enterprise" request, 1,000 free a
// month). The user's choice, knowing Google's EEA terms don't list sorting by rating as a permitted use.
// Each phone keeps a score for 30 days and only fetches when "Google score" sorting is chosen, so two
// people stay well under the free allowance (~200 places).
const SCORE_DAYS = 30;
export function cachedScore(item, kind) {
  const hit = store.get(`gsc:${kind}:${item.id}`);
  return hit && hit.exp > Date.now() ? hit : null;
}

async function score(item, kind) {
  const hit = cachedScore(item, kind);
  if (hit) return hit.v;
  const id = await placeId(item, kind);
  let v = null;
  if (id) {
    const { Place } = await places();
    const pl = new Place({ id });
    await pl.fetchFields({ fields: ['rating', 'userRatingCount'] });
    if (pl.rating != null) v = { r: pl.rating, n: pl.userRatingCount || 0 };
  }
  store.set(`gsc:${kind}:${item.id}`, { v, exp: Date.now() + SCORE_DAYS * 864e5 });
  return v;
}

// Fetches missing scores, 6 at a time; onProgress(done, total) after each one.
export async function scores(items, kind, onProgress) {
  const todo = items.filter((it) => !cachedScore(it, kind));
  let done = 0;
  const run = async () => {
    while (todo.length) {
      const it = todo.shift();
      try { await score(it, kind); } catch (e) { console.warn('Google score', it.name, e.message || e); }
      onProgress?.(++done, done + todo.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, run));
  return done;
}

// Sort key: the rating pulled towards 4.3 for places with few reviews, so a 5.0 from 3 reviews
// doesn't outrank a 4.7 from 2,000. Places Google doesn't know sort last.
export function sortValue(item, kind) {
  const v = cachedScore(item, kind)?.v;
  return v ? (v.r * v.n + 4.3 * 15) / (v.n + 15) : -1;
}

function element(tag, id, parts) {
  const el = document.createElement(tag);
  const req = document.createElement('gmp-place-details-place-request');
  req.setAttribute('place', id);
  el.append(req);
  if (parts === 'all') el.append(document.createElement('gmp-place-all-content'));
  else {
    const cfg = document.createElement('gmp-place-content-config');
    for (const p of parts) cfg.append(document.createElement(p));
    el.append(cfg);
  }
  return el;
}

// Shows `msg` in `box` when the element reports an error or still has nothing after 12 s.
function watch(el, box, onFail) {
  let done = false;
  const fail = (why) => { if (!done) { done = true; onFail(why); } };
  el.addEventListener('gmp-load', () => { done = true; });
  el.addEventListener('gmp-error', () => fail(googleError() || 'Google reported an error'));
  setTimeout(() => { if (!done && el.getBoundingClientRect().height < 20) fail(googleError() || 'Google sent nothing back'); }, 12000);
}

// Full Google card (rating first, then photos, hours, reviews) for a detail page.
export async function card(box, item, onFail, kind = 'picnic') {
  try {
    const id = await placeId(item, kind);
    if (!id) return false;
    await places();
    const el = element('gmp-place-details', id, 'all');
    box.replaceChildren(el);
    watch(el, box, onFail);
    return true;
  } catch (e) {
    onFail(googleError() || e.message || String(e));
    return true;
  }
}

// One-line Google rating for a list row: name, stars and review count, nothing else.
export async function ratingLine(box, item, kind = 'picnic') {
  try {
    const id = await placeId(item, kind);
    if (!id) return;
    await places();
    const el = element('gmp-place-details-compact', id, ['gmp-place-rating']);
    el.setAttribute('orientation', 'horizontal');
    el.setAttribute('truncation-preferred', '');
    el.addEventListener('gmp-error', () => box.replaceChildren()); // no big error box in the list
    box.replaceChildren(el);
  } catch { /* the list works without it */ }
}

// Link that opens the place in the Google Maps app or site.
export function mapsLink(item, id) {
  const q = encodeURIComponent(`${item.name}, ${item.muni || 'Tenerife'}`);
  return id ? `https://www.google.com/maps/search/?api=1&query=${q}&query_place_id=${encodeURIComponent(id)}`
    : `https://www.google.com/maps/search/?api=1&query=${q}`;
}
