// Phone remote: change scores, players and the match on air from anywhere.
import {
  withDefaults, buildPayload, today, listMatches, activateMatch, matchLabel, slotKeys,
  GAME_TYPES, gameType, scoreLimits, setGameType, addScore, addPoints, setTarget, setBallTarget, resetScores, sideLabel, raceText,
  replayScene,
  teamFormat, sheetSide, sheetGame, currentGame, sheetDecided, setSheetResult, swapSides, sheetStarted,
  canUseSets, setsOn, setsInfo, setSets, setsMessage, setsValue, isMixed, mixedGame, switchMixed,
} from './state.js';
import { openStore } from './store.js';
import { ensureLoggedIn } from './auth.js';
import { publishLocal } from './sync.js';
import { RelayWatcher } from './relay.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const setIfIdle = (el, value) => { if (document.activeElement !== el) el.value = value ?? ''; };

let store;
let S;
let syncError = false;

let toastTimer;
function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 5000 : 2000);
}

function save(...keys) {
  for (const k of keys) store.save(k, S[k]);
  syncError = false;
  // Same-browser overlay (e.g. testing locally) updates straight away.
  publishLocal(buildPayload(S, Date.now()));
  renderSync();
}

const playerById = id => S.players.find(p => p.id === id);

// ---------------------------------------------------------------------------

function wirePlayer(card) {
  const side = card.dataset.side;
  const m = () => S.match[side];

  const bump = delta => {
    const wasOver = sheetOver();
    const sets = setsInfo(S.match);
    addScore(S.match, side, delta);
    noteSheetEnd(wasOver);
    const note = setsMessage(S.match, sets, k => sideLabel(S.match, k, S.players));
    const next = isMixed(S.match) && delta > 0 && !setsInfo(S.match).over ? `Next game: ${mixedGame(S.match)}-Ball` : '';
    if (note || next) toast([note, next].filter(Boolean).join(' · '));
    navigator.vibrate?.(15);
    render();
    const el = $('.r-score', card);
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
    save('match');
  };
  $('.r-plus', card).addEventListener('click', () => bump(1));
  $('.r-minus', card).addEventListener('click', () => bump(-1));

  // Straight Pool races move in steps of 5 points; everything else one at a time.
  const target = dir => {
    setTarget(S.match, side, (Number(m().target) || 1) + dir * scoreLimits(S.match).targetStep);
    render();
    save('match');
  };
  $('.r-tplus', card).addEventListener('click', () => target(1));
  $('.r-tminus', card).addEventListener('click', () => target(-1));

  $$('.r-pt', card).forEach(b => b.addEventListener('click', () => {
    const wonGame = addPoints(S.match, side, Number(b.dataset.n));
    navigator.vibrate?.(wonGame ? [30, 60, 30] : 10);
    render();
    save('match');
    if (wonGame) toast(`${sideLabel(S.match, side, S.players)} wins the game (${S.match.p1.score}–${S.match.p2.score})`);
  }));

  const ballTarget = delta => {
    setBallTarget(S.match, side, (Number(m().ballTarget) || 1) + delta);
    render();
    save('match');
  };
  $('.r-bplus', card).addEventListener('click', () => ballTarget(1));
  $('.r-bminus', card).addEventListener('click', () => ballTarget(-1));

  for (const box of $$('.r-slot', card)) {
    const [idKey, nameKey] = slotKeys(Number(box.dataset.slot));
    $('.r-pick', box).addEventListener('change', e => {
      const id = e.target.value || null;
      if (!id && m()[idKey]) m()[nameKey] = playerById(m()[idKey])?.name || m()[nameKey];
      m()[idKey] = id;
      render();
      save('match');
    });
    $('.r-name', box).addEventListener('input', e => {
      m()[nameKey] = e.target.value;
      save('match');
    });
  }
}
$$('.r-player').forEach(wirePlayer);

$$('#mode button').forEach(b => b.addEventListener('click', () => {
  S.match.mode = b.dataset.v;
  if (S.match.mode === 'replay' && !S.match.replayDate) S.match.replayDate = today();
  render();
  save('match');
}));

// Match on air
$('#activeMatch').addEventListener('change', e => {
  const keys = activateMatch(S, e.target.value);
  if (!keys.length) return;
  render();
  save(...keys);
  toast(`On air: ${matchLabel(S.match, S.players)}`);
});

// OBS scenes: switched by the control panel on the OBS computer (see relay.js)
let scenePending = '';
let sceneTimer = null;
const relay = new RelayWatcher(() => {
  if (scenePending && relay.state.live === scenePending) { scenePending = ''; clearTimeout(sceneTimer); }
  renderScenes();
});
function renderScenes() {
  const on = relay.online;
  $('#rScenes').hidden = store?.mode !== 'server'; // shown with a note while OBS isn't connected
  $('#rScenesOff').hidden = on;
  const html = on ? relay.state.scenes.map(name => `<button class="r-scene${name === relay.state.live ? ' live' : ''}${name === scenePending ? ' pending' : ''}" data-scene="${esc(name)}">${esc(name)}</button>`).join('') : '';
  const list = $('#rSceneList');
  if (list.innerHTML !== html) list.innerHTML = html;
  const rScene = on ? replayScene(S.settings, relay.state.scenes) : '';
  $('#rReplay').hidden = !rScene;
  const replayLive = !!rScene && relay.state.live === rScene;
  $('#rReplayGo').textContent = replayLive ? '▶ Again' : '▶ Instant replay';
  $('#rReplayStop').hidden = !replayLive;
}
$('#rReplayGo').addEventListener('click', () => {
  navigator.vibrate?.(15);
  relay.request('', 'replay').catch(err => toast(err.message, true));
});
$('#rReplayStop').addEventListener('click', () => {
  navigator.vibrate?.(15);
  relay.request('', 'replay-stop').catch(err => toast(err.message, true));
});
$('#rSceneList').addEventListener('click', e => {
  const b = e.target.closest('.r-scene');
  if (!b) return;
  navigator.vibrate?.(15);
  // Lit already: still ask, in case what we were told is out of date (OBS just confirms it)
  if (b.dataset.scene === relay.state.live) { relay.request(b.dataset.scene).catch(err => toast(err.message, true)); return; }
  scenePending = b.dataset.scene;
  renderScenes();
  relay.request(scenePending).catch(err => toast(err.message, true));
  clearTimeout(sceneTimer);
  sceneTimer = setTimeout(() => {
    if (!scenePending) return;
    scenePending = '';
    renderScenes();
    toast('OBS did not switch. Check the control panel in OBS.', true);
  }, 10000);
});

$('#replayDate').addEventListener('input', e => { S.match.replayDate = e.target.value; save('match'); });
$('#showBoard').addEventListener('change', e => { S.settings.showBoard = e.target.checked; save('settings'); });
$('#doubles').addEventListener('change', e => {
  S.match.doubles = e.target.checked;
  render();
  save('match');
});
$('#mixSwitch').addEventListener('click', () => {
  switchMixed(S.match);
  render();
  save('match');
  toast(`Now playing ${mixedGame(S.match)}-Ball`);
});
$('#sets').addEventListener('change', e => {
  if (S.match.setLog.length && Number(e.target.value) === 1
    && !confirm('Turning sets off drops the sets already played. Continue?')) { e.target.value = setsValue(S.match); return; }
  setSets(S.match, e.target.value);
  render();
  save('match');
  toast(raceText(S.match));
});
const SWAP_CLEARS = 'Swapping sides also swaps the home and visiting teams. The lineup changes with the home team, so the score sheet will be cleared (results and subs). Swap anyway?';
$('#swap').addEventListener('click', () => {
  if (teamFormat(S.match) && sheetStarted(S.match) && !confirm(SWAP_CLEARS)) return;
  swapSides(S.match);
  render();
  save('match');
});
$('#game').innerHTML = GAME_TYPES.map(g => `<option value="${g.id}">${esc(g.label)}</option>`).join('');
$('#game').addEventListener('change', e => {
  setGameType(S.match, e.target.value);
  render();
  save('match');
  toast(`${gameType(S.match.game).label}: ${raceText(S.match).toLowerCase()}`);
});
$('#reset').addEventListener('click', () => {
  if (!confirm('Reset both scores to 0?')) return;
  resetScores(S.match);
  render();
  save('match');
});

// BCA team matches: the score sheet
const sheetOver = () => !!teamFormat(S.match) && currentGame(S.match) < 0;
function noteSheetEnd(wasOver) {
  const m = S.match;
  if (!teamFormat(m) || wasOver || currentGame(m) >= 0) return;
  navigator.vibrate?.([30, 60, 30, 60, 30]);
  const [a, b] = [m.p1, m.p2];
  if (a.score === b.score) toast(`All games played: ${a.score}–${b.score}`);
  else toast(`${(a.score > b.score ? a : b).name || 'Team'} wins the match ${Math.max(a.score, b.score)}–${Math.min(a.score, b.score)}`);
}

function renderSheet() {
  const m = S.match;
  const fmt = teamFormat(m);
  $('#rSheet').hidden = !fmt;
  if (!fmt) return;
  const cur = currentGame(m);
  const home = m[m.sheet.home];
  const visitor = m[m.sheet.home === 'p1' ? 'p2' : 'p1'];
  $('#rSheetStatus').textContent = `${home.score}–${visitor.score} · ${
    sheetDecided(m) ? 'match over' : cur >= 0 ? `game ${cur + 1} of ${fmt.games.length}` : 'all games played'}`;
  const html = fmt.games.map((_, i) => {
    const g = sheetGame(m, i);
    const w = m.sheet.results[i].w;
    const cls = ['r-sr', i === cur ? 'cur' : '', i > 0 && g.round !== fmt.games[i - 1].round ? 'new-round' : ''].filter(Boolean).join(' ');
    const btn = (hv, text) => `<button class="r-w ${hv}${w === hv ? ' on' : w ? ' lost' : ''}" data-i="${i}" data-hv="${hv}">${
      g.brk === hv && hv === 'h' ? '<span class="brk">●</span>' : ''}${esc(text)}${g.brk === hv && hv === 'v' ? '<span class="brk">●</span>' : ''}</button>`;
    return `<div class="${cls}"><span class="n">${i + 1}</span>${btn('h', g.home)}${btn('v', g.visitor)}</div>`;
  }).join('');
  const rows = $('#rSheetRows');
  if (rows.innerHTML !== html) rows.innerHTML = html;
}

$('#rSheetRows').addEventListener('click', e => {
  const b = e.target.closest('button[data-hv]');
  if (!b) return;
  const m = S.match;
  const i = Number(b.dataset.i);
  const wasOver = sheetOver();
  setSheetResult(m, i, m.sheet.results[i].w === b.dataset.hv ? '' : b.dataset.hv);
  navigator.vibrate?.(15);
  render();
  save('match');
  noteSheetEnd(wasOver);
});

// ---------------------------------------------------------------------------

function render() {
  const sorted = [...S.players].sort((a, b) => a.name.localeCompare(b.name));
  const options = '<option value="">Custom name…</option>' +
    sorted.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  const game = gameType(S.match.game);
  const fmt = teamFormat(S.match);
  $('#doublesRow').hidden = !!fmt;
  const sets = setsOn(S.match) ? setsInfo(S.match) : null;
  $('#setsRow').hidden = !canUseSets(S.match);
  $('#sets').value = setsValue(S.match);
  $('#mixSwitch').hidden = !isMixed(S.match);
  if (isMixed(S.match)) $('#mixSwitch').textContent = `Now ${mixedGame(S.match)}-Ball · ⇄`;

  for (const card of $$('.r-player')) {
    const side = card.dataset.side;
    const m = S.match[side];
    card.classList.toggle('team', !!fmt);
    card.dataset.team = fmt ? (sheetSide(S.match, side) === 'h' ? 'Home team' : 'Visiting team') : '';
    for (const box of $$('.r-slot', card)) {
      const slot = Number(box.dataset.slot);
      box.hidden = slot === 2 && (!S.match.doubles || !!fmt);
      const [idKey, nameKey] = slotKeys(slot);
      const player = m[idKey] && playerById(m[idKey]);
      const pick = $('.r-pick', box);
      if (pick.innerHTML !== options) pick.innerHTML = options;
      pick.value = player ? player.id : '';
      $('.r-head', box).hidden = !!fmt; // team names are typed
      const name = $('.r-name', box);
      name.hidden = !!player;
      if (slot === 1) name.placeholder = fmt ? 'Team name' : `${side === 'p1' ? 'Player 1' : 'Player 2'} name`;
      setIfIdle(name, m[nameKey]);
      const photo = $('.r-photo', box);
      photo.hidden = !player?.photo;
      if (player?.photo && photo.getAttribute('src') !== player.photo) photo.src = player.photo;
    }
    $('.r-score', card).textContent = m.score;
    $('.r-sets', card).hidden = !sets;
    if (sets) $('.r-sets-val', card).textContent = sets.won[side];
    $('.r-target', card).textContent = m.target;
    const counts = $('.r-points', card);
    const balls = game.scoring === 'balls';
    counts.hidden = game.scoring !== 'frames' && !balls;
    counts.classList.toggle('balls', balls);
    $('.r-points-label', counts).textContent = balls ? 'Balls this game' : 'Frame points';
    $('.r-points-val', card).textContent = m.points || 0;
    $('.r-ball-race', counts).hidden = !balls;
    $('.r-ball-target', counts).textContent = m.ballTarget || '';
    $('.r-race-label', card).textContent = sets ? 'Race per set' : { games: 'Race to', points: 'Race to (points)', frames: 'Race to (frames)', balls: 'Race to (games)', teams: 'Race to' }[game.scoring];
    $('.r-race:not(.r-ball-race)', card).hidden = !!fmt?.allPlayed; // stage 1: every game is played
  }
  renderSheet();
  $('#game').value = game.id;

  $$('#mode button').forEach(b => b.classList.toggle('active', b.dataset.v === S.match.mode));
  $('#replayDate').hidden = S.match.mode !== 'replay';
  setIfIdle($('#replayDate'), S.match.replayDate);
  $('#showBoard').checked = S.settings.showBoard;
  $('#doubles').checked = S.match.doubles;

  const matchOptions = listMatches(S).map(m =>
    `<option value="${esc(m.id)}">${esc(matchLabel(m, S.players))}</option>`).join('');
  const sel = $('#activeMatch');
  if (sel.innerHTML !== matchOptions) sel.innerHTML = matchOptions;
  sel.value = S.match.id;}

function renderSync() {
  const busy = store.pending?.size || store.inflight?.size;
  if (!busy) syncError = false; // failed saves stay pending until they go through
  const el = $('#sync');
  el.className = 'sync' + (syncError ? ' error' : busy ? ' saving' : '');
  $('#syncText').textContent = syncError ? 'Not saved' : busy ? 'Saving…' : 'Saved';
}
setInterval(() => store && renderSync(), 400);

// Keep the phone screen on while scoring.
let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && !wakeLock && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    }
  } catch { /* not supported or denied */ }
}
document.addEventListener('click', keepAwake);
document.addEventListener('visibilitychange', keepAwake);

// ---------------------------------------------------------------------------

(async () => {
  store = await openStore();
  store.onError = msg => { syncError = true; toast(msg, true); };
  await ensureLoggedIn(store);
  if (store.mode !== 'server') {
    const banner = $('#banner');
    banner.textContent = store.warning || 'No server found, so changes here are saved in this browser only. Phone scoring works once the site is deployed to Azure.';
    banner.hidden = false;
  }
  S = withDefaults(store.docs);
  store.onRemoteChange(keys => {
    const fresh = withDefaults(store.docs);
    for (const k of keys) S[k] = fresh[k];
    render();
    if (keys.includes('settings')) renderScenes(); // the replay scene may have changed
  });
  if (store.mode === 'server') relay.start();
  render();
  renderSync();
})();
