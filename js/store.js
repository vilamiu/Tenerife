// localStorage wrapper. Every read and write is guarded: private windows and full storage must not break the app.
const NS = 'tf:';
export const store = {
  get(k, d) {
    try { const v = localStorage.getItem(NS + k); return v == null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(NS + k, JSON.stringify(v)); return true; } catch { return false; }
  },
  del(k) {
    try { localStorage.removeItem(NS + k); } catch { /* ignore */ }
  },
};

// My ratings, keyed "trail:<id>" / "beach:<id>": { score: 1-10 | null, note: string, at: ISO date }.
export function mine(kind, id) {
  return store.get('mine', {})[`${kind}:${id}`] || null;
}
export function setMine(kind, id, patch) {
  const all = store.get('mine', {});
  const k = `${kind}:${id}`;
  const next = { ...(all[k] || {}), ...patch, at: new Date().toISOString() };
  if (!next.score && !(next.note || '').trim()) delete all[k];
  else all[k] = next;
  store.set('mine', all);
  return all[k] || null;
}
