// Loads the files built by tools/build_data.py. Each file is fetched once per visit.
// Missing files (before the first data run) resolve to null so the page can say so instead of breaking.
const cache = new Map();

function load(path) {
  if (!cache.has(path)) {
    cache.set(path, fetch(path, { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null));
  }
  return cache.get(path);
}

export const trails = () => load('data/trails.json');
export const trailLines = () => load('data/trails.geojson');
export const beaches = () => load('data/beaches.json');
export const places = () => load('data/places.json');
export const meta = () => load('data/meta.json');

export async function trailById(id) {
  const d = await trails();
  return d?.items.find((t) => t.id === id) || null;
}
export async function beachById(id) {
  const d = await beaches();
  return d?.items.find((b) => b.id === id) || null;
}
export async function placeById(id) {
  const d = await places();
  return d?.items.find((p) => p.id === id) || null;
}
