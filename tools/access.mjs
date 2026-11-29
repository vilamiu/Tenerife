// Build data/access.json for the sign-in gate (same format as Cinema's). Emails are stored only as salted SHA-256 hashes.
// The default salt is Cinema's, so the same two accounts produce the same hashes in both apps.
// The Google client id is Cinema's too: both apps live on https://vilamiu.github.io, the origin Google checks.
// Usage: node tools/access.mjs --client-id <id>.apps.googleusercontent.com \
//          --user admin:someone@gmail.com --user viewer:other@gmail.com [--salt cinema-v1]
import { webcrypto as crypto } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const users = args.flatMap((a, i) => (a === '--user' ? [args[i + 1]] : []));
const clientId = get('--client-id'), salt = get('--salt') || 'cinema-v1';
if (!clientId || !users.length) { console.error('need --client-id and at least one --user role:email'); process.exit(1); }

const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

const out = { googleClientId: clientId, salt, users: [] };
for (const u of users) {
  const [role, raw] = u.split(':');
  const email = (raw || '').trim().toLowerCase();
  if (!['admin', 'viewer'].includes(role) || !email.includes('@')) { console.error('bad --user ' + u); process.exit(1); }
  out.users.push({ id: hex(await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${email}`))), role });
}
const path = fileURLToPath(new URL('../data/access.json', import.meta.url));
writeFileSync(path, JSON.stringify(out, null, 1) + '\n');
console.log('wrote', path, out.users.map((u) => u.role).join(', '));
