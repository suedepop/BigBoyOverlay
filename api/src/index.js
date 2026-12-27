// Storage API for Big Boy Overlay.
//
// Everything lives in one Azure Blob Storage container:
//   data.json        settings, on-air match, saved matches, player library, ad library, ad pages
//   images/<uuid>    player photos, ads and logo
//
// Reads are public (the OBS overlay needs them). Every write needs a session
// cookie, which POST /api/login sets when the username and password match the
// ADMIN_USERNAME / ADMIN_PASSWORD app settings.

const { app } = require('@azure/functions');
const { BlobServiceClient } = require('@azure/storage-blob');
const crypto = require('crypto');
const { readProduct } = require('./product');

const KEYS = new Set(['settings', 'match', 'matches', 'players', 'ads', 'adPages']);
const CONTAINER = process.env.STORAGE_CONTAINER || 'bigboy-overlay';
const DATA_BLOB = 'data.json';
const MAX_DOC_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let containerPromise = null;
function getContainer() {
  if (!containerPromise) {
    containerPromise = (async () => {
      const conn = process.env.STORAGE_CONNECTION_STRING;
      if (!conn) throw new Error('The STORAGE_CONNECTION_STRING app setting is missing.');
      const container = BlobServiceClient.fromConnectionString(conn).getContainerClient(CONTAINER);
      await container.createIfNotExists();
      return container;
    })().catch(err => { containerPromise = null; throw err; });
  }
  return containerPromise;
}

// ---------------------------------------------------------------------------
// Login sessions: a signed cookie, no database needed
// ---------------------------------------------------------------------------

const COOKIE = 'bbo_session';
const SESSION_DAYS = 30;

function sessionKey() {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return null;
  // Changing the password (or SESSION_SECRET) signs everyone out.
  return crypto.createHash('sha256').update(`${process.env.SESSION_SECRET || ''}|${password}`).digest();
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', sessionKey()).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

function sessionUser(request) {
  const key = sessionKey();
  const token = readCookie(request, COOKIE);
  if (!key || !token) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', key).update(body).digest('base64url');
  if (!safeEqual(mac, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return payload.exp > Date.now() ? payload.u : null;
  } catch {
    return null;
  }
}

const isAdmin = request => !!sessionUser(request);

const json = (status, body) => ({ status, jsonBody: body, headers: { 'Cache-Control': 'no-store' } });
const forbidden = () => json(401, { error: 'Please log in.' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// POST /api/login  body: { username, password }
app.http('login', {
  route: 'login',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async request => {
    const user = process.env.ADMIN_USERNAME || 'admin';
    if (!sessionKey()) return json(500, { error: 'Login is not set up: add the ADMIN_PASSWORD app setting in Azure.' });
    let body;
    try { body = await request.json(); } catch { body = {}; }
    const ok = safeEqual(body?.username ?? '', user) & safeEqual(body?.password ?? '', process.env.ADMIN_PASSWORD);
    if (!ok) {
      await sleep(1500); // slow down password guessing
      return json(401, { error: 'Wrong username or password.' });
    }
    const exp = Date.now() + SESSION_DAYS * 864e5;
    return {
      ...json(200, { loggedIn: true, user }),
      cookies: [{
        name: COOKIE,
        value: sign({ u: user, exp }),
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'Lax',
        maxAge: SESSION_DAYS * 86400,
      }],
    };
  },
});

// POST /api/logout
app.http('logout', {
  route: 'logout',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async () => ({
    ...json(200, { loggedIn: false }),
    cookies: [{ name: COOKIE, value: '', path: '/', httpOnly: true, secure: true, sameSite: 'Lax', maxAge: 0 }],
  }),
});

// GET /api/session -> { loggedIn, user }
app.http('session', {
  route: 'session',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async request => {
    const user = sessionUser(request);
    return json(200, { loggedIn: !!user, user });
  },
});

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks);
}

async function readData(container) {
  try {
    const res = await container.getBlockBlobClient(DATA_BLOB).download();
    const text = (await streamToBuffer(res.readableStreamBody)).toString('utf8');
    return { data: JSON.parse(text || '{}'), etag: res.etag };
  } catch (err) {
    if (err.statusCode === 404) return { data: {}, etag: null };
    throw err;
  }
}

function toResponse(data) {
  const docs = {};
  const revs = {};
  for (const key of KEYS) {
    if (data[key]) {
      docs[key] = data[key].value;
      revs[key] = data[key].updatedAt || 0;
    }
  }
  return { docs, revs };
}

function errorResponse(context, err) {
  context.error(err);
  return json(500, { error: err.message || 'Server error' });
}

// GET /api/data: everything except images (public, polled by the overlay)
app.http('getData', {
  route: 'data',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    try {
      const { data } = await readData(await getContainer());
      return json(200, toResponse(data));
    } catch (err) { return errorResponse(context, err); }
  },
});

// PUT /api/data/{key}  body: { value }
// Replaces one section. The read-modify-write is guarded by the blob's ETag,
// so the phone and the control panel can save at the same time.
app.http('putData', {
  route: 'data/{key}',
  methods: ['PUT'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    if (!isAdmin(request)) return forbidden();
    const key = request.params.key;
    if (!KEYS.has(key)) return json(400, { error: `Unknown section "${key}".` });

    let body;
    try { body = await request.json(); } catch { return json(400, { error: 'Body must be JSON.' }); }
    if (!body || !('value' in body)) return json(400, { error: 'Body must contain "value".' });
    if (Buffer.byteLength(JSON.stringify(body.value)) > MAX_DOC_BYTES) {
      return json(413, { error: 'That section is too large. Images must be uploaded separately.' });
    }

    try {
      const container = await getContainer();
      const blob = container.getBlockBlobClient(DATA_BLOB);
      for (let attempt = 0; attempt < 6; attempt++) {
        const { data, etag } = await readData(container);
        const updatedAt = Math.max(Date.now(), (data[key]?.updatedAt || 0) + 1);
        data[key] = { value: body.value, updatedAt };
        const text = JSON.stringify(data);
        try {
          await blob.upload(text, Buffer.byteLength(text), {
            blobHTTPHeaders: { blobContentType: 'application/json' },
            conditions: etag ? { ifMatch: etag } : { ifNoneMatch: '*' },
          });
          return json(200, { key, updatedAt });
        } catch (err) {
          if (err.statusCode === 412 || err.statusCode === 409) continue; // someone else saved first: retry
          throw err;
        }
      }
      return json(409, { error: 'Too many saves at once, please try again.' });
    } catch (err) { return errorResponse(context, err); }
  },
});

// POST /api/images  body: { dataUrl }  ->  { url }
app.http('postImage', {
  route: 'images',
  methods: ['POST'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    if (!isAdmin(request)) return forbidden();
    let body;
    try { body = await request.json(); } catch { return json(400, { error: 'Body must be JSON.' }); }
    const match = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(body?.dataUrl || '');
    if (!match) return json(400, { error: 'dataUrl must be a base64 image data URL.' });
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length > MAX_IMAGE_BYTES) return json(413, { error: 'Images must be 5 MB or smaller.' });

    try {
      const id = crypto.randomUUID();
      await (await getContainer()).getBlockBlobClient(`images/${id}`).uploadData(bytes, {
        blobHTTPHeaders: { blobContentType: match[1] },
      });
      return json(201, { url: `/api/images/${id}` });
    } catch (err) { return errorResponse(context, err); }
  },
});

// GET /api/images/{id}: public; ids never change, so browsers may cache forever
app.http('getImage', {
  route: 'images/{id}',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const id = request.params.id;
    if (!IMAGE_ID.test(id)) return { status: 404 };
    try {
      const res = await (await getContainer()).getBlockBlobClient(`images/${id}`).download();
      return {
        status: 200,
        body: await streamToBuffer(res.readableStreamBody),
        headers: {
          'Content-Type': res.contentType || 'application/octet-stream',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      };
    } catch (err) {
      if (err.statusCode === 404) return { status: 404 };
      return errorResponse(context, err);
    }
  },
});

// DELETE /api/images/{id}
app.http('deleteImage', {
  route: 'images/{id}',
  methods: ['DELETE'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    if (!isAdmin(request)) return forbidden();
    const id = request.params.id;
    if (!IMAGE_ID.test(id)) return json(400, { error: 'Bad image id.' });
    try {
      await (await getContainer()).getBlockBlobClient(`images/${id}`).deleteIfExists();
      return { status: 204 };
    } catch (err) { return errorResponse(context, err); }
  },
});

// ---------------------------------------------------------------------------
// OBS scene relay: two tiny blobs, so a scene switch is one small write and the
// control panel in OBS can check often (data.json is larger, and every save rewrites it).
//   obs/command  { id, scene, action }    a scene to put live (or an instant replay), from any device
//   obs/state    { scenes, live }         OBS's scenes, from the control panel in OBS
// The server stamps each write with `at`, and each read with `now`, so the age of the
// state doesn't depend on any device's clock. Logged-in only.
// ---------------------------------------------------------------------------

const OBS_BLOBS = { command: 'obs-command.json', state: 'obs-state.json' };
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function cleanObs(which, v) {
  if (!v || typeof v !== 'object') return null;
  if (which === 'command') return { id: str(v.id, 40), scene: str(v.scene, 200), action: str(v.action, 20) }; // action: '' | 'replay' | 'replay-stop'
  const scenes = Array.isArray(v.scenes) ? v.scenes.slice(0, 200).map(s => str(s, 200)) : [];
  return { scenes, live: str(v.live, 200) };
}

// GET /api/obs/{command|state}
app.http('obsGet', {
  route: 'obs/{which}',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const name = OBS_BLOBS[request.params.which];
    if (!name) return json(404, { error: 'Not found' });
    if (!isAdmin(request)) return forbidden();
    try {
      const blob = (await getContainer()).getBlockBlobClient(name);
      let value = null;
      try {
        value = JSON.parse((await blob.downloadToBuffer()).toString('utf8'));
      } catch (err) {
        if (err.statusCode !== 404) throw err;
      }
      return json(200, { value, now: Date.now() });
    } catch (err) { return errorResponse(context, err); }
  },
});

// PUT /api/obs/{command|state}  body: { value }
app.http('obsPut', {
  route: 'obs/{which}',
  methods: ['PUT'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    const which = request.params.which;
    const name = OBS_BLOBS[which];
    if (!name) return json(404, { error: 'Not found' });
    if (!isAdmin(request)) return forbidden();
    let body;
    try { body = await request.json(); } catch { return json(400, { error: 'Body must be JSON.' }); }
    const value = cleanObs(which, body?.value);
    if (!value) return json(400, { error: 'Body must contain "value".' });
    value.at = Date.now();
    try {
      const text = JSON.stringify(value);
      await (await getContainer()).getBlockBlobClient(name).upload(text, Buffer.byteLength(text), {
        blobHTTPHeaders: { blobContentType: 'application/json' },
      });
      return json(200, { at: value.at });
    } catch (err) { return errorResponse(context, err); }
  },
});

// GET /api/product?url=<store link>  ->  { url, name, price, image }
// Reads a product from a bigboytourneys.com store page for the ad pages (browsers can't
// read another site's pages themselves). Logged-in only, and only store links.
app.http('product', {
  route: 'product',
  methods: ['GET'],
  authLevel: 'anonymous',
  handler: async (request, context) => {
    if (!isAdmin(request)) return forbidden();
    try {
      return json(200, await readProduct(request.query.get('url')));
    } catch (err) {
      if (err.status) return json(err.status, { error: err.message });
      return errorResponse(context, err);
    }
  },
});
