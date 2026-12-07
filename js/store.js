// Where the control panel and phone remote keep their data.
//
// ServerStore: the site's /api (Azure Static Web Apps + Blob Storage). Shared by
//              every device, so the phone and the PC see the same match.
// LocalStore:  IndexedDB in this browser. Used when there's no API, for example
//              when running from a plain local web server.

import * as db from './db.js';
import { KEYS } from './state.js';

const POLL_MS = 2500;
const SAVE_DELAY_MS = 250;

export async function openStore() {
  let res = null;
  try { res = await fetch('/api/data', { cache: 'no-store' }); } catch { /* offline or no API */ }
  if (res?.ok) {
    let body = null;
    try { body = await res.json(); } catch { /* not JSON: no API */ }
    if (body) {
      const store = new ServerStore(body);
      await store.checkSession();
      return store;
    }
  }
  let warning = null;
  if (res && res.status !== 404 && res.status !== 405) {
    let detail = '';
    try { detail = (await res.json()).error || ''; } catch { /* ignore */ }
    warning = `Server storage isn't working (${res.status}${detail ? ': ' + detail : ''}). Saving in this browser only.`;
  }
  const store = new LocalStore(warning);
  await store.init();
  return store;
}

class LocalStore {
  constructor(warning) {
    this.mode = 'local';
    this.warning = warning;
    this.docs = {};
    this.loggedIn = true; // nothing to log in to
  }

  async init() {
    for (const key of KEYS) this.docs[key] = await db.get(key);
  }

  save(key, value) {
    this.docs[key] = value;
    db.set(key, value).catch(err => this.onError?.(`Could not save: ${err.message}`));
  }

  async storeImage(dataUrl) { return dataUrl; }
  discardImage() {}
  onRemoteChange() {}
  flush() {}
}

class ServerStore {
  constructor(body) {
    this.mode = 'server';
    this.warning = null;
    this.docs = body.docs || {};
    this.revs = body.revs || {};
    this.pending = new Map();   // key -> value waiting to be sent
    this.inflight = new Set();  // keys currently being sent
    this.timers = new Map();
    this.listeners = [];
    this.pollTimer = null;
    this.loggedIn = false;
    this.user = null;
    window.addEventListener('pagehide', () => this.flush());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flush();
      else this.poll();
    });
  }

  async checkSession() {
    try {
      const res = await fetch('/api/session', { cache: 'no-store' });
      const body = await res.json();
      this.loggedIn = !!body.loggedIn;
      this.user = body.user || null;
    } catch {
      this.loggedIn = false;
    }
    return this.loggedIn;
  }

  async login(username, password) {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    let body = {};
    try { body = await res.json(); } catch { /* ignore */ }
    if (!res.ok) throw new Error(body.error || `Login failed (${res.status})`);
    this.loggedIn = true;
    this.user = body.user;
    for (const key of this.pending.keys()) this.send(key); // retry anything that failed while signed out
  }

  async logout() {
    await fetch('/api/logout', { method: 'POST' }).catch(() => {});
    this.loggedIn = false;
    this.user = null;
  }

  authFailed() {
    this.loggedIn = false;
    this.onAuthRequired?.();
    return new Error('You are logged out. Log in again to save changes.');
  }

  save(key, value) {
    this.docs[key] = value;
    this.pending.set(key, value);
    clearTimeout(this.timers.get(key));
    this.timers.set(key, setTimeout(() => this.send(key), SAVE_DELAY_MS));
  }

  async send(key, keepalive = false) {
    if (!this.pending.has(key)) return;
    if (this.inflight.has(key)) { // wait for the previous save of this key
      this.timers.set(key, setTimeout(() => this.send(key), SAVE_DELAY_MS));
      return;
    }
    const value = this.pending.get(key);
    this.pending.delete(key);
    this.inflight.add(key);
    const body = JSON.stringify({ value });
    try {
      const res = await fetch(`/api/data/${key}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'manual',
        keepalive: keepalive && body.length < 60000,
      });
      if (res.status === 401) {
        this.pending.set(key, this.pending.get(key) ?? value);
        this.authFailed();
        return; // sent again after logging in
      }
      if (!res.ok) {
        let msg = `${res.status}`;
        try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
        throw new Error(msg);
      }
      const { updatedAt } = await res.json();
      this.revs[key] = updatedAt;
    } catch (err) {
      if (!this.pending.has(key)) this.pending.set(key, value); // keep it for the retry
      this.onError?.(`Not saved to server: ${err.message}`);
      clearTimeout(this.timers.get(key));
      this.timers.set(key, setTimeout(() => this.send(key), 5000));
    } finally {
      this.inflight.delete(key);
    }
  }

  flush() {
    for (const key of [...this.pending.keys()]) {
      clearTimeout(this.timers.get(key));
      this.send(key, true);
    }
  }

  async storeImage(dataUrl) {
    const res = await fetch('/api/images', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataUrl }),
      redirect: 'manual',
    });
    if (res.status === 401) throw this.authFailed();
    if (!res.ok) {
      let msg = `Upload failed (${res.status})`;
      try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    return (await res.json()).url;
  }

  discardImage(url) {
    if (typeof url === 'string' && url.startsWith('/api/images/')) {
      fetch(url, { method: 'DELETE', redirect: 'manual' }).catch(() => {});
    }
  }

  // Calls back with the list of keys another device changed.
  onRemoteChange(callback) {
    this.listeners.push(callback);
    if (!this.pollTimer) this.pollTimer = setTimeout(() => this.poll(), POLL_MS);
  }

  async poll() {
    clearTimeout(this.pollTimer);
    try {
      const res = await fetch('/api/data', { cache: 'no-store' });
      if (res.ok) {
        const body = await res.json();
        const changed = [];
        for (const key of KEYS) {
          const rev = body.revs?.[key] || 0;
          if (rev > (this.revs[key] || 0) && !this.pending.has(key) && !this.inflight.has(key)) {
            this.docs[key] = body.docs[key];
            this.revs[key] = rev;
            changed.push(key);
          }
        }
        if (changed.length) this.listeners.forEach(cb => cb(changed));
      }
    } catch { /* try again next time */ }
    if (this.listeners.length) this.pollTimer = setTimeout(() => this.poll(), POLL_MS);
  }
}
