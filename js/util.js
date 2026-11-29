// Small DOM and formatting helpers. h() builds elements; strings are always set as text, never as HTML.
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only for trusted inline SVG icons below
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export const fold = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

const nf1 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
export const km = (v) => (v == null ? null : `${nf1.format(v)} km`);
export const m = (v) => (v == null ? null : `${nf0.format(v)} m`);

// Waymark colour class from a trail code: GR red/white, PR yellow/white, SL green/white.
export function markClass(code) {
  const c = String(code || '').toUpperCase().replace(/[^A-Z]/g, '');
  if (c.startsWith('GR')) return 'gr';
  if (c.startsWith('PR')) return 'pr';
  if (c.startsWith('SL')) return 'sl';
  return '';
}

export const KIND = { walk: 'On foot', bike: 'Bike & horse', horse: 'Horse', motor: '4x4 track' };
// Cabildo "modalidad": how the route runs.
export const SHAPE = { Lineal: 'One way', Circular: 'Loop', 'Derivación': 'Branch', Enlace: 'Link between trails', Variante: 'Variant' };
export const SURFACE = { sand: 'Sand', pebbles: 'Pebbles', gravel: 'Gravel', rocks: 'Rocks', concrete: 'Concrete / pool' };

export function yesNo(v) {
  if (v == null || v === '') return null;
  const s = String(v).toLowerCase();
  if (['yes', 'designated', 'permissive', 'leashed'].includes(s)) return s === 'leashed' ? 'Yes, on a lead' : 'Yes';
  if (['no', 'none'].includes(s)) return 'No';
  if (s === 'seasonal') return 'Seasonal';
  if (s === 'limited') return 'Limited';
  return v;
}

export const icon = {
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  wave: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M2 15c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/><path d="M2 19c2.5 0 2.5-2 5-2s2.5 2 5 2 2.5-2 5-2 2.5 2 5 2"/><circle cx="16" cy="7" r="3"/></svg>',
  route: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M8 19h7a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h7"/></svg>',
  map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/></svg>',
  tent: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20 12 5l9 15z"/><path d="M12 5v15M9 20l3-5 3 5"/></svg>',
  picnic: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9h16M7 9l-3 11M17 9l3 11M3 15h18"/><path d="M9 4c0 1.5 1 1.5 1 3M13 4c0 1.5 1 1.5 1 3"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
};
