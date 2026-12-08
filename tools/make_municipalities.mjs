// Writes data/municipalities.geojson: Tenerife's 31 municipalities from es-atlas (IGN boundaries via npm).
// The data job uses this file to give beaches, campsites and trails their municipality, so a slow
// OpenStreetMap server can no longer leave them without one. Boundaries rarely change; rerun if they do:
//   npm i es-atlas topojson-client && node tools/make_municipalities.mjs node_modules/es-atlas/es/municipalities.json
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(process.cwd() + '/');
const { feature } = require('topojson-client');

const topo = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const all = feature(topo, topo.objects.municipalities).features;
const [W, S, E, N] = [-16.95, 27.98, -16.08, 28.62]; // Tenerife
const inside = (f) => {
  let n = 0, x = 0, y = 0;
  const walk = (c) => (typeof c[0] === 'number' ? (x += c[0], y += c[1], n++) : c.forEach(walk));
  walk(f.geometry.coordinates);
  return n && x / n > W && x / n < E && y / n > S && y / n < N;
};
const round = (c) => (typeof c[0] === 'number' ? [+c[0].toFixed(5), +c[1].toFixed(5)] : c.map(round));
const out = all.filter((f) => String(f.id).startsWith('38') && inside(f)).map((f) => ({
  type: 'Feature', properties: { name: f.properties.name, ine: String(f.id) },
  geometry: { type: f.geometry.type, coordinates: round(f.geometry.coordinates) },
}));
writeFileSync(new URL('../data/municipalities.geojson', import.meta.url), JSON.stringify({ type: 'FeatureCollection', features: out }) + '\n');
console.log('municipalities:', out.length, out.map((f) => f.properties.name).join(', '));
