import { subscribe, readLocal } from './sync.js';
import { buildPayload, withDefaults, SCENES, gameType, newMatch, setGameType, addScore, setSheetSub, setSets } from './state.js';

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
const prevGames = { p1: null, p2: null }; // sets matches: games in the set, in the small box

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
  const team = state.team;
  el.classList.toggle('doubles', doubles);
  // BCA team matches: the team name, with the player at the table now under it
  el.classList.toggle('team-game', !!team);
  el.classList.toggle('has-player', !!(team && p.player));
  const [nameEl, name2El] = el.querySelectorAll('.name');
  nameEl.textContent = p.name || '';
  name2El.textContent = doubles ? p.name2 || '' : team ? p.player || '' : '';
  if (team) {
    fitText(nameEl, p.player ? 34 : 42, 20);
    if (p.player) fitText(name2El, 26, 16);
  } else if (doubles) {
    fitText(nameEl, 32, 18);
    fitText(name2El, 32, 18);
  } else {
    fitText(nameEl, 42, 24);
  }

  const scoring = state.game?.scoring || 'games';
  el.classList.toggle('points-game', scoring === 'points');
  // Snooker frame points, or the ball count in One Pocket / Bank Pool
  el.classList.toggle('running-count', scoring === 'frames' || scoring === 'balls');
  el.classList.toggle('balls-game', scoring === 'balls');
  el.querySelector('.ball-race b').textContent = p.ballTarget ?? '';
  el.querySelector('.points').textContent = p.points ?? 0;
  // Sets: games in this set in the small box, sets won as the big score
  const sets = state.sets;
  el.classList.toggle('sets-game', !!sets);
  if (sets) {
    el.classList.add('running-count');
    el.querySelector('.sets-of').innerHTML = sets.all ? ` · <b>${sets.count}</b> sets` : ` · Best of <b>${sets.count}</b>`;
    el.classList.toggle('set-won', p.points >= p.target);
    const box = el.querySelector('.points');
    if (prevGames[side] !== null && p.points > prevGames[side]) {
      box.classList.remove('bump');
      void box.offsetWidth; // restart animation
      box.classList.add('bump');
    }
    prevGames[side] = p.points;
  } else {
    prevGames[side] = null;
    el.classList.remove('set-won');
  }

  el.querySelector('.race-n').textContent = p.target;
  // Stage 1 team matches play every game: "15 games" instead of a race
  const allPlayed = !!team?.allPlayed;
  el.classList.toggle('all-played', allPlayed);
  el.querySelector('.games-of').innerHTML = allPlayed ? `<b>${team.games.length}</b> games` : '';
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
  // Stage 1 has no race: the winner is the team ahead once every game is played
  const other = state[side === 'p1' ? 'p2' : 'p1'];
  el.classList.toggle('winner', sets ? sets.winner === side : allPlayed
    ? team.current < 0 && p.score > other.score
    : target > 0 && p.score >= target);
  // "Hill" (one game out) is pool talk for racks; it doesn't fit straight pool points or snooker.
  const races = scoring === 'games' || scoring === 'balls' || (scoring === 'teams' && !allPlayed);
  const games = sets ? p.points : p.score;
  el.classList.toggle('on-hill', races && target > 1 && games === target - 1 && !sets?.over && !sets?.setOver);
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
  $('game').textContent = state.game?.tab || state.game?.label || '';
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
  renderSheet(scene);
  renderScene(scene, fullScreen, logoSrc);
  updateStore(logoSrc);
  updateAds();
}

// First name and last initial for the grid: "Shane Example" -> "Shane E."
// (one-word names, and placeholders like "Player 2", stay as they are)
function shortName(full) {
  const words = String(full || '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 2 || /^\d+$/.test(words[words.length - 1])) return words.join(' ');
  return `${words[0]} ${words[words.length - 1][0]}.`;
}

// BCA team matches: the score sheet, one row per game, grouped by round.
// Home on the left, visitor on the right; a dot marks who breaks.
function renderSheet(scene) {
  const team = state.team;
  const sheet = $('sheet');
  const pos = state.sheetPos || 'left';
  sheet.hidden = !team || pos === 'off' || !state.showBoard || scene !== 'match';
  if (sheet.hidden) return;
  sheet.className = `sheet sheet-${pos}`;
  const home = state[team.home];
  const visitor = state[team.home === 'p1' ? 'p2' : 'p1'];
  $('shHome').textContent = home.name || 'Home';
  $('shVis').textContent = visitor.name || 'Visitor';
  $('shHomeScore').textContent = home.score;
  $('shVisScore').textContent = visitor.score;

  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = team.games.map((g, i) => {
    const cls = ['sr'];
    if (i === team.current) cls.push('cur');
    else if (!g.w) cls.push('todo');
    if (i > 0 && g.round !== team.games[i - 1].round) cls.push('new-round');
    const name = (hv, text, sub) => {
      const c = ['nm', hv];
      if (g.brk === hv) c.push('brk');
      if (g.w === hv) c.push('won'); else if (g.w) c.push('lost');
      if (sub) c.push('sub');
      return `<span class="${c.join(' ')}">${esc(text)}</span>`;
    };
    const mark = hv => `<span class="w ${hv}${g.w === hv ? ' on' : ''}">${g.w === hv ? 'W' : ''}</span>`;
    return `<div class="${cls.join(' ')}"><span class="n">${i + 1}</span>${name('h', shortName(g.home), g.homeSub)}${mark('h')}${mark('v')}${name('v', shortName(g.visitor), g.visitorSub)}</div>`;
  }).join('');
  const rows = $('sheetRows');
  if (rows.innerHTML !== html) rows.innerHTML = html;
  sheet.classList.toggle('long', team.games.length > 15);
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
// Store ad pages (?scene=store): each page shows for its own number of seconds, then the
// next one fades in. &page=<id> holds one page (the control panel's Preview button).
// ---------------------------------------------------------------------------

const storeStage = $('storeStage');
const storeLayers = storeStage.querySelectorAll('.store-page');
let storePages = [];
let storeIndex = -1;
let storeFront = 0;
let storeTimer = null;
let storeSig = '';

const escHtml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function updateStore(logoSrc) {
  const on = SCENE === 'store';
  storeStage.classList.toggle('on', on);
  if (!on) return;
  const store = state.store || { pages: [], points: [] };
  storeStage.className = `store-stage on logo-${state.logoStyle || 'white'}${logoSrc ? '' : ' no-logo'}`;
  const logo = $('storeLogo');
  if (logoSrc && logo.getAttribute('src') !== logoSrc) logo.src = logoSrc;

  $('storeHeading').textContent = store.heading || '';
  storeStage.classList.toggle('no-heading', !store.heading);
  // "Buy these today at BigBoyTourneys.com": the web address stands out
  $('storeBuy').innerHTML = escHtml(store.headline).replace(/([\w-]+(\.[\w-]+)*\.(com|net|org|shop|store|us))/i, '<span class="domain">$1</span>');
  $('storePoints').innerHTML = store.points.map(p => `<span>${escHtml(p)}</span>`).join('')
    + (store.call ? `<span class="call">${escHtml(store.call)}</span>` : '');
  fitStoreBanner();

  const pin = params.get('page');
  const pages = (store.pages || []).filter(p => !pin || p.id === pin);
  storeStage.classList.toggle('empty', !pages.length);
  const sig = JSON.stringify(pages);
  if (sig === storeSig) return;
  storeSig = sig;
  const currentId = storePages[storeIndex]?.id;
  storePages = pages;
  clearTimeout(storeTimer);
  if (!pages.length) {
    storeLayers.forEach(l => l.classList.remove('on'));
    return;
  }
  // Stay on the page that's showing (redrawn with its changes), else start at the first.
  const keep = pages.findIndex(p => p.id === currentId);
  storeIndex = keep >= 0 ? keep - 1 : -1;
  nextStorePage();
}

// Shrinks the banner text if a long headline or many points don't fit the width.
function fitStoreBanner() {
  for (const el of [$('storeBuy'), $('storePoints')]) {
    el.style.zoom = '';
    const over = el.scrollWidth / el.clientWidth;
    if (over > 1) el.style.zoom = String(Math.max(.5, 1 / over));
  }
}

function storePageHTML(page, index, count) {
  const n = Math.min(page.products.length, 8);
  const rows = n > 6 ? 2 : 1;
  const cols = Math.ceil(n / rows);
  const gridW = 1760, gridH = storeStage.classList.contains('no-heading') ? 560 : 510, gapX = 28, gapY = 24, textH = 140;
  let cardW, imgH;
  if (rows === 1) {
    cardW = Math.min(420, Math.floor((gridW - (cols - 1) * gapX) / cols));
    imgH = Math.min(cardW, gridH - textH);
  } else {
    cardW = Math.floor((gridW - (cols - 1) * gapX) / cols);
    imgH = Math.floor((gridH - gapY) / 2);
  }
  const cards = page.products.slice(0, 8).map(p => `
    <div class="sp-card">
      <div class="sp-img">${p.image ? `<img src="${escHtml(p.image)}" alt="">` : ''}</div>
      <div class="sp-text"><div class="sp-name">${escHtml(p.name)}</div><div class="sp-price">${escHtml(p.price)}</div></div>
    </div>`).join('');
  const dots = count > 1 ? `<div class="sp-dots">${Array.from({ length: count }, (_, i) => `<i class="${i === index ? 'on' : ''}"></i>`).join('')}</div>` : '';
  return `<div class="sp-head"><h2 class="sp-title">${escHtml(page.title)}</h2>${dots}</div>
    <div class="sp-grid${rows === 2 ? ' wide' : ''}" style="--card-w:${cardW}px;--img-h:${imgH}px">${cards}</div>`;
}

// Waits (briefly) for a page's photos, so they don't pop in after the fade.
function imagesReady(el, ms = 2500) {
  const imgs = [...el.querySelectorAll('img')].map(img => img.decode().catch(() => {}));
  return Promise.race([Promise.all(imgs), new Promise(r => setTimeout(r, ms))]);
}

async function nextStorePage() {
  clearTimeout(storeTimer);
  if (!storePages.length) return;
  storeIndex = (storeIndex + 1) % storePages.length;
  const page = storePages[storeIndex];
  const sig = storeSig;
  const back = storeLayers[1 - storeFront];
  back.innerHTML = storePageHTML(page, storeIndex, storePages.length);
  await imagesReady(back);
  if (sig !== storeSig) return; // the pages changed while the photos loaded
  back.classList.add('on');
  storeLayers[storeFront].classList.remove('on');
  storeFront = 1 - storeFront;

  const bar = $('storeProgress');
  bar.classList.remove('run');
  void bar.offsetWidth; // restart the animation
  bar.style.animationDuration = page.seconds + 's';
  bar.classList.toggle('run', storePages.length > 1);
  if (storePages.length > 1) storeTimer = setTimeout(nextStorePage, page.seconds * 1000);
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
  const signature = list.map(a => `${a.id}:${a.duration}:${a.glow ? 1 : 0}:${assets[a.id].length}`).join('|') + '@' + size;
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
  showAd(assets[ad.id], !!ad.glow);
  adTimer = setTimeout(nextAd, Math.max(3, Number(ad.duration) || 15) * 1000);
}

function showAd(src, glow) {
  const front = adImgs[adFront];
  const back = adImgs[1 - adFront];
  if (front.classList.contains('on') && front.getAttribute('src') === src) {
    front.classList.toggle('glow', glow); // already showing: just the glow may have changed
    return;
  }
  back.classList.toggle('glow', glow);
  const reveal = () => {
    back.classList.add('on');
    if (front !== back) front.classList.remove('on');
    adFront = 1 - adFront;
  };
  if (back.getAttribute('src') === src && back.complete) { reveal(); return; }
  back.onload = reveal;
  back.onerror = () => { back.onerror = null; };
  back.src = src;
}

// ---------------------------------------------------------------------------
// Demo data (?demo, or ?demo=doubles), with &game=<id> for a game type, for checking the layout in a browser
// ---------------------------------------------------------------------------

function demoPayload() {
  if (SCENE === 'store') return storeDemo();
  const game = gameType(params.get('game'));
  if (params.get('sets')) return setsDemo(game);
  if (game.scoring === 'teams') return teamDemo(game);
  const doubles = params.get('demo') === 'doubles';
  // Sample scores that make sense for the game type: [score, target, points, ballTarget]
  const [s1, s2] = { points: [[87, 100], [42, 100]], frames: [[2, 4, 47], [1, 4, 32]], balls: [[2, 3, 5, game.ballTarget], [1, 3, -1, game.ballTarget]] }[game.scoring] || [[6, 7], [3, 5]];
  return {
    v: 1,
    state: {
      title: 'Saturday 9-Ball Open · Semifinal',
      mode: 'live',
      replayDate: '',
      game: { label: game.label, scoring: game.scoring },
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
      p1: { name: 'Shane Example', name2: doubles ? 'Jordan Placeholder' : '', photo: null, photo2: null, score: s1[0], target: s1[1], points: s1[2], ballTarget: s1[3] },
      p2: { name: 'Alex Sample', name2: doubles ? 'Sam Demo' : '', photo: null, photo2: null, score: s2[0], target: s2[1], points: s2[2], ballTarget: s2[3] },
      ads: [],
    },
    assets: {},
    assetsKey: '',
  };
}

// A match in sets (?demo&sets=3), part way through, built with the real scoring code.
function setsDemo(game) {
  const m = newMatch({ title: 'Saturday 9-Ball Open · Final', game: params.get('game') && game.scoring === 'games' ? game.id : '9ball' });
  m.p1.name = 'Shane Example';
  m.p2.name = 'Alex Sample';
  m.p1.target = m.p2.target = 5;
  setSets(m, params.get('sets'));
  (params.get('play') || 'aabababaa' + 'bbab').split('').forEach(c => addScore(m, c === 'a' ? 'p1' : 'p2', 1));
  return buildPayload(withDefaults({ match: m }), 1);
}

// Two store pages: the Meucci cues from the store, and a shorter page.
function storeDemo() {
  const img = code => `https://bigboytournaments.blob.core.windows.net/store-image/${code}.jpg`;
  const cues = [['ME2020BL', 'Meucci ME2020BL Pool Cue', 1225], ['MEANW01', 'Meucci MEANW01 Cue', 525], ['MECAS09B', 'Meucci MECAS09B Pool Cue', 1475],
    ['MEHOF02', 'Meucci MEHOF02 Hall Of Fame Cue', 840], ['MESPN', 'Meucci MESPN Sneaky Pete Cue', 460], ['MEHP03', 'Meucci MEHP03 High Pro Cue', 900]];
  const count = Number(params.get('n')) || 6;
  const data = withDefaults({
    adPages: [
      { id: 'cues', title: 'Meucci Cues', seconds: 8, products: Array.from({ length: count }, (_, i) => cues[i % 6]).map(([c, name, price]) => ({ name, price, image: img(c) })) },
      { id: 'more', title: 'Sneaky Petes', seconds: 8, products: cues.slice(3, 5).map(([c, name, price]) => ({ name, price, image: img(c) })) },
    ],
  });
  return buildPayload(data, 1);
}

// A BCA team match part way through, built with the real scoring code.
function teamDemo(game) {
  const m = newMatch({ title: 'BCA World Championships · Round 2' });
  setGameType(m, game.id);
  m.p1.name = 'Rack Attack';
  m.p2.name = 'Corner Pocket Crew';
  const names = ['Shane Example', 'Alex Sample', 'Jordan Placeholder', 'Sam Demo', 'Chris Test', 'Pat Mock', 'Lee Dummy', 'Robin Fake', 'Dana Model', 'Kim Trial'];
  m.p1.roster = m.p1.roster.map((_, i) => names[i]);
  m.p2.roster = m.p2.roster.map((_, i) => names[i + 5]);
  'hvhhvvhvhh'.split('').forEach(w => addScore(m, w === 'h' ? 'p1' : 'p2', 1));
  setSheetSub(m, 4, 'v', 'Taylor Sub');
  const data = withDefaults({ match: m });
  data.settings.sheetPos = params.get('sheet') || 'left';
  return buildPayload(data, 1);
}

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
