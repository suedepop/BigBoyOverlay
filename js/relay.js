// OBS scene relay. Only a page on the OBS computer can reach OBS (ws://localhost), so the
// control panel there (usually an OBS Custom Browser Dock) relays for every other device:
//   - it reports OBS's scenes and live scene to /api/obs/state (on every change, and once
//     a minute so other devices know it's still there);
//   - it checks /api/obs/command every few hundred milliseconds, from a worker so the
//     browser doesn't slow it down when the dock is in the background, and switches OBS.
// Other devices read /api/obs/state (quickly for a few seconds after a click) and write
// /api/obs/command. Both are tiny blobs of their own, separate from data.json.

export const RELAY_HEARTBEAT_MS = 60 * 1000;
const FRESH_MS = 3 * 60 * 1000;   // no report for this long: the OBS computer is gone
const SLOW_MS = 2500;             // other devices: how often to check OBS's scenes
const FAST_MS = 250;              // ... just after a click, until OBS has switched
const FAST_FOR_MS = 10000;
const COMMAND_MS = 300;           // the OBS computer: how often to check for a click elsewhere

const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export async function getRelay(which) {
  const res = await fetch(`/api/obs/${which}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`OBS relay: ${res.status}`);
  return res.json(); // { value, now }
}

export async function putRelay(which, value) {
  const res = await fetch(`/api/obs/${which}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value }),
  });
  if (res.status === 401) throw new Error('You are logged out. Log in again to switch scenes.');
  if (!res.ok) throw new Error(`Could not reach the server to switch scenes (${res.status}).`);
  return res.json();
}

/** Another device: OBS's scenes as the OBS computer reports them, and scene requests. */
export class RelayWatcher {
  constructor(onChange) {
    this.onChange = onChange;
    this.state = { scenes: [], live: '' };
    this.age = Infinity;
    this.fastUntil = 0;
    this.timer = null;
    this.key = '';
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.started) this.poll(); });
  }

  /** True while the OBS computer is reporting in. */
  get online() {
    return this.state.scenes.length > 0 && this.age < FRESH_MS;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.poll();
  }

  async poll() {
    clearTimeout(this.timer);
    try {
      const { value, now } = await getRelay('state');
      this.state = { scenes: value?.scenes || [], live: value?.live || '' };
      this.age = value ? now - (value.at || 0) : Infinity; // both server times
      const key = JSON.stringify([this.state, this.online]);
      if (key !== this.key) {
        this.key = key;
        this.onChange();
      }
    } catch { /* try again next time */ }
    const delay = Date.now() < this.fastUntil ? FAST_MS : document.hidden ? 15000 : SLOW_MS;
    this.timer = setTimeout(() => this.poll(), delay);
  }

  /** Ask the OBS computer to put a scene live, or to run an action ('replay', 'replay-stop'). */
  async request(scene, action = '') {
    this.fastUntil = Date.now() + FAST_FOR_MS;
    await putRelay('command', { id: newId(), scene, action });
    this.poll();
  }
}

/**
 * The OBS computer: call onCommand({ id, scene }) for each scene request made elsewhere
 * from now on. Returns a function that stops watching.
 */
export async function startCommandWatch(onCommand) {
  let last = '';
  try { last = (await getRelay('command')).value?.id || ''; } catch { /* none yet */ }
  const worker = new Worker(new URL('./relay-worker.js', import.meta.url));
  worker.onmessage = e => onCommand(e.data);
  worker.postMessage({ last, ms: COMMAND_MS });
  return () => worker.terminate();
}
