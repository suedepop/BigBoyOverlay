// Phone remote: change scores, players and the match on air from anywhere.
import { withDefaults, buildPayload, today, listMatches, activateMatch, matchLabel, slotKeys } from './state.js';
import { openStore } from './store.js';
import { ensureLoggedIn } from './auth.js';
import { publishLocal } from './sync.js';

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
    m().score = Math.max(0, Math.min(999, m().score + delta));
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

  const target = delta => {
    m().target = Math.max(1, Math.min(99, (Number(m().target) || 1) + delta));
    render();
    save('match');
  };
  $('.r-tplus', card).addEventListener('click', () => target(1));
  $('.r-tminus', card).addEventListener('click', () => target(-1));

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

$('#replayDate').addEventListener('input', e => { S.match.replayDate = e.target.value; save('match'); });
$('#showBoard').addEventListener('change', e => { S.settings.showBoard = e.target.checked; save('settings'); });
$('#doubles').addEventListener('change', e => {
  S.match.doubles = e.target.checked;
  render();
  save('match');
});
$('#swap').addEventListener('click', () => {
  [S.match.p1, S.match.p2] = [S.match.p2, S.match.p1];
  render();
  save('match');
});
$('#reset').addEventListener('click', () => {
  if (!confirm('Reset both scores to 0?')) return;
  S.match.p1.score = 0;
  S.match.p2.score = 0;
  render();
  save('match');
});

// ---------------------------------------------------------------------------

function render() {
  const sorted = [...S.players].sort((a, b) => a.name.localeCompare(b.name));
  const options = '<option value="">Custom name…</option>' +
    sorted.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');

  for (const card of $$('.r-player')) {
    const m = S.match[card.dataset.side];
    for (const box of $$('.r-slot', card)) {
      const slot = Number(box.dataset.slot);
      box.hidden = slot === 2 && !S.match.doubles;
      const [idKey, nameKey] = slotKeys(slot);
      const player = m[idKey] && playerById(m[idKey]);
      const pick = $('.r-pick', box);
      if (pick.innerHTML !== options) pick.innerHTML = options;
      pick.value = player ? player.id : '';
      const name = $('.r-name', box);
      name.hidden = !!player;
      setIfIdle(name, m[nameKey]);
      const photo = $('.r-photo', box);
      photo.hidden = !player?.photo;
      if (player?.photo && photo.getAttribute('src') !== player.photo) photo.src = player.photo;
    }
    $('.r-score', card).textContent = m.score;
    $('.r-target', card).textContent = m.target;
  }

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
  });
  render();
  renderSync();
})();
