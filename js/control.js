import { ObsClient, publishLocal, OBS_EVENT, EVENTS_SCENES, cleanHost } from './sync.js';
import { RelayWatcher, putRelay, startCommandWatch, RELAY_HEARTBEAT_MS } from './relay.js';
import { later } from './timer.js';
import { processImage, readFile, looksLightOnTransparent } from './image.js';
import {
  defaults, withDefaults, buildPayload, today, KEYS, uid, SCENES,
  newMatch, listMatches, activateMatch, matchLabel, adsForMatch, slotKeys, sideLabel,
  GAME_TYPES, gameType, scoreLimits, setGameType, addScore, addPoints, setTarget, setBallTarget, resetScores, formatStart, raceText,
  newAdPage, newProduct, formatPrice,
  teamFormat, sheetSide, sheetGame, currentGame, sheetDecided, setSheetResult, setSheetSub, swapSides, swapHome, sheetStarted,
  replayScene, replaySeconds,
  canUseSets, setsOn, setsInfo, setSets, setsMessage, setsValue, scoreText, isMixed, mixedGame, switchMixed,
} from './state.js';
import { PROMO_SIZES, drawPromo, defaultHeadline, randomBackground } from './promo.js';
import { openStore } from './store.js';
import { ensureLoggedIn } from './auth.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clampInt = (v, min, max, fallback) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
function initials(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() || '').join('') || '?';
}
const setIfIdle = (el, value) => { if (document.activeElement !== el) el.value = value ?? ''; };

let toastTimer;
function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 5000 : 2200);
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let store;               // ServerStore or LocalStore
let S = defaults();      // settings, match, players, ads
let lastChange = Date.now();

// OBS connection details belong to this device, so they stay in this browser.
const OBS_KEY = 'bigboy-overlay:obs';
const obsCfg = { host: 'localhost', port: 4455, password: '', auto: false };
try { Object.assign(obsCfg, JSON.parse(localStorage.getItem(OBS_KEY)) || {}); } catch { /* ignore */ }
const saveObsCfg = () => localStorage.setItem(OBS_KEY, JSON.stringify(obsCfg));

function save(...keys) {
  lastChange = Date.now();
  for (const key of keys) store.save(key, S[key]);
  schedulePublish();
}

const playerById = id => S.players.find(p => p.id === id);

// ---------------------------------------------------------------------------
// Publishing to the overlay
// ---------------------------------------------------------------------------

const obs = new ObsClient();
let publishTimer;
let lastObsAssetsKey = null;

function schedulePublish() {
  clearTimeout(publishTimer);
  publishTimer = setTimeout(publish, 40);
}

function publish() {
  const payload = buildPayload(S, lastChange);
  publishLocal(payload);
  sendToObs(payload, false);
}

// Images are only sent to OBS when they change (or on the periodic refresh),
// so score taps stay small and fast.
function sendToObs(payload, forceAssets) {
  if (obs.status !== 'connected') return;
  const withAssets = forceAssets || payload.assetsKey !== lastObsAssetsKey;
  const msg = { v: payload.v, state: payload.state, assetsKey: payload.assetsKey };
  if (withAssets) msg.assets = payload.assets;
  obs.emitEvent(OBS_EVENT, msg)
    .then(() => { if (withAssets) lastObsAssetsKey = payload.assetsKey; })
    .catch(err => setObsStatusText(err.message, 'error'));
}

setInterval(() => {
  if (obs.status === 'connected') sendToObs(buildPayload(S, Date.now()), true);
}, 15000);

// ---------------------------------------------------------------------------
// Images (stored on the server when there is one, else as data URLs)
// ---------------------------------------------------------------------------

async function uploadImage(file, opts) {
  const dataUrl = await processImage(file, opts);
  return store.storeImage(dataUrl);
}

const discardImage = url => store.discardImage(url);

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

function showTab(name) {
  $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.panel').forEach(p => p.classList.toggle('active', p.dataset.panel === name));
  // Score taps only redraw the Match tab, so bring the list up to date when it's opened.
  if (name === 'matches' && S) renderMatches();
}
$$('.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------------------------------------------------------------------------
// Match tab
// ---------------------------------------------------------------------------

// One player slot: slot 1 is the player, slot 2 the doubles partner.
function slotHTML(label, slot) {
  const who = slot === 2 ? `${label} partner` : label;
  return `
    <div class="slot" data-slot="${slot}"${slot === 2 ? ' hidden' : ''}>
      <div class="card-head">
        <img class="avatar" alt="" hidden>
        <h3 class="slot-label">${slot === 2 ? 'Partner' : label}</h3>
        <select class="pick" aria-label="${who} from library"></select>
      </div>
      <div class="row">
        <input type="text" class="name" placeholder="${slot === 2 ? 'Partner name' : 'Player name'}" maxlength="40" aria-label="${who} name">
        <button class="btn small save-player" title="Add this name to the player library">Save</button>
      </div>
    </div>`;
}

function playerCardHTML(side, label) {
  return `
  <section class="card player-card" data-side="${side}" data-label="${label}">
    ${slotHTML(label, 1)}
    ${slotHTML(label, 2)}
    <div class="sets-line" hidden>Sets won <b class="sets-val">0</b> · games this set below</div>
    <div class="score-row">
      <button class="btn score-btn minus" aria-label="${label} score down">−</button>
      <div class="score-val" aria-live="polite">0</div>
      <button class="btn score-btn plus" aria-label="${label} score up">+</button>
    </div>
    <div class="frame-points" hidden>
      <div class="frame-points-head"><span class="points-label">Frame points</span><b class="points-val">0</b></div>
      <div class="frame-points-btns">
        ${[1, 2, 3, 4, 5, 6, 7].map(n => `<button class="btn small add-points" data-n="${n}" aria-label="${label} add ${n}">+${n}</button>`).join('')}
        <button class="btn small add-points" data-n="-1" aria-label="${label} take one off">−1</button>
      </div>
      <label class="inline ball-race-row">Balls to win a game <input type="number" class="ball-target" min="1" max="99"></label>
    </div>
    <div class="roster" hidden>
      <div class="roster-head">Roster <span class="hint">by position #</span></div>
      <div class="roster-list"></div>
    </div>
    <label class="inline race-row"><span class="race-label">Race to</span> <input type="number" class="target" min="1" max="99"></label>
  </section>`;
}

const gameOptions = GAME_TYPES.map(g => `<option value="${g.id}">${esc(g.label)}</option>`).join('');
const raceUnit = { games: 'games', points: 'points', frames: 'frames', balls: 'games', teams: 'games' };

// BCA team rosters: one input per position, with player library names offered as you type
function rosterInputsHTML(count, cls) {
  return Array.from({ length: count }, (_, i) =>
    `<label class="roster-slot"><span>${i + 1}</span><input type="text" class="${cls}" data-i="${i}" maxlength="40" list="libraryNames" placeholder="Player ${i + 1}" aria-label="Position ${i + 1}"></label>`).join('');
}

// Toast when a team match is decided (stage 2) or every game is played (stage 1)
function noteSheetEnd(wasOver) {
  const m = S.match;
  if (!teamFormat(m)) return;
  const over = currentGame(m) < 0;
  if (!over || wasOver) return;
  const [a, b] = [m.p1, m.p2];
  if (a.score === b.score) toast(`All games played: ${a.score}–${b.score}`);
  else toast(`${(a.score > b.score ? a : b).name || 'Team'} wins the match ${Math.max(a.score, b.score)}–${Math.min(a.score, b.score)}`);
}
const sheetOver = () => !!teamFormat(S.match) && currentGame(S.match) < 0;

const matchPlayers = $('#matchPlayers');
matchPlayers.innerHTML = playerCardHTML('p1', 'Player 1') + playerCardHTML('p2', 'Player 2');

function changeScore(side, delta) {
  const wasOver = sheetOver();
  const sets = setsInfo(S.match);
  addScore(S.match, side, delta);
  renderMatch();
  save('match');
  noteSheetEnd(wasOver);
  const note = setsMessage(S.match, sets, k => sideLabel(S.match, k, S.players));
  const next = isMixed(S.match) && delta > 0 && !setsInfo(S.match).over ? `Next game: ${mixedGame(S.match)}-Ball` : '';
  if (note || next) toast([note, next].filter(Boolean).join(' · '));
}

$$('.player-card', matchPlayers).forEach(card => {
  const side = card.dataset.side;
  const m = () => S.match[side];

  for (const box of $$('.slot', card)) {
    const [idKey, nameKey] = slotKeys(Number(box.dataset.slot));
    $('.pick', box).addEventListener('change', e => {
      const id = e.target.value || null;
      if (!id && m()[idKey]) m()[nameKey] = playerById(m()[idKey])?.name || m()[nameKey];
      m()[idKey] = id;
      renderMatch();
      save('match');
    });
    $('.name', box).addEventListener('input', e => {
      m()[nameKey] = e.target.value;
      $('.save-player', box).hidden = !e.target.value.trim();
      renderMatchPicker();
      save('match');
    });
    $('.save-player', box).addEventListener('click', () => {
      const name = String(m()[nameKey] || '').trim();
      if (!name) return;
      const existing = S.players.find(p => p.name.toLowerCase() === name.toLowerCase());
      const player = existing || { id: uid(), name, photo: null };
      if (!existing) S.players.push(player);
      m()[idKey] = player.id;
      renderAll();
      save('players', 'match');
      toast(existing ? `Using saved player ${name}` : `${name} saved to library`);
    });
  }
  $('.minus', card).addEventListener('click', () => changeScore(side, -1));
  $('.plus', card).addEventListener('click', () => changeScore(side, +1));
  $$('.add-points', card).forEach(b => b.addEventListener('click', () => {
    const wonGame = addPoints(S.match, side, Number(b.dataset.n));
    renderMatch();
    save('match');
    if (wonGame) toast(`${sideLabel(S.match, side, S.players)} wins the game (${S.match.p1.score}–${S.match.p2.score})`);
  }));
  $('.ball-target', card).addEventListener('input', e => {
    setBallTarget(S.match, side, e.target.value);
    save('match');
  });
  $('.ball-target', card).addEventListener('change', e => { e.target.value = m().ballTarget; });
  $('.target', card).addEventListener('input', e => {
    setTarget(S.match, side, e.target.value);
    save('match');
  });
  $('.target', card).addEventListener('change', e => { e.target.value = m().target; });
  $('.roster-list', card).addEventListener('input', e => {
    const i = Number(e.target.dataset.i);
    if (!Array.isArray(m().roster)) return;
    m().roster[i] = e.target.value;
    renderSheet();
    save('match');
  });
});

$('#game').innerHTML = gameOptions;
$('#game').addEventListener('change', e => {
  setGameType(S.match, e.target.value);
  renderAll();
  save('match');
  const g = gameType(S.match.game);
  toast(teamFormat(S.match)?.allPlayed
    ? `${g.label}: ${raceText(S.match)}, all played`
    : `${g.label}: race set to ${S.match.p1.target} ${raceUnit[g.scoring]}${g.ballTarget ? `, ${g.ballTarget} balls a game` : ''}`);
});

$('#title').addEventListener('input', e => { S.match.title = e.target.value; renderMatchPicker(); save('match'); });
$$('#mode button').forEach(b => b.addEventListener('click', () => {
  S.match.mode = b.dataset.v;
  if (S.match.mode === 'replay' && !S.match.replayDate) S.match.replayDate = today();
  renderMatch();
  save('match');
}));
$('#replayDate').addEventListener('input', e => { S.match.replayDate = e.target.value; save('match'); });
$('#startsAt').addEventListener('input', e => { S.match.startsAt = e.target.value; save('match'); });
$('#doubles').addEventListener('change', e => {
  S.match.doubles = e.target.checked;
  renderMatch();
  save('match');
});
$('#mixSwitch').addEventListener('click', () => {
  switchMixed(S.match);
  renderMatch();
  save('match');
  toast(`Now playing ${mixedGame(S.match)}-Ball`);
});
$('#mixEvery').addEventListener('change', e => {
  S.match.mix.every = e.target.value;
  renderMatch();
  save('match');
});
$('#sets').addEventListener('change', e => {
  if (S.match.setLog.length && Number(e.target.value) === 1
    && !confirm('Turning sets off drops the sets already played. Continue?')) { e.target.value = setsValue(S.match); return; }
  setSets(S.match, e.target.value);
  renderMatch();
  save('match');
});

// Which match is on air
$('#activeMatch').addEventListener('change', e => putOnAir(e.target.value));
$('#newMatchQuick').addEventListener('click', () => openMatchDialog(null));
$('#editActiveAds').addEventListener('click', () => openMatchDialog(S.match.id));

function putOnAir(id) {
  const keys = activateMatch(S, id);
  if (!keys.length) return;
  renderAll();
  save(...keys);
  toast(`On air: ${matchLabel(S.match, S.players)}`);
}

function renderMatchPicker() {
  const options = listMatches(S).map(m =>
    `<option value="${esc(m.id)}">${esc(matchLabel(m, S.players))}</option>`).join('');
  const sel = $('#activeMatch');
  if (sel.innerHTML !== options) sel.innerHTML = options;
  sel.value = S.match.id;
}

function adsSummary(m) {
  if (Array.isArray(m.adIds)) {
    const n = adsForMatch(m, S.ads).length;
    return n ? `Ads: ${n} picked for this match` : 'Ads: none for this match';
  }
  const n = S.ads.filter(a => a.enabled).length;
  return `Ads: library default (${n} on)`;
}
$('#showBoard').addEventListener('change', e => { S.settings.showBoard = e.target.checked; save('settings'); });
const SWAP_CLEARS = 'Swapping sides also swaps the home and visiting teams. The lineup changes with the home team, so the score sheet will be cleared (results and subs). Swap anyway?';
$('#swap').addEventListener('click', () => {
  if (teamFormat(S.match) && sheetStarted(S.match) && !confirm(SWAP_CLEARS)) return;
  swapSides(S.match);
  renderMatch();
  save('match');
});
$('#resetScores').addEventListener('click', () => {
  resetScores(S.match);
  renderMatch();
  save('match');
});

document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest('input, select, textarea, [contenteditable]')) return;
  if (document.querySelector('.login-screen')) return;
  const map = { q: ['p1', 1], a: ['p1', -1], p: ['p2', 1], l: ['p2', -1] };
  const hit = map[e.key.toLowerCase()];
  if (hit) { e.preventDefault(); changeScore(...hit); }
});

function renderMatch() {
  const s = S.settings;
  const mt = S.match;
  renderMatchPicker();
  setIfIdle($('#title'), mt.title);
  $$('#mode button').forEach(b => b.classList.toggle('active', b.dataset.v === mt.mode));
  $('#dateRow').hidden = mt.mode !== 'replay';
  setIfIdle($('#replayDate'), mt.replayDate || '');
  setIfIdle($('#startsAt'), mt.startsAt || '');
  $('#matchAdsSummary').textContent = adsSummary(mt);
  $('#showBoard').checked = s.showBoard;

  const sorted = [...S.players].sort((a, b) => a.name.localeCompare(b.name));
  const options = '<option value="">Custom name…</option>' +
    sorted.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');

  $('#doubles').checked = mt.doubles;
  const game = gameType(mt.game);
  const limits = scoreLimits(mt);
  const fmt = teamFormat(mt);
  $('#game').value = game.id;
  $('#doublesRow').hidden = !!fmt;
  const sets = setsOn(mt) ? setsInfo(mt) : null;
  $('#setsRow').hidden = !canUseSets(mt);
  $('#sets').value = setsValue(mt);
  $('#setsSummary').textContent = !sets ? ''
    : [...mt.setLog.map((x, i) => `Set ${i + 1}: ${x.p1}–${x.p2}`),
      sets.over ? (sets.winner ? 'Match over' : 'Match tied') : sets.setOver ? `Set ${sets.number} won, next game starts set ${sets.number + 1}` : `Playing set ${sets.number}`].join(' · ');
  $('#mixRow').hidden = !isMixed(mt);
  if (isMixed(mt)) {
    const now = mixedGame(mt);
    $('#mixNow').textContent = `${now}-Ball`;
    $('#mixSwitch').textContent = `⇄ Play ${now === '8' ? 9 : 8}-Ball now`;
    $('#mixEveryRow').hidden = !sets;
    $('#mixEvery').value = mt.mix.every;
  }
  const libraryNames = sorted.map(p => `<option value="${esc(p.name)}"></option>`).join('');
  if ($('#libraryNames').innerHTML !== libraryNames) $('#libraryNames').innerHTML = libraryNames;
  for (const side of ['p1', 'p2']) {
    const card = $(`.player-card[data-side=${side}]`);
    const m = S.match[side];
    const label = fmt ? (sheetSide(mt, side) === 'h' ? 'Home team' : 'Visiting team')
      : mt.doubles ? card.dataset.label.replace('Player', 'Team') : card.dataset.label;
    $('.slot[data-slot="1"] .slot-label', card).textContent = label;
    card.classList.toggle('team-card', !!fmt);

    for (const box of $$('.slot', card)) {
      const slot = Number(box.dataset.slot);
      box.hidden = slot === 2 && !mt.doubles;
      const [idKey, nameKey] = slotKeys(slot);
      const player = m[idKey] && playerById(m[idKey]);

      const pick = $('.pick', box);
      if (pick.innerHTML !== options) pick.innerHTML = options;
      pick.value = player ? player.id : '';

      const nameInput = $('.name', box);
      nameInput.disabled = !!player;
      nameInput.placeholder = fmt ? 'Team name' : slot === 2 ? 'Partner name' : 'Player name';
      setIfIdle(nameInput, player ? player.name : m[nameKey]);
      $('.save-player', box).hidden = !!fmt || !!player || !String(m[nameKey] || '').trim();
      pick.hidden = !!fmt; // a team name is typed, not picked from the player library

      const avatar = $('.avatar', box);
      avatar.hidden = !player?.photo;
      if (player?.photo && avatar.getAttribute('src') !== player.photo) avatar.src = player.photo;
    }

    $('.score-val', card).textContent = m.score;
    $('.sets-line', card).hidden = !sets;
    if (sets) $('.sets-val', card).textContent = sets.won[side];
    const counts = $('.frame-points', card);
    const balls = game.scoring === 'balls';
    counts.hidden = game.scoring !== 'frames' && !balls;
    counts.classList.toggle('balls', balls);
    $('.points-label', counts).textContent = balls ? 'Balls this game (−1 for a foul)' : 'Frame points';
    $('.points-val', card).textContent = m.points || 0;
    $('.ball-race-row', counts).hidden = !balls;
    if (balls) setIfIdle($('.ball-target', counts), m.ballTarget);
    $('.race-label', card).textContent = sets ? 'Race to (games per set)' : `Race to (${raceUnit[game.scoring]})`;
    $('.race-row', card).hidden = !!fmt?.allPlayed; // stage 1: every game is played
    const target = $('.target', card);
    target.max = limits.targetMax;
    target.step = limits.targetStep;
    setIfIdle(target, m.target);

    const roster = $('.roster', card);
    roster.hidden = !fmt;
    if (fmt) {
      const list = $('.roster-list', roster);
      if (list.children.length !== fmt.players) list.innerHTML = rosterInputsHTML(fmt.players, 'roster-name');
      $$('.roster-name', list).forEach((input, i) => setIfIdle(input, m.roster[i]));
    }
  }
  renderSheet();
}

// ---------------------------------------------------------------------------
// BCA team score sheet
// ---------------------------------------------------------------------------

function renderSheet() {
  const m = S.match;
  const fmt = teamFormat(m);
  $('#sheetCard').hidden = !fmt;
  if (!fmt) return;
  const home = m[m.sheet.home];
  const visitor = m[m.sheet.home === 'p1' ? 'p2' : 'p1'];
  const cur = currentGame(m);
  $('#sheetHomeHead').textContent = `Home · ${home.name || 'Team'}`;
  $('#sheetVisHead').textContent = `Visitor · ${visitor.name || 'Team'}`;
  $('#sheetStatus').textContent = `(${home.score}–${visitor.score} · ${
    sheetDecided(m) ? 'match over' : cur >= 0 ? `game ${cur + 1} of ${fmt.games.length}` : 'all games played'})`;
  $('#sheetBody').innerHTML = fmt.games.map((_, i) => {
    const g = sheetGame(m, i);
    const w = m.sheet.results[i].w;
    const cls = [i === cur ? 'cur' : '', i > 0 && g.round !== fmt.games[i - 1].round ? 'new-round' : ''].filter(Boolean).join(' ');
    const dot = '<span class="brk" title="Breaks">●</span>';
    const name = (hv, text, sub) => `<button type="button" class="sub-btn${sub ? ' is-sub' : ''}${w && w !== hv ? ' lost' : ''}" data-hv="${hv}" title="Enter a substitute for this game">${
      g.brk === 'h' && hv === 'h' ? dot : ''}${esc(text)}${sub ? ' <small>(sub)</small>' : ''}${g.brk === 'v' && hv === 'v' ? dot : ''}</button>`;
    const win = hv => `<button type="button" class="btn small wbtn${w === hv ? ' on' : ''}" data-hv="${hv}" aria-label="Game ${i + 1}: ${hv === 'h' ? 'home' : 'visitor'} wins">W</button>`;
    return `<tr data-i="${i}" class="${cls}"><td>${i + 1}</td><td>${g.round}</td><td class="sh-h">${name('h', g.home, g.homeSub)}</td><td>${win('h')}</td><td>${win('v')}</td><td class="sh-v">${name('v', g.visitor, g.visitorSub)}</td></tr>`;
  }).join('');
}

$('#sheetBody').addEventListener('click', e => {
  const btn = e.target.closest('button[data-hv]');
  const row = e.target.closest('tr[data-i]');
  if (!btn || !row) return;
  const m = S.match;
  const i = Number(row.dataset.i);
  const hv = btn.dataset.hv;
  if (btn.classList.contains('wbtn')) {
    const wasOver = sheetOver();
    setSheetResult(m, i, m.sheet.results[i].w === hv ? '' : hv);
    renderMatch();
    save('match');
    noteSheetEnd(wasOver);
  } else {
    const g = sheetGame(m, i);
    const r = m.sheet.results[i];
    const team = hv === 'h' ? 'home' : 'visiting';
    const pos = hv === 'h' ? g.h : g.v;
    const name = prompt(`Game ${i + 1}: substitute for the ${team} team's position ${pos}.\nLeave empty to use the roster player.`, hv === 'h' ? r.hs : r.vs);
    if (name === null) return;
    setSheetSub(m, i, hv, name);
    renderMatch();
    save('match');
  }
});

// Preview iframe scaling
const previewWrap = $('#previewWrap');
const previewFrame = $('#previewFrame');
new ResizeObserver(() => {
  const k = previewWrap.clientWidth / 1920;
  previewFrame.style.transform = `scale(${k})`;
  previewWrap.style.height = Math.round(1080 * k) + 'px';
}).observe(previewWrap);
previewFrame.addEventListener('load', () => { if (store) publish(); });

// ---------------------------------------------------------------------------
// Matches tab
// ---------------------------------------------------------------------------

const sideName = (m, side) => sideLabel(m, side, S.players);

function renderMatches() {
  const list = listMatches(S);
  $('#matchCount').textContent = `(${list.length})`;
  $('#matchList').innerHTML = list.map(m => {
    const onAir = m.id === S.match.id;
    const when = m.mode === 'replay' ? `Replay${m.replayDate ? ' · ' + m.replayDate : ''}` : 'Live';
    const starts = formatStart(m.startsAt);
    return `
    <li data-id="${esc(m.id)}" class="${onAir ? 'on-air' : ''}">
      <div class="grow match-info">
        <div class="match-name">${onAir ? '<span class="onair-tag">On air</span>' : ''}${esc(matchLabel(m, S.players))}${starts ? `<span class="match-start">${esc(starts)}</span>` : ''}</div>
        <div class="hint">${esc(sideName(m, "p1"))} <b>${esc(scoreText(m))}</b> ${esc(sideName(m, "p2"))} · ${esc(gameType(m.game).label)} · ${m.doubles ? "Doubles · " : ""}${esc(raceText(m).toLowerCase())} · ${esc(when)} · ${esc(adsSummary(m))}</div>
      </div>
      ${onAir ? '' : '<button class="btn small primary mair">Put on air</button>'}
      <button class="btn small medit">Edit</button>
      <button class="btn small mcopy" title="New match with the same players and settings, scores at 0">Copy</button>
      <button class="btn small mpromo" title="Make an image to promote this match (YouTube thumbnail, Facebook post)">Promo image</button>
      <button class="btn small danger mdelete" ${onAir ? 'disabled title="Put another match on air first"' : ''}>Delete</button>
    </li>`;
  }).join('');
}

$('#newMatch').addEventListener('click', () => openMatchDialog(null));

$('#matchList').addEventListener('click', e => {
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  const id = li.dataset.id;
  const m = listMatches(S).find(x => x.id === id);
  if (!m) return;
  if (e.target.classList.contains('mair')) {
    putOnAir(id);
  } else if (e.target.classList.contains('medit')) {
    openMatchDialog(id);
  } else if (e.target.classList.contains('mpromo')) {
    openPromo(id);
  } else if (e.target.classList.contains('mcopy')) {
    const copy = newMatch({ ...structuredClone(m), id: uid(), title: m.title ? `${m.title} (copy)` : '' });
    resetScores(copy);
    S.matches.push(copy);
    renderAll();
    save('matches');
    toast('Match copied');
  } else if (e.target.classList.contains('mdelete')) {
    if (id === S.match.id) return;
    if (!confirm(`Delete the match "${matchLabel(m, S.players)}"?`)) return;
    S.matches = S.matches.filter(x => x.id !== id);
    renderAll();
    save('matches');
  }
});

// Create / edit dialog. Changes go into a copy and are applied on Save.
const dlg = $('#matchDialog');
let draft = null;
let draftIsNew = false;
let draftHomeSwapped = false; // home/visiting swapped in the dialog: the live sheet starts over

function openMatchDialog(id) {
  const src = id && listMatches(S).find(m => m.id === id);
  draftIsNew = !src;
  draftHomeSwapped = false;
  draft = src ? structuredClone(src) : newMatch();
  $('#mdHeading').textContent = draftIsNew ? 'New match' : 'Edit match';
  $('#mdSaveAir').hidden = !draftIsNew && draft.id === S.match.id;
  renderDraft();
  dlg.showModal();
  if (draftIsNew) $('#mdTitle').focus();
}

function renderDraft() {
  $('#mdTitle').value = draft.title;
  $$('#mdMode button').forEach(b => b.classList.toggle('active', b.dataset.v === draft.mode));
  $('#mdDateRow').hidden = draft.mode !== 'replay';
  $('#mdDate').value = draft.replayDate || '';
  $('#mdStart').value = draft.startsAt || '';
  $('#mdGame').value = gameType(draft.game).id;

  const sorted = [...S.players].sort((a, b) => a.name.localeCompare(b.name));
  const options = '<option value="">Custom name…</option>' +
    sorted.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('#mdDoubles').checked = draft.doubles;
  const fmt = teamFormat(draft);
  $('#mdDoublesRow').hidden = !!fmt;
  $('#mdSetsRow').hidden = !canUseSets(draft);
  $('#mdSets').value = setsValue(draft);
  $('#mdMixRow').hidden = !isMixed(draft);
  $('#mdMixFirst').value = draft.mix.first;
  $('#mdMixEvery').value = draft.mix.every;
  $('#mdMixEveryRow').hidden = !setsOn(draft);
  $('#mdHomeRow').hidden = !fmt;
  if (fmt) $('#mdHomeName').textContent = draft[draft.sheet.home].name || (draft.sheet.home === 'p1' ? 'Team 1' : 'Team 2');
  for (const box of $$('.md-player', dlg)) {
    const side = box.dataset.side;
    const ms = draft[side];
    const n = side === 'p1' ? 1 : 2;
    $('.md-side-label', box).textContent = fmt ? (sheetSide(draft, side) === 'h' ? 'Home team' : 'Visiting team')
      : `${draft.doubles ? 'Team' : 'Player'} ${n}`;
    for (const slotEl of $$('.md-slot', box)) {
      const slot = Number(slotEl.dataset.slot);
      slotEl.hidden = slot === 2 && (!draft.doubles || !!fmt);
      const [idKey, nameKey] = slotKeys(slot);
      const player = ms[idKey] && playerById(ms[idKey]);
      const pick = $('.md-pick', slotEl);
      pick.innerHTML = options;
      pick.value = player ? player.id : '';
      pick.hidden = !!fmt;
      const name = $('.md-name', slotEl);
      name.value = player ? player.name : ms[nameKey] || '';
      name.disabled = !!player;
      if (slot === 1) name.placeholder = fmt ? 'Team name' : `Player ${n} name`;
    }
    $('.md-race-row', box).hidden = !!fmt?.allPlayed;
    const roster = $('.md-roster', box);
    roster.hidden = !fmt;
    roster.innerHTML = fmt ? '<span class="roster-head">Roster <span class="hint">by position #</span></span>' + rosterInputsHTML(fmt.players, 'md-roster-name') : '';
    $$('.md-roster-name', roster).forEach((input, i) => { input.value = ms.roster[i] || ''; });
    const target = $('.md-target', box);
    target.max = scoreLimits(draft).targetMax;
    target.value = ms.target;
    $('.md-ball-row', box).hidden = gameType(draft.game).scoring !== 'balls';
    $('.md-ball-target', box).value = ms.ballTarget || '';
  }
  renderDraftAds();
}

function renderDraftAds() {
  const custom = Array.isArray(draft.adIds);
  $$('input[name=mdAds]', dlg).forEach(r => { r.checked = r.value === (custom ? 'custom' : 'default'); });
  const list = $('#mdAdList');
  list.classList.toggle('locked', !custom);
  list.innerHTML = S.ads.length ? S.ads.map(a => {
    const on = custom ? draft.adIds.includes(a.id) : a.enabled;
    return `<li><label>
      <input type="checkbox" data-id="${esc(a.id)}" ${on ? 'checked' : ''} ${custom ? '' : 'disabled'}>
      <span class="thumb ad-thumb"><img src="${esc(a.image)}" alt=""></span>
      <span>${esc(a.name)}</span>
    </label></li>`;
  }).join('') : '<li class="hint">No ads in the library yet. Upload them on the Ads tab.</li>';
}

$('#mdTitle').addEventListener('input', e => { draft.title = e.target.value; });
$$('#mdMode button').forEach(b => b.addEventListener('click', () => {
  draft.mode = b.dataset.v;
  if (draft.mode === 'replay' && !draft.replayDate) draft.replayDate = today();
  renderDraft();
}));
$('#mdDate').addEventListener('input', e => { draft.replayDate = e.target.value; });
$('#mdStart').addEventListener('input', e => { draft.startsAt = e.target.value; });
$('#mdGame').innerHTML = gameOptions;
$('#mdGame').addEventListener('change', e => { setGameType(draft, e.target.value); renderDraft(); });
$('#mdDoubles').addEventListener('change', e => { draft.doubles = e.target.checked; renderDraft(); });
$('#mdSets').addEventListener('change', e => { setSets(draft, e.target.value); renderDraft(); });
$('#mdMixFirst').addEventListener('change', e => { draft.mix.first = e.target.value; });
$('#mdMixEvery').addEventListener('change', e => { draft.mix.every = e.target.value; });
$('#mdSwapHome').addEventListener('click', () => {
  // The live sheet may have results the dialog's copy doesn't, so check both.
  const live = draft.id === S.match.id ? S.match : null;
  if ((sheetStarted(draft) || (live && sheetStarted(live)))
    && !confirm('The lineup changes with the home team, so the score sheet will be cleared (results and subs). Swap anyway?')) return;
  swapHome(draft);
  draftHomeSwapped = true;
  renderDraft();
});
for (const input of $$('.md-name', dlg)) input.addEventListener('change', () => { if (teamFormat(draft)) $('#mdHomeName').textContent = draft[draft.sheet.home].name || ''; });
for (const box of $$('.md-player', dlg)) {
  const ms = () => draft[box.dataset.side];
  for (const slotEl of $$('.md-slot', box)) {
    const [idKey, nameKey] = slotKeys(Number(slotEl.dataset.slot));
    $('.md-pick', slotEl).addEventListener('change', e => {
      const id = e.target.value || null;
      if (!id && ms()[idKey]) ms()[nameKey] = playerById(ms()[idKey])?.name || ms()[nameKey];
      ms()[idKey] = id;
      renderDraft();
    });
    $('.md-name', slotEl).addEventListener('input', e => { ms()[nameKey] = e.target.value; });
  }
  $('.md-target', box).addEventListener('change', e => {
    setTarget(draft, box.dataset.side, e.target.value);
    e.target.value = ms().target;
  });
  $('.md-ball-target', box).addEventListener('change', e => {
    setBallTarget(draft, box.dataset.side, e.target.value);
    e.target.value = ms().ballTarget;
  });
  $('.md-roster', box).addEventListener('input', e => {
    if (!e.target.classList.contains('md-roster-name') || !Array.isArray(ms().roster)) return;
    ms().roster[Number(e.target.dataset.i)] = e.target.value;
  });
}
$$('input[name=mdAds]', dlg).forEach(r => r.addEventListener('change', () => {
  // Picking ads starts from the library's current rotation.
  draft.adIds = r.value === 'custom' ? S.ads.filter(a => a.enabled).map(a => a.id) : null;
  renderDraftAds();
}));
$('#mdAdList').addEventListener('change', () => {
  if (!Array.isArray(draft.adIds)) return;
  const checked = new Set($$('#mdAdList input:checked').map(i => i.dataset.id));
  draft.adIds = S.ads.filter(a => checked.has(a.id)).map(a => a.id);
});

function commitDraft(putAirAfter) {
  const d = draft;
  if (d.id === S.match.id) {
    // Keep the live scores: the phone may have changed them while this was open.
    // Team matches keep the live score sheet's results (the subs and rosters come from the dialog).
    if (teamFormat(d) && d.game === S.match.game && !draftHomeSwapped) {
      d.sheet.results = S.match.sheet.results.map((r, i) => ({ ...r, hs: d.sheet.results[i].hs, vs: d.sheet.results[i].vs }));
    }
    // Sets played so far come from the live match too (dropped if sets were turned off)
    d.setLog = setsOn(d) && d.game === S.match.game ? structuredClone(S.match.setLog) : [];
    for (const side of ['p1', 'p2']) {
      d[side].score = S.match[side].score;
      d[side].points = d.game === S.match.game ? S.match[side].points : 0;
      addScore(d, side, 0); // keeps it within the (possibly new) game type's limits; recounts a team sheet
    }
    S.match = d;
    save('match');
  } else {
    const i = S.matches.findIndex(m => m.id === d.id);
    if (i >= 0) S.matches[i] = d; else S.matches.push(d);
    save('matches');
  }
  draft = null;
  dlg.close();
  renderAll();
  if (putAirAfter) putOnAir(d.id);
  else toast(draftIsNew ? 'Match created' : 'Match saved');
}

$('#matchForm').addEventListener('submit', e => { e.preventDefault(); commitDraft(false); });
$('#mdSaveAir').addEventListener('click', () => commitDraft(true));
$('#mdCancel').addEventListener('click', () => dlg.close());

// ---------------------------------------------------------------------------
// Promo images
// ---------------------------------------------------------------------------

const promoDlg = $('#promoDialog');
const promoCanvas = $('#promoCanvas');
let promoMatchId = null;
let promoBackground = 0; // picked at random each time the dialog opens
let promoDrawing = Promise.resolve();
$('#promoSize').innerHTML = PROMO_SIZES.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('');

function promoMatch() { return listMatches(S).find(m => m.id === promoMatchId); }

function drawPromoNow() {
  const m = promoMatch();
  if (!m) return promoDrawing;
  promoDrawing = drawPromo(promoCanvas, m, {
    size: $('#promoSize').value,
    headline: $('#promoHeadline').value,
    players: S.players,
    settings: S.settings,
    background: promoBackground,
  }).catch(err => toast('Could not draw the image: ' + err.message, true));
  return promoDrawing;
}

function openPromo(id) {
  promoMatchId = id;
  const m = promoMatch();
  if (!m) return;
  $('#promoHeadline').value = defaultHeadline(m);
  promoBackground = randomBackground(promoBackground);
  $('#promoYoutube').value = S.settings.youtube ?? '';
  promoDlg.showModal();
  drawPromoNow();
}

function promoFileName() {
  const m = promoMatch();
  const slug = matchLabel(m, S.players).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  return `${slug || 'match'}-${$('#promoSize').value}.png`;
}

const promoBlob = () => promoDrawing.then(() => new Promise(resolve => promoCanvas.toBlob(resolve, 'image/png')));

$('#promoSize').addEventListener('change', drawPromoNow);
let headlineTimer;
$('#promoHeadline').addEventListener('input', () => { clearTimeout(headlineTimer); headlineTimer = setTimeout(drawPromoNow, 150); });
// The channel is saved, so every promo image uses it
$('#promoYoutube').addEventListener('input', e => {
  S.settings.youtube = e.target.value.trim();
  save('settings');
  clearTimeout(headlineTimer);
  headlineTimer = setTimeout(drawPromoNow, 150);
});
$('#promoClose').addEventListener('click', () => promoDlg.close());
$('#promoShuffle').addEventListener('click', () => { promoBackground = randomBackground(promoBackground); drawPromoNow(); });
$('#promoDownload').addEventListener('click', async () => {
  const blob = await promoBlob();
  if (!blob) return toast('Could not make the image', true);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = promoFileName();
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast('Image downloaded');
});
$('#promoCopy').hidden = !(navigator.clipboard?.write && window.ClipboardItem);
$('#promoCopy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': promoBlob() })]);
    toast('Image copied: paste it into a Facebook post');
  } catch (err) {
    toast('Copying images isn\'t allowed here; use Download instead', true);
  }
});

// ---------------------------------------------------------------------------
// Players tab
// ---------------------------------------------------------------------------

let newPlayerPhoto = null;

$('#newPlayerPhoto').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    $('#newPlayerPhotoPreview').textContent = '…';
    const url = await uploadImage(file, { square: true, max: 320 });
    if (newPlayerPhoto) discardImage(newPlayerPhoto);
    newPlayerPhoto = url;
    $('#newPlayerPhotoPreview').innerHTML = `<img src="${esc(url)}" alt="">`;
  } catch (err) {
    $('#newPlayerPhotoPreview').textContent = '+ Photo';
    toast(err.message, true);
  }
});

$('#addPlayerForm').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('#newPlayerName').value.trim();
  if (!name) return;
  S.players.push({ id: uid(), name, photo: newPlayerPhoto });
  newPlayerPhoto = null;
  $('#newPlayerName').value = '';
  $('#newPlayerPhotoPreview').textContent = '+ Photo';
  renderAll();
  save('players');
  toast(`${name} added`);
});

$('#playerSearch').addEventListener('input', renderPlayers);

function renderPlayers() {
  const q = $('#playerSearch').value.trim().toLowerCase();
  const list = [...S.players]
    .sort((a, b) => a.name.localeCompare(b.name))
    .filter(p => !q || p.name.toLowerCase().includes(q));
  $('#playerCount').textContent = `(${S.players.length})`;
  $('#playerList').innerHTML = list.length ? list.map(p => `
    <li data-id="${esc(p.id)}">
      <div class="thumb">${p.photo ? `<img src="${esc(p.photo)}" alt="">` : esc(initials(p.name))}</div>
      <input type="text" class="grow pname" value="${esc(p.name)}" maxlength="40" aria-label="Player name">
      <button class="btn small assign" data-side="p1" title="Put on the scoreboard as Player 1">→ P1</button>
      <button class="btn small assign" data-side="p2" title="Put on the scoreboard as Player 2">→ P2</button>
      <label class="btn small">Photo<input type="file" accept="image/*" class="pphoto" hidden></label>
      ${p.photo ? '<button class="btn small premove" title="Remove photo">No photo</button>' : ''}
      <button class="btn small danger pdelete">Delete</button>
    </li>`).join('')
    : `<li class="empty">${S.players.length ? 'No match.' : 'No players yet. Add one above.'}</li>`;
}

$('#playerList').addEventListener('change', async e => {
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  const p = playerById(li.dataset.id);
  if (!p) return;
  if (e.target.classList.contains('pname')) {
    const name = e.target.value.trim();
    if (!name) { e.target.value = p.name; return; }
    p.name = name;
    renderMatch();
    save('players');
  } else if (e.target.classList.contains('pphoto')) {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const url = await uploadImage(file, { square: true, max: 320 });
      discardImage(p.photo);
      p.photo = url;
      renderAll();
      save('players');
    } catch (err) { toast(err.message, true); }
  }
});

$('#playerList').addEventListener('click', e => {
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  const p = playerById(li.dataset.id);
  if (!p) return;
  if (e.target.classList.contains('assign')) {
    const side = e.target.dataset.side;
    const other = side === 'p1' ? 'p2' : 'p1';
    if (S.match[other].playerId === p.id) {
      // Already on the other side: swap so the player isn't shown twice.
      [S.match.p1, S.match.p2] = [S.match.p2, S.match.p1];
    } else {
      S.match[side].playerId = p.id;
    }
    renderMatch();
    save('match');
    toast(`${p.name} is now ${side === 'p1' ? 'Player 1' : 'Player 2'}`);
  } else if (e.target.classList.contains('premove')) {
    discardImage(p.photo);
    p.photo = null;
    renderAll();
    save('players');
  } else if (e.target.classList.contains('pdelete')) {
    if (!confirm(`Delete ${p.name} from the library?`)) return;
    discardImage(p.photo);
    S.players = S.players.filter(x => x.id !== p.id);
    // Matches that used this player keep the name as a custom name.
    for (const m of [S.match, ...S.matches]) {
      for (const side of ['p1', 'p2']) {
        for (const [idKey, nameKey] of [slotKeys(1), slotKeys(2)]) {
          if (m[side][idKey] === p.id) { m[side][idKey] = null; m[side][nameKey] = p.name; }
        }
      }
    }
    renderAll();
    save('players', 'match', 'matches');
  }
});

// ---------------------------------------------------------------------------
// Ads tab
// ---------------------------------------------------------------------------

$('#showAds').addEventListener('change', e => { S.settings.showAds = e.target.checked; save('settings'); });
$('#adInterval').addEventListener('change', e => {
  S.settings.adInterval = clampInt(e.target.value, 3, 600, 15);
  e.target.value = S.settings.adInterval;
  renderAds();
  save('settings');
});
$('#adSize').addEventListener('change', e => {
  S.settings.adSize = clampInt(e.target.value, 100, 600, 250);
  e.target.value = S.settings.adSize;
  save('settings');
});

$('#adUpload').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  let added = 0;
  for (const file of files) {
    try {
      const dataUrl = await processImage(file, { max: 1200 });
      const glow = await looksLightOnTransparent(dataUrl); // white logos get the glow to start with
      const image = await store.storeImage(dataUrl);
      S.ads.push({ id: uid(), name: file.name.replace(/\.[^.]+$/, ''), image, enabled: true, duration: null, glow });
      added++;
    } catch (err) { toast(err.message, true); }
  }
  if (added) {
    renderAds();
    save('ads');
    toast(`${added} ad${added > 1 ? 's' : ''} added`);
  }
});

function renderAds() {
  const note = $('#adsOverrideNote');
  note.hidden = !Array.isArray(S.match.adIds);
  note.textContent = `The match on air (${matchLabel(S.match, S.players)}) uses its own ads, so switching ads on or off here won't change what's showing now.`;
  const enabled = S.ads.filter(a => a.enabled).length;
  $('#adCount').textContent = `(${enabled} of ${S.ads.length} on)`;
  $('#adList').innerHTML = S.ads.length ? S.ads.map((a, i) => `
    <li data-id="${esc(a.id)}" class="${a.enabled ? '' : 'off'}">
      <label class="toggle" title="Include in rotation"><input type="checkbox" class="aenabled" ${a.enabled ? 'checked' : ''}></label>
      <div class="thumb ad-thumb${a.glow ? ' glow' : ''}"><img src="${esc(a.image)}" alt=""></div>
      <input type="text" class="grow aname" value="${esc(a.name)}" maxlength="60" aria-label="Ad name">
      <label class="inline" title="Dark outer glow, for white logos on a transparent background"><input type="checkbox" class="aglow" ${a.glow ? 'checked' : ''}> Glow</label>
      <label class="inline" title="Seconds on screen (blank = default)">Sec <input type="number" class="aduration" min="3" max="600" value="${a.duration ?? ''}" placeholder="${S.settings.adInterval}"></label>
      <button class="btn small aup" ${i === 0 ? 'disabled' : ''} title="Move up">↑</button>
      <button class="btn small adown" ${i === S.ads.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
      <button class="btn small danger adelete">Delete</button>
    </li>`).join('')
    : '<li class="empty">No ads yet. Upload images (PNG, JPG, WebP or GIF).</li>';
}

$('#adList').addEventListener('change', e => {
  const li = e.target.closest('li[data-id]');
  const ad = li && S.ads.find(a => a.id === li.dataset.id);
  if (!ad) return;
  if (e.target.classList.contains('aenabled')) {
    ad.enabled = e.target.checked;
    renderAll();
  } else if (e.target.classList.contains('aglow')) {
    ad.glow = e.target.checked;
    li.querySelector('.ad-thumb').classList.toggle('glow', ad.glow);
  } else if (e.target.classList.contains('aname')) {
    ad.name = e.target.value.trim() || ad.name;
  } else if (e.target.classList.contains('aduration')) {
    ad.duration = e.target.value === '' ? null : clampInt(e.target.value, 3, 600, null);
    e.target.value = ad.duration ?? '';
  }
  save('ads');
});

$('#adList').addEventListener('click', e => {
  const li = e.target.closest('li[data-id]');
  if (!li) return;
  const i = S.ads.findIndex(a => a.id === li.dataset.id);
  if (i < 0) return;
  if (e.target.classList.contains('aup') && i > 0) {
    [S.ads[i - 1], S.ads[i]] = [S.ads[i], S.ads[i - 1]];
  } else if (e.target.classList.contains('adown') && i < S.ads.length - 1) {
    [S.ads[i + 1], S.ads[i]] = [S.ads[i], S.ads[i + 1]];
  } else if (e.target.classList.contains('adelete')) {
    if (!confirm(`Delete ad "${S.ads[i].name}"?`)) return;
    const id = S.ads[i].id;
    discardImage(S.ads[i].image);
    S.ads.splice(i, 1);
    for (const m of [S.match, ...S.matches]) {
      if (Array.isArray(m.adIds)) m.adIds = m.adIds.filter(x => x !== id);
    }
    renderAll();
    save('ads', 'match', 'matches');
    return;
  } else return;
  renderAll();
  save('ads');
});

// ---------------------------------------------------------------------------
// Ad pages tab: full-screen store pages (overlay.html?scene=store)
// ---------------------------------------------------------------------------

const storeSceneUrl = new URL('overlay.html?scene=store', location.href).href;
$('#storeSceneUrl').value = storeSceneUrl;
$('#viewStore').href = storeSceneUrl + '&bg=1';
$('#copyStoreUrl').addEventListener('click', () => copy(storeSceneUrl, 'Ad pages URL'));

$('#storeSeconds').addEventListener('change', e => {
  S.settings.store.seconds = clampInt(e.target.value, 5, 600, 20);
  e.target.value = S.settings.store.seconds;
  save('settings');
});
$('#storeHeading').addEventListener('input', e => { S.settings.store.heading = e.target.value; save('settings'); });
$('#storeHeadline').addEventListener('input', e => { S.settings.store.headline = e.target.value; save('settings'); });
$('#storePointsText').addEventListener('input', e => { S.settings.store.points = e.target.value; save('settings'); });
$('#storeCall').addEventListener('input', e => { S.settings.store.call = e.target.value; save('settings'); });

const adPageById = id => S.adPages.find(p => p.id === id);
const adPageList = $('#adPageList');
let adPagesStale = false; // redraw waits while you're typing in the list

function adProductHTML(x) {
  return `
    <li class="ap-product" data-pid="${esc(x.id)}">
      <span class="thumb ap-thumb">${x.image ? `<img src="${esc(x.image)}" alt="">` : ''}</span>
      <div class="ap-fields">
        <input type="text" class="ap-name" value="${esc(x.name)}" placeholder="Product name" maxlength="80" aria-label="Product name">
        <div class="row">
          <label class="inline">$ <input type="number" class="ap-price" value="${x.price ?? ''}" min="0" step="0.01" placeholder="Price" aria-label="Price"></label>
          <input type="url" class="ap-image grow" value="${esc(x.image)}" placeholder="Photo URL" aria-label="Photo URL">
        </div>
      </div>
      <div class="ap-product-actions">
        ${x.url ? `<a class="btn small" href="${esc(x.url)}" target="_blank" rel="noopener" title="Open the store page">Store</a>` : ''}
        <button type="button" class="btn small ap-pup" title="Move left">↑</button>
        <button type="button" class="btn small danger ap-premove" title="Remove from this page">✕</button>
      </div>
    </li>`;
}

// `force`: your own button presses redraw straight away; changes from another device wait
// until you leave the field you're typing in.
function renderAdPages(force = false) {
  if (!force && adPageList.contains(document.activeElement)) { adPagesStale = true; return; }
  adPagesStale = false;
  const st = S.settings.store;
  setIfIdle($('#storeSeconds'), st.seconds);
  setIfIdle($('#storeHeading'), st.heading);
  setIfIdle($('#storeHeadline'), st.headline);
  setIfIdle($('#storePointsText'), st.points);
  setIfIdle($('#storeCall'), st.call);
  $('#adPageCount').textContent = `(${S.adPages.length})`;
  adPageList.innerHTML = S.adPages.length ? S.adPages.map((p, i) => `
    <div class="adpage${p.enabled ? '' : ' off'}" data-id="${esc(p.id)}">
      <div class="adpage-head">
        <label class="toggle" title="Show this page"><input type="checkbox" class="ap-on" ${p.enabled ? 'checked' : ''}><span></span></label>
        <input type="text" class="ap-title grow" value="${esc(p.title)}" placeholder="Category, e.g. Meucci Cues" maxlength="40" aria-label="Page title">
        <label class="inline">Seconds <input type="number" class="ap-seconds" value="${p.seconds || ''}" min="5" max="600" placeholder="${st.seconds}"></label>
        <button type="button" class="btn small ap-up" ${i === 0 ? 'disabled' : ''} title="Move up">↑</button>
        <button type="button" class="btn small ap-down" ${i === S.adPages.length - 1 ? 'disabled' : ''} title="Move down">↓</button>
        <a class="btn small" href="${esc(storeSceneUrl)}&amp;bg=1&amp;page=${encodeURIComponent(p.id)}" target="_blank" rel="noopener" title="Show only this page">Preview</a>
        <button type="button" class="btn small danger ap-delete">Delete</button>
      </div>
      <ul class="ap-products">${p.products.map(adProductHTML).join('')}</ul>
      ${p.products.length > 8 ? '<p class="hint warn">Only the first 8 products are shown.</p>' : ''}
      <div class="ap-add">
        <textarea class="ap-links" rows="2" placeholder="Paste product links from bigboytourneys.com, one per line"></textarea>
        <div class="row">
          <button type="button" class="btn ap-addlinks">Add products</button>
          <button type="button" class="btn small ap-addblank" title="Add a product by hand">+ By hand</button>
        </div>
      </div>
    </div>`).join('') : '<p class="hint">No ad pages yet.</p>';
}
adPageList.addEventListener('focusout', () => setTimeout(() => { if (adPagesStale) renderAdPages(); }));

$('#newAdPage').addEventListener('click', () => {
  S.adPages.push(newAdPage());
  renderAdPages(true);
  save('adPages');
  $('.adpage:last-child .ap-title', adPageList)?.focus();
});

// Typing: change the data and save, without redrawing (so the cursor stays put)
adPageList.addEventListener('input', e => {
  const page = adPageById(e.target.closest('.adpage')?.dataset.id);
  if (!page) return;
  const li = e.target.closest('.ap-product');
  const x = li && page.products.find(p => p.id === li.dataset.pid);
  const v = e.target.value;
  if (e.target.classList.contains('ap-title')) page.title = v;
  else if (e.target.classList.contains('ap-seconds')) page.seconds = v === '' ? 0 : clampInt(v, 5, 600, 0);
  else if (x && e.target.classList.contains('ap-name')) x.name = v;
  else if (x && e.target.classList.contains('ap-price')) x.price = v === '' ? null : Math.max(0, Number(v)) || 0;
  else if (x && e.target.classList.contains('ap-image')) {
    x.image = v.trim();
    const thumb = $('.ap-thumb', li);
    thumb.innerHTML = /^https?:\/\//.test(x.image) ? `<img src="${esc(x.image)}" alt="">` : '';
  } else return;
  save('adPages');
});

adPageList.addEventListener('change', e => {
  const page = adPageById(e.target.closest('.adpage')?.dataset.id);
  if (!page || !e.target.classList.contains('ap-on')) return;
  page.enabled = e.target.checked;
  e.target.closest('.adpage').classList.toggle('off', !page.enabled);
  save('adPages');
});

adPageList.addEventListener('click', async e => {
  const btn = e.target.closest('button');
  const box = e.target.closest('.adpage');
  const page = box && adPageById(box.dataset.id);
  if (!btn || !page) return;
  const i = S.adPages.indexOf(page);
  const li = btn.closest('.ap-product');
  const pi = li ? page.products.findIndex(p => p.id === li.dataset.pid) : -1;
  const move = (list, from, to) => list.splice(to, 0, list.splice(from, 1)[0]);
  if (btn.classList.contains('ap-up') && i > 0) move(S.adPages, i, i - 1);
  else if (btn.classList.contains('ap-down') && i < S.adPages.length - 1) move(S.adPages, i, i + 1);
  else if (btn.classList.contains('ap-delete')) {
    if (!confirm(`Delete the ad page "${page.title || 'Untitled'}"?`)) return;
    S.adPages.splice(i, 1);
  } else if (btn.classList.contains('ap-pup') && pi > 0) move(page.products, pi, pi - 1);
  else if (btn.classList.contains('ap-premove') && pi >= 0) page.products.splice(pi, 1);
  else if (btn.classList.contains('ap-addblank')) page.products.push(newProduct());
  else if (btn.classList.contains('ap-addlinks')) { await addProductLinks(page, box, btn); return; }
  else return;
  renderAdPages(true);
  save('adPages');
});

// Reads each pasted link through the API (browsers can't read the store's pages themselves).
async function addProductLinks(page, box, btn) {
  const area = $('.ap-links', box);
  const links = [...new Set(area.value.split(/[\s,]+/).map(s => s.trim()).filter(s => /^https?:\/\//i.test(s)))]
    .filter(link => !page.products.some(p => p.url && sameLink(p.url, link)));
  if (!links.length) { toast(area.value.trim() ? 'Those products are already on this page' : 'Paste product links first', !area.value.trim()); return; }
  btn.disabled = true;
  btn.textContent = `Reading ${links.length}…`;
  const failed = [];
  const found = await Promise.all(links.map(async link => {
    try {
      const res = await fetch('/api/product?url=' + encodeURIComponent(link), { cache: 'no-store' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || (res.status === 404 ? 'not found' : `error ${res.status}`));
      return newProduct({ url: body.url, name: body.name, price: body.price, image: body.image });
    } catch (err) {
      failed.push(`${link.split('/').pop()}: ${err.message}`);
      return null;
    }
  }));
  btn.blur();
  // A page that's been deleted meanwhile is left alone.
  if (!adPageById(page.id)) return;
  page.products.push(...found.filter(Boolean));
  if (!page.title && found[0]) page.title = guessTitle(found.filter(Boolean));
  area.value = failed.length ? links.filter((_, k) => !found[k]).join('\n') : '';
  const kept = area.value;
  renderAdPages(true);
  $(`.adpage[data-id="${CSS.escape(page.id)}"] .ap-links`, adPageList).value = kept;
  save('adPages');
  const added = found.filter(Boolean).length;
  if (failed.length) toast(`Added ${added}. Couldn't read ${failed.length} (left in the box): ${failed.join('; ')}`, true);
  else toast(`Added ${added} product${added === 1 ? '' : 's'}`);
}

const sameLink = (a, b) => { try { return new URL(a).href.toLowerCase() === new URL(b).href.toLowerCase(); } catch { return a === b; } };

// A starting title from the products' first word, e.g. "Meucci" -> "Meucci"
function guessTitle(products) {
  const first = products.map(p => p.name.split(/\s+/)[0]).filter(Boolean);
  return first.length && first.every(w => w === first[0]) ? first[0] : '';
}

// ---------------------------------------------------------------------------
// Settings tab
// ---------------------------------------------------------------------------

const overlayUrl = new URL('overlay.html', location.href).href;
const remoteUrl = new URL('remote.html', location.href).href;
$('#overlayUrl').value = overlayUrl;
$('#remoteUrl').value = remoteUrl;

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${label} copied`);
  } catch {
    toast('Copy failed. Select the text and press Ctrl+C.', true);
  }
}
$('#copyUrl').addEventListener('click', () => copy(overlayUrl, 'Overlay URL'));
$('#copyRemoteUrl').addEventListener('click', () => copy(remoteUrl, 'Remote URL'));

$('#logoUpload').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const url = await uploadImage(file, { max: 600 });
    discardImage(S.settings.logo);
    S.settings.logo = url;
    renderSettings();
    save('settings');
  } catch (err) { toast(err.message, true); }
});
$('#logoDefault').addEventListener('click', () => {
  discardImage(S.settings.logo);
  S.settings.logo = 'default';
  renderSettings();
  save('settings');
});
$('#logoNone').addEventListener('click', () => {
  discardImage(S.settings.logo);
  S.settings.logo = null;
  renderSettings();
  save('settings');
});
$('#logoStyle').addEventListener('change', e => { S.settings.logoStyle = e.target.value; save('settings'); });
$('#accent').addEventListener('input', e => { S.settings.accent = e.target.value; save('settings'); });
$('#position').addEventListener('change', e => { S.settings.position = e.target.value; save('settings'); });
$('#sheetPos').addEventListener('change', e => { S.settings.sheetPos = e.target.value; save('settings'); });
$('#scale').addEventListener('input', e => {
  S.settings.scale = Number(e.target.value);
  $('#scaleOut').textContent = Math.round(S.settings.scale * 100) + '%';
  save('settings');
});

// Scenes: one URL each for OBS, plus their text
const sceneUrl = id => `${overlayUrl}?scene=${id}`;
$('#sceneTexts').innerHTML = SCENES.filter(s => s.id !== 'match').map(s => `
  <div class="scene-text" data-scene="${s.id}">
    <div class="scene-text-head">
      <b>${esc(s.label)}</b>
      <a class="btn small" href="${esc(sceneUrl(s.id))}&amp;bg=1" target="_blank" rel="noopener">View</a>
    </div>
    <div class="row">
      <input type="text" class="st-url" readonly value="${esc(sceneUrl(s.id))}" aria-label="${esc(s.label)} URL">
      <button type="button" class="btn st-copy">Copy</button>
    </div>
    ${s.noText ? '' : `<div class="row">
      <input type="text" class="st-title" maxlength="60" placeholder="${esc(s.title)}" aria-label="${esc(s.label)} headline">
      ${s.full ? `<input type="text" class="st-message" maxlength="120" placeholder="Message (optional)" aria-label="${esc(s.label)} message">` : ''}
    </div>`}
  </div>`).join('');
$('#sceneTexts').addEventListener('click', e => {
  const box = e.target.closest('[data-scene]');
  if (box && e.target.classList.contains('st-copy')) {
    copy(sceneUrl(box.dataset.scene), `${SCENES.find(s => s.id === box.dataset.scene).label} URL`);
  }
});
$('#sceneTexts').addEventListener('input', e => {
  const box = e.target.closest('[data-scene]');
  if (!box) return;
  const sc = S.settings.scenes[box.dataset.scene];
  if (e.target.classList.contains('st-title')) sc.title = e.target.value;
  else if (e.target.classList.contains('st-message')) sc.message = e.target.value;
  save('settings');
});

function renderSettings() {
  const s = S.settings;
  for (const box of $$('#sceneTexts [data-scene]')) {
    const sc = s.scenes[box.dataset.scene];
    const title = $('.st-title', box);
    if (title) setIfIdle(title, sc.title);
    const msg = $('.st-message', box);
    if (msg) setIfIdle(msg, sc.message);
  }
  const logoSrc = s.logo === 'default' ? 'assets/logo.svg' : s.logo;
  $('#logoPreview').innerHTML = logoSrc
    ? `<img src="${esc(logoSrc)}" alt="" style="${s.logo === 'default' ? 'filter:brightness(0) invert(1)' : ''}">`
    : 'No logo';
  $('#logoStyle').value = s.logoStyle;
  $('#accent').value = s.accent;
  $('#position').value = s.position;
  $('#sheetPos').value = s.sheetPos || 'left';
  $('#scale').value = s.scale;
  $('#scaleOut').textContent = Math.round(s.scale * 100) + '%';
  $('#showAds').checked = s.showAds;
  setIfIdle($('#adInterval'), s.adInterval);
  setIfIdle($('#adSize'), s.adSize);
}

function renderStorage() {
  const note = $('#storageNote');
  if (store.mode === 'server') {
    note.textContent = `Saved online. Every device you log in on uses the same players, ads, settings and scores${store.user ? ` (logged in as ${store.user})` : ''}.`;
    note.className = 'status ok storage-note';
  } else {
    note.textContent = store.warning || 'Saved in this browser only (no server found). Deploy to Azure for online storage, login and phone scoring.';
    note.className = 'status storage-note' + (store.warning ? ' warn' : '');
  }
  $('#logoutBtn').hidden = store.mode !== 'server';
  $('#remoteCard').hidden = store.mode !== 'server';
}

$('#logoutBtn').addEventListener('click', async () => {
  store.flush();
  await store.logout();
  location.reload();
});

// OBS connection (stored per device)
$('#obsHost').addEventListener('change', e => { obsCfg.host = cleanHost(e.target.value) || 'localhost'; e.target.value = obsCfg.host; saveObsCfg(); });
$('#obsPort').addEventListener('change', e => { obsCfg.port = clampInt(e.target.value, 1, 65535, 4455); e.target.value = obsCfg.port; saveObsCfg(); });
$('#obsPassword').addEventListener('change', e => { obsCfg.password = e.target.value; saveObsCfg(); });
$('#obsAuto').addEventListener('change', e => { obsCfg.auto = e.target.checked; saveObsCfg(); });
$('#obsConnect').addEventListener('click', () => {
  if (obs.status === 'connected' || obs.status === 'connecting') obs.disconnect();
  else connectObs();
});
$('#obsPill').addEventListener('click', () => showTab('settings'));
$('#obsHost').value = obsCfg.host;
$('#obsPort').value = obsCfg.port;
$('#obsPassword').value = obsCfg.password;
$('#obsAuto').checked = obsCfg.auto;

function connectObs() {
  obs.connect({ host: obsCfg.host, port: obsCfg.port, password: obsCfg.password });
}

function setObsStatusText(text, kind = '') {
  const el = $('#obsStatus');
  el.textContent = text;
  el.className = 'status ' + kind;
}

function renderObsStatus() {
  const st = obs.status;
  $('#obsPill').className = 'obs-pill ' + st;
  $('#obsPillText').textContent = { connected: 'OBS: live', connecting: 'OBS: …', error: 'OBS: error', disconnected: 'OBS: off' }[st];
  $('#obsConnect').textContent = st === 'connected' || st === 'connecting' ? 'Disconnect' : 'Connect';
  if (st === 'connected') {
    setObsStatusText('Connected. The overlay in OBS updates instantly.', 'ok');
  } else if (st === 'error') {
    setObsStatusText(obs.detail, 'error');
  } else if (st === 'connecting') {
    setObsStatusText(obs.detail ? `Connecting… ${obs.detail}` : 'Connecting…');
  } else if (store?.mode === 'server') {
    setObsStatusText('Not connected. That\'s fine: OBS still picks up changes from the server within a couple of seconds.');
  } else {
    setObsStatusText('Not connected. Only the preview on this page updates.');
  }
}

obs.addEventListener('status', () => {
  renderObsStatus();
  if (obs.status === 'connected') {
    lastObsAssetsKey = null;
    sendToObs(buildPayload(S, Date.now()), true);
    loadObsScenes();
    startRelay();
  } else {
    obsScenes = [];
    obsLiveScene = '';
    stopRelay();
  }
  renderObsScenes();
});

// ---------------------------------------------------------------------------
// OBS scenes: one button per scene in OBS, in OBS's order; the live one is lit.
// Connected here: clicking switches OBS's program scene (with OBS's current transition).
// Not connected here: the buttons work through the control panel on the OBS computer
// (usually an OBS Custom Browser Dock), which relays (see relay.js):
//   it reports OBS's scenes and live scene, and carries out scene requests from other devices.
// ---------------------------------------------------------------------------

obs.eventSubscriptions = EVENTS_SCENES;
let obsScenes = [];         // scene names, top to bottom as in OBS
let obsLiveScene = '';
let obsPendingScene = '';   // clicked, waiting for OBS
let relayTimer = null;      // another device: no answer from the OBS computer yet

// --- On the OBS computer: relay for the other devices ---
let stopCommandWatch = null;
let heartbeat = null;
let relaying = false;

function publishObsState() {
  if (store?.mode !== 'server' || obs.status !== 'connected') return;
  relaying = true;
  putRelay('state', { scenes: obsScenes, live: obsLiveScene }).catch(() => {});
}

// Asks OBS which scene is live, rather than trusting the last event, so a missed event
// can't leave this page (and the other devices) with the wrong one.
async function refreshLiveScene() {
  if (obs.status !== 'connected') return;
  try {
    const { currentProgramSceneName: name } = await obs.request('GetCurrentProgramScene');
    if (name && name !== obsLiveScene) {
      obsLiveScene = name;
      noteLiveScene(name);
      renderObsScenes();
    }
  } catch { /* keep what we have */ }
}

function beat() {
  heartbeat = later(async () => {
    if (!stopCommandWatch) return; // stopped meanwhile
    await refreshLiveScene();
    publishObsState();
    beat();
  }, RELAY_HEARTBEAT_MS);
}

async function startRelay() {
  if (store?.mode !== 'server' || stopCommandWatch) return;
  stopCommandWatch = await startCommandWatch(async cmd => { // a request from another device
    if (obs.status !== 'connected') return;
    if (cmd.action === 'replay') { runReplay(); return; }
    if (cmd.action === 'replay-stop') { endReplay(); return; }
    if (!obsScenes.includes(cmd.scene)) return;
    await refreshLiveScene();
    if (cmd.scene === obsLiveScene) { publishObsState(); return; } // already live: confirm it
    obs.request('SetCurrentProgramScene', { sceneName: cmd.scene }).catch(err => toast(`OBS: ${err.message}`, true));
  });
  heartbeat?.();
  beat();
}

function stopRelay() {
  stopCommandWatch?.();
  stopCommandWatch = null;
  heartbeat?.();
  heartbeat = null;
  if (relaying) putRelay('state', { scenes: [], live: '' }).catch(() => {}); // no longer connected: hide the buttons elsewhere
  relaying = false;
}

// --- Instant replay macro (on the computer connected to OBS) ---
// Puts the replay scene live, then after the replay length goes back to the scene that
// was live before. Switching to another scene meanwhile cancels the return.
let replayTimer = null;
let lastNonReplayScene = '';  // where the replay goes back to

let replayDelay = null;       // the Dynamic Delay filter being replayed: { source, duration, slowSpeed }
let toLiveTimer = null;       // after the replay: the filter back to live once the transition is done

// The first source in the scene with a Dynamic Delay filter (Exeldro's plugin), or null.
async function findDelayFilter(scene) {
  try {
    const { sceneItems } = await obs.request('GetSceneItemList', { sceneName: scene });
    for (const item of [...sceneItems].reverse()) { // top of the scene first
      const { filters } = await obs.request('GetSourceFilterList', { sourceName: item.sourceName }).catch(() => ({ filters: [] }));
      const f = filters.find(x => x.filterKind === 'dynamic_delay_filter' && x.filterEnabled);
      if (!f) continue;
      const { defaultFilterSettings: d } = await obs.request('GetSourceFilterDefaultSettings', { filterKind: 'dynamic_delay_filter' }).catch(() => ({ defaultFilterSettings: {} }));
      const set = { ...d, ...f.filterSettings };
      return { source: item.sourceName, duration: Number(set.duration) || 10, slowSpeed: Math.abs(Number(set.slow_forward)) || 50 };
    }
  } catch { /* no filter: the scene just goes live */ }
  return null;
}

// Press one of the Dynamic Delay filter's hotkeys (skip_begin, skip_end, forward, slow_forward…)
const delayKey = (delay, hotkeyName) =>
  obs.request('TriggerHotkeyByName', { hotkeyName, contextName: delay.source }).catch(err => toast(`OBS: ${err.message}`, true));

async function runReplay() {
  if (obs.status !== 'connected') return;
  const scene = replayScene(S.settings, obsScenes);
  if (!scene) { toast('No replay scene in OBS. Pick one under Settings → Instant replay.', true); return; }
  replayTimer?.();
  toLiveTimer?.();
  const slow = !!S.settings.replay.slow;
  replayDelay = await findDelayFilter(scene);
  if (replayDelay) {
    // The filter only records while its source is drawn in the live scene: not in it,
    // the replay is one frozen picture.
    const { videoActive } = await obs.request('GetSourceActive', { sourceName: replayDelay.source }).catch(() => ({ videoActive: true }));
    if (!videoActive) toast(`"${replayDelay.source}" isn't in the scene that was live, so it has nothing recorded. Add it at the bottom of every scene you replay from.`, true);
    await delayKey(replayDelay, 'skip_begin');                        // back to the start of the buffer
    await delayKey(replayDelay, slow ? 'slow_forward' : 'forward');   // and play from there
  }
  const auto = replayDelay ? replayDelay.duration * (slow ? 100 / replayDelay.slowSpeed : 1) : 10;
  const seconds = replaySeconds(S.settings) || auto;
  replayTimer = later(endReplay, seconds * 1000); // again while it's up: starts over
  renderObsScenes();
  if (obsLiveScene !== scene) {
    try { await obs.request('SetCurrentProgramScene', { sceneName: scene }); }
    catch (err) { replayTimer?.(); replayTimer = null; toast(`OBS: ${err.message}`, true); renderObsScenes(); }
  }
}

async function endReplay() {
  replayTimer?.();
  replayTimer = null;
  await refreshLiveScene();
  const scene = replayScene(S.settings, obsScenes);
  const back = lastNonReplayScene && obsScenes.includes(lastNonReplayScene) ? lastNonReplayScene : obsScenes.find(n => n !== scene);
  if (obs.status === 'connected' && obsLiveScene === scene && back) {
    obs.request('SetCurrentProgramScene', { sceneName: back }).catch(err => toast(`OBS: ${err.message}`, true));
  }
  // Started before this page was (re)loaded: still put the filter back to live
  if (!replayDelay && scene && obs.status === 'connected') replayDelay = await findDelayFilter(scene);
  delayBackToLive();
  renderObsScenes();
}

// The filter back to live at normal speed, once the transition away from the replay is over
// (so the jump isn't seen), ready for the next replay.
async function delayBackToLive() {
  const delay = replayDelay;
  replayDelay = null;
  if (!delay || obs.status !== 'connected') return;
  let wait = 300;
  try { wait = ((await obs.request('GetCurrentSceneTransition')).transitionDuration || 0) + 300; } catch { /* cut */ }
  toLiveTimer?.();
  toLiveTimer = later(() => {
    if (obs.status !== 'connected') return;
    delayKey(delay, 'skip_end');
    delayKey(delay, 'forward');
  }, wait);
}

function noteLiveScene(name) {
  const scene = replayScene(S.settings, obsScenes);
  if (name !== scene) {
    lastNonReplayScene = name;
    if (replayTimer) { // switched away by hand: no return, but the filter goes back to live
      replayTimer?.();
      replayTimer = null;
      delayBackToLive();
    }
  }
}

// --- On any other device: OBS's scenes as reported by the OBS computer ---
const relay = new RelayWatcher(() => {
  if (obsPendingScene && relay.state.live === obsPendingScene) {
    obsPendingScene = '';
    clearTimeout(relayTimer);
  }
  renderObsScenes();
});

async function loadObsScenes() {
  try {
    const r = await obs.request('GetSceneList');
    obsScenes = [...r.scenes].sort((a, b) => b.sceneIndex - a.sceneIndex).map(s => s.sceneName);
    obsLiveScene = r.currentProgramSceneName || '';
    noteLiveScene(obsLiveScene);
    publishObsState();
  } catch (err) {
    obsScenes = [];
    setObsStatusText(err.message, 'error');
  }
  renderObsScenes();
}

obs.addEventListener('obs', e => {
  const { eventType, eventData } = e.detail || {};
  if (eventType === 'CurrentProgramSceneChanged') {
    obsLiveScene = eventData.sceneName;
    obsPendingScene = '';
    noteLiveScene(obsLiveScene);
    publishObsState();
    renderObsScenes();
  } else if (['SceneListChanged', 'SceneCreated', 'SceneRemoved', 'SceneNameChanged'].includes(eventType)) {
    loadObsScenes();
  }
});

function renderObsScenes() {
  const connected = obs.status === 'connected';
  const viaRelay = !connected && relay.online;
  const scenes = connected ? obsScenes : viaRelay ? relay.state.scenes : [];
  const live = connected ? obsLiveScene : relay.state.live;
  $('#obsScenesConnect').hidden = connected || viaRelay || obs.status === 'connecting';
  $('#obsScenesNote').textContent = connected
    ? (obsScenes.length ? 'Click a scene to put it live' : 'No scenes in OBS')
    : viaRelay ? 'Click a scene to put it live (through the control panel in OBS)'
    : obs.status === 'connecting' ? 'Connecting to OBS…'
    : obs.status === 'error' ? obs.detail
    : 'To switch scenes from any device, open this control panel in OBS (Docks → Custom Browser Docks) and connect it to OBS there. If OBS is on this computer, connect here.';
  const html = scenes.map(name => `<button class="btn obs-scene${name === live ? ' live' : ''}${name === obsPendingScene ? ' pending' : ''}" data-scene="${esc(name)}">${esc(name)}</button>`).join('');
  const list = $('#obsSceneList');
  if (list.innerHTML !== html) list.innerHTML = html;

  // Instant replay
  const rScene = replayScene(S.settings, scenes);
  $('#replayRow').hidden = !scenes.length;
  const replayLive = !!rScene && live === rScene;
  $('#replayGo').disabled = !rScene;
  $('#replayGo').textContent = replayLive ? '▶ Replay again' : '▶ Instant replay';
  $('#replayStop').hidden = !replayLive;
  const secs = replaySeconds(S.settings);
  $('#replayNote').textContent = !rScene ? 'No replay scene: pick one under Settings → Instant replay'
    : `${rScene}${S.settings.replay.slow ? ' in slow motion' : ''}, ${secs ? `${secs} s` : 'as long as its delay'}, then back`;
  setIfIdle($('#replayScene'), S.settings.replay.scene);
  setIfIdle($('#replaySeconds'), secs || '');
  $('#replaySlow').checked = !!S.settings.replay.slow;
  const names = scenes.map(n => `<option value="${esc(n)}"></option>`).join('');
  if ($('#obsSceneNames').innerHTML !== names) $('#obsSceneNames').innerHTML = names;
}

$('#replayGo').addEventListener('click', () => {
  if (obs.status === 'connected') runReplay();
  else relay.request('', 'replay').catch(err => toast(err.message, true));
});
$('#replayStop').addEventListener('click', () => {
  if (obs.status === 'connected') endReplay();
  else relay.request('', 'replay-stop').catch(err => toast(err.message, true));
});
$('#replayScene').addEventListener('change', e => {
  S.settings.replay.scene = e.target.value.trim();
  save('settings');
  renderObsScenes();
});
$('#replaySeconds').addEventListener('change', e => {
  S.settings.replay.seconds = replaySeconds({ replay: { seconds: e.target.value } });
  e.target.value = S.settings.replay.seconds || '';
  save('settings');
  renderObsScenes();
});
$('#replaySlow').addEventListener('change', e => {
  S.settings.replay.slow = e.target.checked;
  save('settings');
  renderObsScenes();
});

$('#obsSceneList').addEventListener('click', e => {
  const b = e.target.closest('.obs-scene');
  if (!b) return;
  if (obs.status !== 'connected') { // through the OBS computer
    // Lit already: still ask, in case what we were told is out of date (OBS just confirms it)
    if (b.dataset.scene === relay.state.live) { relay.request(b.dataset.scene).catch(err => toast(err.message, true)); return; }
    obsPendingScene = b.dataset.scene;
    renderObsScenes();
    relay.request(obsPendingScene).catch(err => toast(err.message, true));
    clearTimeout(relayTimer);
    relayTimer = setTimeout(() => {
      if (!obsPendingScene) return;
      obsPendingScene = '';
      renderObsScenes();
      toast('OBS did not switch. Check that the control panel in OBS is open and connected to OBS.', true);
    }, 10000);
    return;
  }
  obsPendingScene = b.dataset.scene === obsLiveScene ? '' : b.dataset.scene;
  renderObsScenes();
  obs.request('SetCurrentProgramScene', { sceneName: b.dataset.scene }).catch(err => {
    obsPendingScene = '';
    renderObsScenes();
    toast(`OBS: ${err.message}`, true);
  });
});
$('#obsScenesConnect').addEventListener('click', () => connectObs());

// Backup
async function inlineImage(url) {
  if (!url || url === 'default' || url.startsWith('data:')) return url;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await readFile(await res.blob());
  } catch { return null; }
}

async function uploadIfInline(url) {
  if (!url || url === 'default' || !url.startsWith('data:')) return url;
  return store.storeImage(url);
}

$('#exportBtn').addEventListener('click', async () => {
  const btn = $('#exportBtn');
  btn.disabled = true;
  try {
    const data = {
      app: 'BigBoyOverlay',
      version: 2,
      exported: new Date().toISOString(),
      settings: { ...S.settings, logo: await inlineImage(S.settings.logo) },
      match: S.match,
      matches: S.matches,
      players: await Promise.all(S.players.map(async p => ({ ...p, photo: await inlineImage(p.photo) }))),
      ads: await Promise.all(S.ads.map(async a => ({ ...a, image: await inlineImage(a.image) }))),
      adPages: S.adPages, // product photos stay as links to the store
    };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `bigboy-overlay-backup-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } finally {
    btn.disabled = false;
  }
});

$('#importFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'BigBoyOverlay') throw new Error('This is not a Big Boy Overlay backup file.');
    if (!confirm(`Replace your current matches (${listMatches(S).length}), players (${S.players.length}), ads (${S.ads.length}), ad pages (${S.adPages.length}) and settings with this backup?`)) return;
    toast('Importing…');
    const next = withDefaults(data);
    for (const k of ['obsHost', 'obsPort', 'obsPassword', 'obsAuto', 'title', 'mode', 'replayDate']) delete next.settings[k]; // from old backups
    next.settings.logo = await uploadIfInline(next.settings.logo);
    for (const p of next.players) p.photo = await uploadIfInline(p.photo);
    for (const a of next.ads) a.image = await uploadIfInline(a.image);
    S = next;
    renderAll();
    save(...KEYS);
    toast(`Imported ${S.players.length} players and ${S.ads.length} ads`);
  } catch (err) { toast(err.message, true); }
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

function renderAll() {
  renderMatch();
  renderMatches();
  renderPlayers();
  renderAds();
  renderAdPages();
  renderSettings();
}

(async () => {
  store = await openStore();
  store.onError = msg => toast(msg, true);
  await ensureLoggedIn(store);

  S = withDefaults(store.docs);
  // Older versions kept OBS details in settings: move them to this device.
  if (S.settings.obsHost !== undefined) {
    obsCfg.host = S.settings.obsHost || obsCfg.host;
    obsCfg.port = S.settings.obsPort || obsCfg.port;
    obsCfg.password = S.settings.obsPassword || obsCfg.password;
    obsCfg.auto = !!S.settings.obsAuto;
    saveObsCfg();
    for (const k of ['obsHost', 'obsPort', 'obsPassword', 'obsAuto']) delete S.settings[k];
    store.save('settings', S.settings);
  }
  // Older versions kept the title, Live/Replay and date in settings: they now belong to the match.
  if (['title', 'mode', 'replayDate'].some(k => k in S.settings)) {
    store.save('match', S.match);
    for (const k of ['title', 'mode', 'replayDate']) delete S.settings[k];
    store.save('settings', S.settings);
  }

  // Changes made on another device (e.g. scoring from the phone).
  store.onRemoteChange(keys => {
    const fresh = withDefaults(store.docs);
    for (const k of keys) S[k] = fresh[k];
    lastChange = Date.now();
    renderAll();
    renderObsScenes();
    schedulePublish();
  });
  if (store.mode === 'server') relay.start(); // scenes from the control panel in OBS, when this one isn't connected

  renderAll();
  renderStorage();
  renderObsStatus();
  renderObsScenes();
  publish();
  if (obsCfg.auto) connectObs();
})();
