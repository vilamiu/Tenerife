// Links to each place's own page on Tenerife ON (the Cabildo's site for status, closures and bookings).
// Its addresses don't follow the names, so the known ones are listed here (checked December 2026).
// Anything not listed gets a web search limited to tenerifeon.es instead of the site's homepage.
import { fold } from './util.js';

const EN = 'https://www.tenerifeon.es/en/facilities/recreational-area/';
const ALL_AREAS = 'https://www.tenerifeon.es/equipamientos/area-recreativa'; // the Cabildo's list of all recreation areas

const PICNIC = {
  'arenas negras': EN + 'arenas-negras',
  'chanajiga': EN + 'chanajiga-campsite',
  'chio': EN + 'chio',
  'el contador': EN + 'el-contador-recreational-area',
  'el lagar': EN + 'el-lagar-recreational-area',
  'hoya del abade': EN + 'hoya-del-abade-recreational-area',
  'la caldera': EN + 'la-caldera',
  'la quebrada': EN + 'la-quebrada-recreational-area',
  'la tahona': EN + 'la-tahona-recreational-area',
  'las hayas': EN + 'las-hayas-recreational-area',
  'las lajas': EN + 'las-lajas',
  'las raices': 'https://www.tenerifeon.es/equipamientos/area-recreativa/las-raices',
  'llano de los viejos': EN + 'llano-de-los-viejos-recreational-area',
  'lomo de la jara': EN + 'lomo-la-jara-recreational-area',
  'los pedregales': EN + 'los-pedregales-recreational-area',
  'ramon caminero': EN + 'ramon-caminero-recreational-area',
  // No page of their own found yet: the list of all recreation areas includes them.
  'lagunetilla chica': ALL_AREAS,
  'las calderetas': ALL_AREAS,
  'los frailes': ALL_AREAS,
  'san jose de los llanos': ALL_AREAS,
};

const CAMP = {
  'arenas negras|tents': 'https://tenerifeon.es/en/facilities/camping-area/arenas-negras-campsite',
  'arenas negras|caravans': 'https://www.tenerifeon.es/en/facilities/zona-de-caravanas-en/arenas-negras-motorhome-area',
};

const search = (q) => `https://www.google.com/search?q=${encodeURIComponent(`site:tenerifeon.es ${q}`)}`;

// { url, direct } for a picnic area or campsite; kind is 'tents' | 'caravans' | ... for camping.
export function placeLink(p, cat, kind) {
  const n = fold(p.name).trim();
  const url = cat === 'picnic' ? PICNIC[n] : CAMP[`${n}|${kind}`];
  if (url) return { url, direct: true };
  return { url: search(`"${p.name}" ${cat === 'picnic' ? 'área recreativa' : 'acampada'}`), direct: false };
}

// Trails: Tenerife ON titles them "PR TF 43.5 Name", so search on code and name.
export function trailLink(t) {
  const code = (t.code || '').replace(/-/g, ' ');
  return { url: search(`"${code || t.name}" ${code ? t.name : ''}`.trim()), direct: false };
}
