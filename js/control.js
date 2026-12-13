import { ObsClient, publishLocal, OBS_EVENT } from './sync.js';
import { processImage, readFile } from './image.js';
import {
  defaults, withDefaults, buildPayload, today, KEYS, uid, SCENES,
  newMatch, listMatches, activateMatch, matchLabel, adsForMatch, slotKeys, sideLabel,
} from './state.js';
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
    <div class="score-row">
      <button class="btn score-btn minus" aria-label="${label} score down">−</button>
      <div class="score-val" aria-live="polite">0</div>
      <button class="btn score-btn plus" aria-label="${label} score up">+</button>
    </div>
    <label class="inline">Race to <input type="number" class="target" min="1" max="99"></label>
  </section>`;
}

const matchPlayers = $('#matchPlayers');
matchPlayers.innerHTML = playerCardHTML('p1', 'Player 1') + playerCardHTML('p2', 'Player 2');

function changeScore(side, delta) {
  const m = S.match[side];
  m.score = Math.max(0, Math.min(999, m.score + delta));
  renderMatch();
  save('match');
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
  $('.target', card).addEventListener('input', e => {
    m().target = clampInt(e.target.value, 1, 99, m().target);
    save('match');
  });
});

$('#title').addEventListener('input', e => { S.match.title = e.target.value; renderMatchPicker(); save('match'); });
$$('#mode button').forEach(b => b.addEventListener('click', () => {
  S.match.mode = b.dataset.v;
  if (S.match.mode === 'replay' && !S.match.replayDate) S.match.replayDate = today();
  renderMatch();
  save('match');
}));
$('#replayDate').addEventListener('input', e => { S.match.replayDate = e.target.value; save('match'); });
$('#doubles').addEventListener('change', e => {
  S.match.doubles = e.target.checked;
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
$('#swap').addEventListener('click', () => {
  [S.match.p1, S.match.p2] = [S.match.p2, S.match.p1];
  renderMatch();
  save('match');
});
$('#resetScores').addEventListener('click', () => {
  S.match.p1.score = 0;
  S.match.p2.score = 0;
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
  $('#matchAdsSummary').textContent = adsSummary(mt);
  $('#showBoard').checked = s.showBoard;

  const sorted = [...S.players].sort((a, b) => a.name.localeCompare(b.name));
  const options = '<option value="">Custom name…</option>' +
    sorted.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');

  $('#doubles').checked = mt.doubles;
  for (const side of ['p1', 'p2']) {
    const card = $(`.player-card[data-side=${side}]`);
    const m = S.match[side];
    const label = mt.doubles ? card.dataset.label.replace('Player', 'Team') : card.dataset.label;
    $('.slot[data-slot="1"] .slot-label', card).textContent = label;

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
      setIfIdle(nameInput, player ? player.name : m[nameKey]);
      $('.save-player', box).hidden = !!player || !String(m[nameKey] || '').trim();

      const avatar = $('.avatar', box);
      avatar.hidden = !player?.photo;
      if (player?.photo && avatar.getAttribute('src') !== player.photo) avatar.src = player.photo;
    }

    $('.score-val', card).textContent = m.score;
    setIfIdle($('.target', card), m.target);
  }
}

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
    return `
    <li data-id="${esc(m.id)}" class="${onAir ? 'on-air' : ''}">
      <div class="grow match-info">
        <div class="match-name">${onAir ? '<span class="onair-tag">On air</span>' : ''}${esc(matchLabel(m, S.players))}</div>
        <div class="hint">${esc(sideName(m, "p1"))} <b>${m.p1.score}–${m.p2.score}</b> ${esc(sideName(m, "p2"))} · ${m.doubles ? "Doubles · " : ""}race ${m.p1.target}/${m.p2.target} · ${esc(when)} · ${esc(adsSummary(m))}</div>
      </div>
      ${onAir ? '' : '<button class="btn small primary mair">Put on air</button>'}
      <button class="btn small medit">Edit</button>
      <button class="btn small mcopy" title="New match with the same players and settings, scores at 0">Copy</button>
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
  } else if (e.target.classList.contains('mcopy')) {
    const copy = newMatch({ ...structuredClone(m), id: uid(), title: m.title ? `${m.title} (copy)` : '' });
    copy.p1.score = 0;
    copy.p2.score = 0;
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

function openMatchDialog(id) {
  const src = id && listMatches(S).find(m => m.id === id);
  draftIsNew = !src;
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

  const sorted = [...S.players].sort((a, b) => a.name.localeCompare(b.name));
  const options = '<option value="">Custom name…</option>' +
    sorted.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('#mdDoubles').checked = draft.doubles;
  for (const box of $$('.md-player', dlg)) {
    const ms = draft[box.dataset.side];
    const n = box.dataset.side === 'p1' ? 1 : 2;
    $('.md-side-label', box).textContent = `${draft.doubles ? 'Team' : 'Player'} ${n}`;
    for (const slotEl of $$('.md-slot', box)) {
      const slot = Number(slotEl.dataset.slot);
      slotEl.hidden = slot === 2 && !draft.doubles;
      const [idKey, nameKey] = slotKeys(slot);
      const player = ms[idKey] && playerById(ms[idKey]);
      const pick = $('.md-pick', slotEl);
      pick.innerHTML = options;
      pick.value = player ? player.id : '';
      const name = $('.md-name', slotEl);
      name.value = player ? player.name : ms[nameKey] || '';
      name.disabled = !!player;
    }
    $('.md-target', box).value = ms.target;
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
$('#mdDoubles').addEventListener('change', e => { draft.doubles = e.target.checked; renderDraft(); });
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
    ms().target = clampInt(e.target.value, 1, 99, ms().target);
    e.target.value = ms().target;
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
    d.p1.score = S.match.p1.score;
    d.p2.score = S.match.p2.score;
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
      const image = await uploadImage(file, { max: 1200 });
      S.ads.push({ id: uid(), name: file.name.replace(/\.[^.]+$/, ''), image, enabled: true, duration: null });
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
      <div class="thumb ad-thumb"><img src="${esc(a.image)}" alt=""></div>
      <input type="text" class="grow aname" value="${esc(a.name)}" maxlength="60" aria-label="Ad name">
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
$('#obsHost').addEventListener('change', e => { obsCfg.host = e.target.value.trim() || 'localhost'; saveObsCfg(); });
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
  }
});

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
    if (!confirm(`Replace your current matches (${listMatches(S).length}), players (${S.players.length}), ads (${S.ads.length}) and settings with this backup?`)) return;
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
    schedulePublish();
  });

  renderAll();
  renderStorage();
  renderObsStatus();
  publish();
  if (obsCfg.auto) connectObs();
})();
