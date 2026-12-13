// Shared data model: defaults, and turning stored data into what the overlay draws.

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/**
 * A blank match. `adIds: null` means "use the ads switched on in the library".
 * In doubles each side also has a partner: `playerId2` / `name2`.
 */
export function newMatch(fields = {}) {
  return {
    id: uid(),
    title: '',
    mode: 'live',
    replayDate: today(),
    doubles: false,
    p1: { playerId: null, name: 'Player 1', playerId2: null, name2: '', score: 0, target: 7 },
    p2: { playerId: null, name: 'Player 2', playerId2: null, name2: '', score: 0, target: 7 },
    adIds: null,
    ...fields,
  };
}

/** The keys of a side's first player (slot 1) or doubles partner (slot 2). */
export const slotKeys = slot => (slot === 2 ? ['playerId2', 'name2'] : ['playerId', 'name']);

/** A side's player names: one in singles, two in doubles (from the library when linked). */
export function sideNames(m, side, players = []) {
  const ms = m[side];
  const one = slot => {
    const [idKey, nameKey] = slotKeys(slot);
    return ((ms[idKey] && players.find(p => p.id === ms[idKey])?.name) || ms[nameKey] || '').trim();
  };
  return m.doubles ? [one(1), one(2)] : [one(1)];
}

/** "Alex" in singles, "Alex & Sam" in doubles. */
export function sideLabel(m, side, players = []) {
  return sideNames(m, side, players).filter(Boolean).join(' & ') || '?';
}

/**
 * Overlay scenes, each at its own URL (overlay.html?scene=<id>) for its own OBS scene.
 * `match` is the plain scoreboard (overlay.html); the full-screen scenes cover the
 * camera; `replay` and `overhead` are branded screens with see-through windows.
 */
export const SCENES = [
  { id: 'match', label: 'Scoreboard' },
  { id: 'starting', label: 'Starting soon', title: 'We will start shortly', message: '', full: true },
  { id: 'brb', label: 'Be right back', title: 'We will be right back', message: '', full: true },
  { id: 'technical', label: 'Technical difficulties', title: 'Technical difficulties', message: 'Please stand by', full: true },
  { id: 'replay', label: 'Instant replay', title: 'Instant replay', message: '' },
  { id: 'replay-wide', label: 'Instant replay 16:9', title: 'Instant replay', message: '' },
  { id: 'overhead', label: 'Overhead', title: 'Overhead', message: '', noText: true },
  { id: 'overhead-logo', label: 'Overhead + logo', title: 'Overhead', message: '', noText: true },
];

function sceneDefaults() {
  const out = {};
  for (const s of SCENES) if (s.id !== 'match') out[s.id] = { title: s.title, message: s.message };
  return out;
}

export function defaults() {
  return {
    settings: {
      showBoard: true,
      position: 'bottom',
      scale: 1,
      accent: '#f5b301',
      logo: 'default',        // 'default' | null | image URL / data URL
      logoStyle: 'white',
      showAds: true,
      adInterval: 15,
      adSize: 250,
      scenes: sceneDefaults(),
    },
    match: newMatch({ id: 'match-1' }), // the match on air
    matches: [],   // every saved match; the on-air one is kept up to date in `match`
    players: [],   // { id, name, photo }
    ads: [],       // { id, name, image, enabled, duration }
  };
}

export const KEYS = ['settings', 'match', 'matches', 'players', 'ads'];

function normalizeMatch(m, fallback = {}) {
  const base = newMatch();
  const out = { ...base, ...fallback, ...m };
  if (!out.id) out.id = base.id;
  for (const side of ['p1', 'p2']) out[side] = { ...base[side], ...out[side] };
  out.doubles = !!out.doubles;
  if (out.adIds !== null && !Array.isArray(out.adIds)) out.adIds = null;
  return out;
}

export function withDefaults(raw) {
  const d = defaults();
  const out = {};
  for (const key of KEYS) {
    const v = raw?.[key];
    if (v == null) out[key] = d[key];
    else if (Array.isArray(d[key])) out[key] = Array.isArray(v) ? v : d[key];
    else out[key] = { ...d[key], ...v };
  }
  // Older versions kept the title, Live/Replay and date in settings.
  const legacy = {};
  for (const k of ['title', 'mode', 'replayDate']) {
    if (raw?.settings?.[k] !== undefined) legacy[k] = raw.settings[k];
  }
  out.match = normalizeMatch(raw?.match, { id: 'match-1', ...legacy });
  out.matches = out.matches.filter(m => m && typeof m === 'object').map(m => normalizeMatch(m));
  const scenes = sceneDefaults();
  for (const id of Object.keys(scenes)) scenes[id] = { ...scenes[id], ...out.settings.scenes?.[id] };
  out.settings.scenes = scenes;
  delete out.settings.scene; // scenes used to be switched here; each now has its own URL
  return out;
}

/** Every match, with the on-air one taken from `match` (which has the live scores). */
export function listMatches(S) {
  const list = S.matches.map(m => (m.id === S.match.id ? S.match : m));
  if (!list.some(m => m.id === S.match.id)) list.unshift(S.match);
  return list;
}

/** Put a saved match on air. Returns the keys that changed. */
export function activateMatch(S, id) {
  if (id === S.match.id) return [];
  const target = S.matches.find(m => m.id === id);
  if (!target) return [];
  const current = structuredClone(S.match);
  const i = S.matches.findIndex(m => m.id === current.id);
  if (i >= 0) S.matches[i] = current; else S.matches.unshift(current);
  S.match = structuredClone(target);
  return ['matches', 'match'];
}

export function matchLabel(m, players = []) {
  if (m.title?.trim()) return m.title.trim();
  return `${sideLabel(m, 'p1', players)} vs ${sideLabel(m, 'p2', players)}`;
}

/** The ads a match rotates: its own picks, or the ones switched on in the library. */
export function adsForMatch(m, ads) {
  if (Array.isArray(m.adIds)) {
    const picked = new Set(m.adIds);
    return ads.filter(a => picked.has(a.id));
  }
  return ads.filter(a => a.enabled);
}

/**
 * Build what the overlay renders. Images are passed as an `assets` map
 * (id -> URL or data URL) so they can be sent separately from score changes.
 */
export function buildPayload(data, v = Date.now()) {
  const s = data.settings;
  const m = data.match;
  const assets = {};

  let logo = null;
  if (s.logo === 'default') logo = 'default';
  else if (s.logo) { logo = 'logo'; assets.logo = s.logo; }

  const side = key => {
    const ms = m[key];
    const photoOf = id => {
      const p = id && data.players.find(x => x.id === id);
      if (!p?.photo) return null;
      assets['player:' + p.id] = p.photo;
      return 'player:' + p.id;
    };
    const [name, name2] = sideNames(m, key, data.players);
    const out = { name, photo: photoOf(ms.playerId), score: ms.score, target: ms.target };
    if (m.doubles) Object.assign(out, { name2, photo2: photoOf(ms.playerId2) });
    return out;
  };

  const ads = adsForMatch(m, data.ads).filter(a => a.image).map(a => {
    const id = 'ad:' + a.id;
    assets[id] = a.image;
    return { id, duration: a.duration || s.adInterval };
  });

  const state = {
    title: m.title,
    mode: m.mode,
    replayDate: m.replayDate,
    doubles: m.doubles,
    showBoard: s.showBoard,
    position: s.position,
    scale: s.scale,
    accent: s.accent,
    logo,
    logoStyle: s.logoStyle,
    showAds: s.showAds,
    adSize: s.adSize,
    scenes: Object.fromEntries(SCENES.filter(x => x.id !== 'match').map(x => [x.id, {
      title: s.scenes[x.id]?.title?.trim() || x.title,
      message: s.scenes[x.id]?.message || '',
    }])),
    p1: side('p1'),
    p2: side('p2'),
    ads,
  };
  const assetsKey = Object.entries(assets).map(([k, val]) => `${k}:${val.length}:${val.slice(-24)}`).sort().join('|');
  return { v, state, assets, assetsKey };
}
