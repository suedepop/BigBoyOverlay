// How the control panel gets data to the overlay.
//
// 1. Same browser (preview iframe, or both pages open in one browser):
//    BroadcastChannel + localStorage.
// 2. OBS: browser sources have their own storage, so the control panel talks
//    to OBS's built-in WebSocket server (Tools > WebSocket Server Settings)
//    and asks the obs-browser plugin to fire a DOM event inside every browser
//    source ("emit_event" vendor request). The overlay listens for that event.

export const OBS_EVENT = 'bigboy-overlay-state';
export const LS_KEY = 'bigboy-overlay:state';
const CHANNEL = 'bigboy-overlay';

const channel = 'BroadcastChannel' in window ? new BroadcastChannel(CHANNEL) : null;

export function publishLocal(payload) {
  channel?.postMessage(payload);
  try { localStorage.setItem(LS_KEY, JSON.stringify(payload)); } catch { /* quota: BroadcastChannel still works */ }
}

export function subscribe(callback) {
  channel?.addEventListener('message', e => callback(e.data));
  window.addEventListener('storage', e => {
    if (e.key === LS_KEY && e.newValue) {
      try { callback(JSON.parse(e.newValue)); } catch { /* ignore */ }
    }
  });
  window.addEventListener(OBS_EVENT, e => {
    let data = e.detail;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch { return; }
    }
    callback(data);
  });
}

export function readLocal() {
  try { return JSON.parse(localStorage.getItem(LS_KEY)); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Minimal obs-websocket v5 client
// ---------------------------------------------------------------------------

async function sha256Base64(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}

export class ObsClient extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.status = 'disconnected'; // disconnected | connecting | connected | error
    this.detail = '';
    this.pending = new Map();
    this.nextId = 1;
    this.wanted = false;
    this.retryTimer = null;
  }

  connect({ host, port, password }) {
    this.cfg = { host: host || 'localhost', port: port || 4455, password: password || '' };
    this.wanted = true;
    clearTimeout(this.retryTimer);
    this.ws?.close();
    this.open();
  }

  disconnect() {
    this.wanted = false;
    clearTimeout(this.retryTimer);
    this.ws?.close();
    this.setStatus('disconnected', '');
  }

  setStatus(status, detail = '') {
    this.status = status;
    this.detail = detail;
    this.dispatchEvent(new Event('status'));
  }

  open() {
    const { host, port, password } = this.cfg;
    this.setStatus('connecting', `ws://${host}:${port}`);
    let ws;
    try {
      ws = new WebSocket(`ws://${host}:${port}`);
    } catch (err) {
      this.setStatus('error', err.message);
      return;
    }
    this.ws = ws;

    ws.onmessage = async ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.op === 0) { // Hello
        const identify = { rpcVersion: 1, eventSubscriptions: 0 };
        const auth = msg.d.authentication;
        if (auth) {
          if (!password) {
            this.wanted = false;
            this.setStatus('error', 'OBS requires a password (see Settings).');
            ws.close();
            return;
          }
          const secret = await sha256Base64(password + auth.salt);
          identify.authentication = await sha256Base64(secret + auth.challenge);
        }
        ws.send(JSON.stringify({ op: 1, d: identify }));
      } else if (msg.op === 2) { // Identified
        this.setStatus('connected', `ws://${host}:${port}`);
      } else if (msg.op === 7) { // RequestResponse
        const p = this.pending.get(msg.d.requestId);
        if (!p) return;
        this.pending.delete(msg.d.requestId);
        clearTimeout(p.timer);
        const st = msg.d.requestStatus;
        if (st.result) p.resolve(msg.d.responseData);
        else p.reject(new Error(describeError(st)));
      }
    };

    ws.onclose = ev => {
      if (this.ws !== ws) return;
      this.ws = null;
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Disconnected')); }
      this.pending.clear();
      if (ev.code === 4009) {
        this.wanted = false;
        this.setStatus('error', 'Wrong OBS WebSocket password.');
        return;
      }
      if (this.status === 'error') return;
      if (this.wanted) {
        this.setStatus('connecting', 'OBS not reachable, retrying…');
        this.retryTimer = setTimeout(() => this.open(), 3000);
      } else {
        this.setStatus('disconnected');
      }
    };
  }

  request(requestType, requestData) {
    if (this.status !== 'connected' || !this.ws) return Promise.reject(new Error('Not connected to OBS'));
    const requestId = String(this.nextId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error('OBS did not answer'));
      }, 8000);
      this.pending.set(requestId, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    });
  }

  // Fires `eventName` as a DOM CustomEvent in every OBS browser source.
  emitEvent(eventName, data) {
    return this.request('CallVendorRequest', {
      vendorName: 'obs-browser',
      requestType: 'emit_event',
      requestData: { event_name: eventName, event_data: data },
    });
  }
}

function describeError(st) {
  if (st.code === 604 || /vendor/i.test(st.comment || '')) {
    return 'OBS browser plugin not found. Use OBS 28 or newer.';
  }
  return st.comment || `OBS error ${st.code}`;
}
