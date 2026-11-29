// Sign-in gate, the same as Cinema's. Google Identity Services returns a signed ID token; the app reads the email
// from it and checks a salted SHA-256 of it against data/access.json. Roles: "admin" (everything) and
// "viewer" (browse only, no rating). This keeps other people out of the app, but it runs in the browser:
// on GitHub Pages the code and the (public, open-data) data files stay readable to anyone who asks for them.
// Without data/access.json the gate is off.
import { store } from './store.js';
import { h } from './util.js';

const SESSION_DAYS = 60;
let session = null;

export const role = () => session?.role || 'admin';
export const isAdmin = () => role() === 'admin';
export const currentUser = () => session;

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function emailId(email, salt) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${email.trim().toLowerCase()}`)));
}

function decodeJwt(token) {
  const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(part.padEnd(part.length + ((4 - (part.length % 4)) % 4), '='));
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
}

function loadGis() {
  if (window.google?.accounts?.id) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = res; s.onerror = () => rej(new Error('Could not load Google sign-in. Check your connection and reload.'));
    document.head.append(s);
  });
}

function applyRole() {
  document.body.classList.toggle('viewer', role() === 'viewer');
  const out = document.getElementById('signOut');
  if (out) out.hidden = !session;
}

export function signOut() {
  store.del('session');
  try { window.google?.accounts?.id?.disableAutoSelect(); } catch { /* ignore */ }
  location.replace(location.pathname);
}

// Resolves once someone allowed is signed in (or at once when the gate is not configured).
export async function ensureSignedIn() {
  let access;
  try { access = await (await fetch('data/access.json', { cache: 'no-cache' })).json(); } catch { access = null; }
  if (!access?.googleClientId || !access.users?.length) { session = null; applyRole(); return; }

  const saved = store.get('session');
  if (saved && saved.exp > Date.now() && access.users.some((u) => u.id === saved.id && u.role === saved.role)) {
    session = saved; applyRole();
    return;
  }
  store.del('session');

  document.body.classList.add('locked');
  const msg = h('p', { class: 'gate-msg', role: 'status' });
  const btn = h('div', { class: 'gate-btn' });
  const gate = h('main', { class: 'gate', id: 'gate' },
    h('div', { class: 'gate-card' },
      h('div', { class: 'mark gate-mark' },
        h('span', { html: '<svg viewBox="0 0 32 20" aria-hidden="true"><path d="M1 19 12 2l4.5 6.5L20 4l11 15z" class="peak"/><path d="M10 5.2 12 2l2.4 3.5-2 1.6z" class="snow"/></svg>' }),
        h('span', {}, 'Tenerife')),
      h('p', { class: 'gate-lede' }, 'Private. Sign in with an invited Google account.'),
      btn, msg));
  document.body.append(gate);

  await new Promise((resolve) => {
    const onCredential = async ({ credential }) => {
      msg.textContent = 'Checking…'; msg.classList.remove('err');
      try {
        const claims = decodeJwt(credential);
        if (claims.aud !== access.googleClientId || !claims.email_verified || claims.exp * 1000 < Date.now()) throw new Error('bad token');
        const id = await emailId(claims.email, access.salt);
        const user = access.users.find((u) => u.id === id);
        if (!user) {
          msg.textContent = `${claims.email} doesn't have access.`; msg.classList.add('err');
          try { window.google.accounts.id.disableAutoSelect(); } catch { /* ignore */ }
          return;
        }
        session = { id, role: user.role, name: claims.given_name || claims.name || '', exp: Date.now() + SESSION_DAYS * 864e5 };
        store.set('session', session);
        gate.remove(); document.body.classList.remove('locked'); applyRole();
        resolve();
      } catch {
        msg.textContent = 'Sign-in failed. Try again.'; msg.classList.add('err');
      }
    };
    loadGis().then(() => {
      const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches;
      window.google.accounts.id.initialize({ client_id: access.googleClientId, callback: onCredential, auto_select: true, cancel_on_tap_outside: false, ux_mode: 'popup' });
      window.google.accounts.id.renderButton(btn, { theme: dark ? 'filled_black' : 'outline', size: 'large', shape: 'pill', text: 'signin_with', width: 260 });
      window.google.accounts.id.prompt();
    }).catch((e) => { msg.textContent = e.message; msg.classList.add('err'); });
  });
}
