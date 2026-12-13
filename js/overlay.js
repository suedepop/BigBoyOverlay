import { subscribe, readLocal } from './sync.js';
import { buildPayload, withDefaults, SCENES } from './state.js';

const DEFAULT_LOGO = 'assets/logo.svg';
const CACHE_KEY = 'bigboy-overlay:overlay-cache';
const params = new URLSearchParams(location.search);
// Each scene has its own URL, so each can be its own OBS source: overlay.html?scene=brb
const SCENE = SCENES.some(s => s.id === params.get('scene')) ? params.get('scene') : 'match';

const $ = id => document.getElementById(id);
const board = $('board');
const adBox = $('ad');
const adImgs = adBox.querySelectorAll('img');

if (params.has('bg')) document.body.classList.add('checker');

let state = null;
let assets = {};
let assetsKey = null;
let lastVersion = 0;
const prevScores = { p1: null, p2: null };

// ---------------------------------------------------------------------------
// Receiving state
// ---------------------------------------------------------------------------

let lastPushAt = 0;

// Pushed straight from a control panel (OBS WebSocket or same browser).
function receive(payload) {
  if (!payload || !payload.state) return;
  if (payload.v && payload.v < lastVersion) return; // out of order
  lastVersion = payload.v || Date.now();
  lastPushAt = Date.now();
  apply(payload);
}

function apply(payload) {
  if (payload.assets) {
    assets = payload.assets;
    assetsKey = payload.assetsKey;
  }
  state = payload.state;
  render();
  saveCache();
}

let cacheTimer;
function saveCache() {
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ v: lastVersion, state, assets, assetsKey }));
    } catch { /* storage full: not critical */ }
  }, 500);
}

function loadInitial() {
  if (params.has('demo')) return demoPayload();
  let cached = null;
  try { cached = JSON.parse(localStorage.getItem(CACHE_KEY)); } catch { /* ignore */ }
  const local = readLocal();
  if (cached && local) return (local.v || 0) >= (cached.v || 0) ? local : cached;
  return local || cached;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return '';
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// Shrinks text until it fits on one line (or, with `wrap`, within two lines).
function fitText(el, max, min, wrap = false) {
  let size = max;
  el.style.fontSize = size + 'px';
  const tooBig = () => wrap ? el.scrollHeight > size * 2.1 : el.scrollWidth > el.clientWidth;
  while (size > min && tooBig()) {
    size -= 2;
    el.style.fontSize = size + 'px';
  }
}

function renderPlayer(side) {
  const p = state[side];
  const el = $(side);
  const doubles = !!state.doubles;
  el.classList.toggle('doubles', doubles);
  const [nameEl, name2El] = el.querySelectorAll('.name');
  nameEl.textContent = p.name || '';
  name2El.textContent = doubles ? p.name2 || '' : '';
  if (doubles) {
    fitText(nameEl, 32, 18);
    fitText(name2El, 32, 18);
  } else {
    fitText(nameEl, 42, 24);
  }

  el.querySelector('.race b').textContent = p.target;
  // Photos fill the slots from the outside in, so one photo always sits at the edge.
  const photos = [p.photo, doubles ? p.photo2 : null].map(id => id && assets[id]).filter(Boolean);
  el.classList.toggle('no-photo', !photos.length);
  el.classList.toggle('two-photos', photos.length === 2);
  el.querySelectorAll('.photo img').forEach((img, i) => {
    if (photos[i] && img.getAttribute('src') !== photos[i]) img.src = photos[i];
  });

  const scoreEl = el.querySelector('.score');
  scoreEl.textContent = p.score;
  if (prevScores[side] !== null && p.score > prevScores[side]) {
    scoreEl.classList.remove('bump');
    void scoreEl.offsetWidth; // restart animation
    scoreEl.classList.add('bump');
  }
  prevScores[side] = p.score;

  const target = Number(p.target) || 0;
  el.classList.toggle('winner', target > 0 && p.score >= target);
  el.classList.toggle('on-hill', target > 1 && p.score === target - 1);
}

function render() {
  if (!state) return;
  const root = document.documentElement.style;
  root.setProperty('--accent', state.accent || '#f5b301');
  root.setProperty('--scale', state.scale || 1);

  const scene = SCENE;
  const fullScreen = FULL_SCENES.has(scene);
  // The scoreboard and ads only appear on the main overlay (no ?scene=).
  board.className = `board pos-${state.position || 'bottom'} logo-${state.logoStyle || 'white'}`;
  board.classList.toggle('hidden', !state.showBoard || scene !== 'match');

  $('title').textContent = state.title || '';
  const badge = $('badge');
  if (state.mode === 'replay') {
    const date = formatDate(state.replayDate);
    badge.textContent = date ? `Tournament Replay · ${date}` : 'Tournament Replay';
    badge.className = 'tab badge-tab replay';
  } else {
    badge.textContent = 'Live';
    badge.className = 'tab badge-tab live';
  }

  const logoSrc = state.logo === 'default' ? DEFAULT_LOGO : (state.logo && assets[state.logo]);
  $('center').classList.toggle('no-logo', !logoSrc);
  const logo = $('logo');
  if (logoSrc && logo.getAttribute('src') !== logoSrc) logo.src = logoSrc;

  renderPlayer('p1');
  renderPlayer('p2');
  renderScene(scene, fullScreen, logoSrc);
  updateAds();
}

const FULL_SCENES = new Set(SCENES.filter(s => s.full).map(s => s.id));

function renderScene(scene, fullScreen, logoSrc) {
  const el = $('scene');
  if (fullScreen) {
    el.className = `scene on ${scene} logo-${state.logoStyle || 'white'}${logoSrc ? '' : ' no-logo'}`;
    const logo = $('sceneLogo');
    if (logoSrc && logo.getAttribute('src') !== logoSrc) logo.src = logoSrc;
    const text = state.scenes?.[scene] || {};
    $('sceneTitle').textContent = text.title || '';
    fitText($('sceneTitle'), 124, 64, true);
    $('sceneMessage').textContent = text.message || '';

    const team = p => [p?.name, state.doubles ? p?.name2 : ''].filter(n => String(n || '').trim()).join(' & ');
    const names = [team(state.p1), team(state.p2)].filter(Boolean);
    $('sceneMatchTitle').textContent = state.title || '';
    const players = $('sceneMatchPlayers');
    players.replaceChildren();
    if (names.length === 2) {
      const vs = document.createElement('span');
      vs.className = 'vs';
      vs.textContent = 'vs';
      players.append(names[0], vs, names[1]);
    }
    $('sceneMatch').classList.toggle('empty', !state.title && names.length < 2);
  } else {
    el.classList.remove('on');
  }

  $('replayStage').classList.toggle('on', scene === 'replay');
  $('overheadStage').classList.toggle('on', scene === 'overhead');
  $('overheadWideStage').classList.toggle('on', scene === 'overhead-logo');
  if (scene === 'overhead-logo') {
    $('sideLogoBox').className = `side-logo logo-${state.logoStyle || 'white'}${logoSrc ? '' : ' no-logo'}`;
    const side = $('sideLogo');
    if (logoSrc && side.getAttribute('src') !== logoSrc) side.src = logoSrc;
  }
  $('replayWideStage').classList.toggle('on', scene === 'replay-wide');
  const replay = scene === 'replay' || scene === 'replay-wide';
  $('replayBug').classList.toggle('on', replay);
  if (replay) $('replayText').textContent = state.scenes?.[scene]?.title || 'Instant replay';
}

// ---------------------------------------------------------------------------
// Ad rotation
// ---------------------------------------------------------------------------

let adList = [];
let adIndex = -1;
let adTimer = null;
let adFront = 0;
let adSignature = '';

function updateAds() {
  const size = Number(state.adSize) || 250;
  adBox.style.width = adBox.style.height = size + "px";

  // Ads only rotate on the main overlay, not on the scene screens.
  const list = state.showAds && SCENE === 'match' ? (state.ads || []).filter(a => assets[a.id]) : [];
  const signature = list.map(a => `${a.id}:${a.duration}:${assets[a.id].length}`).join('|') + '@' + size;
  if (signature === adSignature) return;
  adSignature = signature;

  const currentId = adList[adIndex]?.id;
  adList = list;
  clearTimeout(adTimer);

  if (!list.length) {
    adBox.hidden = true;
    adIndex = -1;
    return;
  }
  adBox.hidden = false;
  const keep = list.findIndex(a => a.id === currentId);
  adIndex = keep >= 0 ? keep - 1 : -1;
  nextAd();
}

function nextAd() {
  clearTimeout(adTimer);
  if (!adList.length) return;
  adIndex = (adIndex + 1) % adList.length;
  const ad = adList[adIndex];
  showAd(assets[ad.id]);
  adTimer = setTimeout(nextAd, Math.max(3, Number(ad.duration) || 15) * 1000);
}

function showAd(src) {
  const front = adImgs[adFront];
  const back = adImgs[1 - adFront];
  const reveal = () => {
    back.classList.add('on');
    if (front !== back) front.classList.remove('on');
    adFront = 1 - adFront;
  };
  if (front.classList.contains('on') && front.getAttribute('src') === src) return; // already showing
  if (back.getAttribute('src') === src && back.complete) { reveal(); return; }
  back.onload = reveal;
  back.onerror = () => { back.onerror = null; };
  back.src = src;
}

// ---------------------------------------------------------------------------
// Demo data (?demo, or ?demo=doubles) for checking the layout in a browser
// ---------------------------------------------------------------------------

function demoPayload() {
  const doubles = params.get('demo') === 'doubles';
  return {
    v: 1,
    state: {
      title: 'Saturday 9-Ball Open · Semifinal',
      mode: 'live',
      replayDate: '',
      doubles,
      showBoard: true,
      position: 'bottom',
      scale: 1,
      accent: '#f5b301',
      logo: 'default',
      logoStyle: 'white',
      showAds: false,
      adSize: 250,
      scenes: Object.fromEntries(SCENES.filter(s => s.id !== 'match').map(s => [s.id, { title: s.title, message: s.message }])),
      p1: { name: 'Shane Example', name2: doubles ? 'Jordan Placeholder' : '', photo: null, photo2: null, score: 6, target: 7 },
      p2: { name: 'Alex Sample', name2: doubles ? 'Sam Demo' : '', photo: null, photo2: null, score: 3, target: 5 },
      ads: [],
    },
    assets: {},
    assetsKey: '',
  };
}

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Server polling: picks up changes from the phone remote, or from a control
// panel that isn't connected to OBS. Pushes win for a few seconds, so the
// overlay doesn't jump back while a save is still on its way to the server.
// ---------------------------------------------------------------------------

const POLL_MS = 2000;
const PUSH_PRIORITY_MS = 6000;
let lastPollBody = '';

async function poll() {
  let next = POLL_MS;
  try {
    const res = await fetch('/api/data', { cache: 'no-store' });
    if (res.status === 404 || res.status === 405) return; // static hosting without the API: stop
    if (res.ok) {
      const text = await res.text();
      if (text !== lastPollBody && Date.now() - lastPushAt > PUSH_PRIORITY_MS) {
        const body = JSON.parse(text);
        apply(buildPayload(withDefaults(body.docs), Date.now()));
        lastPollBody = text;
      }
    } else {
      next = 10000;
    }
  } catch {
    next = 10000;
  }
  setTimeout(poll, next);
}

subscribe(receive);
const initial = loadInitial();
if (initial?.state) { lastVersion = initial.v || 0; apply(initial); }
if (!params.has('demo') && !params.has('preview')) poll();
document.fonts?.ready.then(() => state && (renderPlayer('p1'), renderPlayer('p2')));
