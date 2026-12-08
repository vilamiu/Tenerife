// Google Maps content for a place, through Google's Places UI Kit: the only way Google's terms let
// Places content (rating, reviews, photos, hours) sit next to a non-Google map like ours for customers
// billed in the EEA. Place IDs may be stored freely, so each place's ID is looked up once with a free
// "IDs only" text search restricted to ~1.3 km around the Cabildo's coordinates, then cached on the device.
// The key lives in data/google.json ({"mapsKey": "..."}); without it this module does nothing.
import { store } from './store.js';

let keyP = null;
let libP = null;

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

function places() {
  if (!libP) {
    libP = mapsKey().then((key) => {
      if (!key) throw new Error('no key');
      if (window.google?.maps?.importLibrary) return window.google.maps.importLibrary('places');
      return new Promise((resolve, reject) => {
        window.__tfMapsReady = () => resolve(window.google.maps.importLibrary('places'));
        const s = document.createElement('script');
        s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&language=es&region=ES&callback=__tfMapsReady`;
        s.async = true;
        s.onerror = () => { libP = null; reject(new Error('Google Maps could not load')); };
        document.head.append(s);
      });
    });
  }
  return libP;
}

// Google place ID for one of our places, or null. Cached for 90 days (misses for 7).
export async function placeId(item) {
  const k = `gpid:${item.id}`;
  const hit = store.get(k);
  if (hit && hit.exp > Date.now()) return hit.id;
  const { Place } = await places();
  const d = 0.012; // ~1.3 km
  const bounds = { south: item.lat - d, west: item.lon - d, north: item.lat + d, east: item.lon + d };
  let id = null;
  for (const textQuery of [`Área recreativa ${item.name}`, item.name]) {
    const { places: found } = await Place.searchByText({
      textQuery, fields: ['id'], locationRestriction: bounds, maxResultCount: 1, language: 'es', region: 'es',
    });
    if (found?.length) { id = found[0].id; break; }
  }
  store.set(k, { id, exp: Date.now() + (id ? 90 : 7) * 864e5 });
  return id;
}

// Fills `box` with Google's place card for `item`; resolves to true when a card is shown.
export async function card(box, item) {
  try {
    const id = await placeId(item);
    if (!id) return false;
    const el = document.createElement('gmp-place-details');
    const req = document.createElement('gmp-place-details-place-request');
    req.setAttribute('place', id);
    el.append(req, document.createElement('gmp-place-all-content'));
    box.replaceChildren(el);
    return true;
  } catch (e) {
    console.warn('Google place card:', e.message || e);
    return false;
  }
}

// Link that opens the place in the Google Maps app or site.
export function mapsLink(item, id) {
  const q = encodeURIComponent(`${item.name}, ${item.muni || 'Tenerife'}`);
  return id ? `https://www.google.com/maps/search/?api=1&query=${q}&query_place_id=${encodeURIComponent(id)}`
    : `https://www.google.com/maps/search/?api=1&query=${q}`;
}
