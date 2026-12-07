// Shared data model: defaults, and turning stored data into what the overlay draws.

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function defaults() {
  return {
    settings: {
      title: '',
      mode: 'live',
      replayDate: today(),
      showBoard: true,
      position: 'bottom',
      scale: 1,
      accent: '#f5b301',
      logo: 'default',        // 'default' | null | image URL / data URL
      logoStyle: 'white',
      showAds: true,
      adInterval: 15,
      adWidth: 420,
    },
    match: {
      p1: { playerId: null, name: 'Player 1', score: 0, target: 7 },
      p2: { playerId: null, name: 'Player 2', score: 0, target: 7 },
    },
    players: [],   // { id, name, photo }
    ads: [],       // { id, name, image, enabled, duration }
  };
}

export const KEYS = ['settings', 'match', 'players', 'ads'];

export function withDefaults(raw) {
  const d = defaults();
  const out = {};
  for (const key of KEYS) {
    const v = raw?.[key];
    if (v == null) out[key] = d[key];
    else if (Array.isArray(d[key])) out[key] = Array.isArray(v) ? v : d[key];
    else out[key] = { ...d[key], ...v };
  }
  for (const side of ['p1', 'p2']) out.match[side] = { ...d.match[side], ...out.match[side] };
  return out;
}

/**
 * Build what the overlay renders. Images are passed as an `assets` map
 * (id -> URL or data URL) so they can be sent separately from score changes.
 */
export function buildPayload(data, v = Date.now()) {
  const s = data.settings;
  const assets = {};

  let logo = null;
  if (s.logo === 'default') logo = 'default';
  else if (s.logo) { logo = 'logo'; assets.logo = s.logo; }

  const side = key => {
    const m = data.match[key];
    const p = m.playerId && data.players.find(x => x.id === m.playerId);
    let photo = null;
    if (p?.photo) { photo = 'player:' + p.id; assets[photo] = p.photo; }
    return { name: p ? p.name : m.name, photo, score: m.score, target: m.target };
  };

  const ads = data.ads.filter(a => a.enabled && a.image).map(a => {
    const id = 'ad:' + a.id;
    assets[id] = a.image;
    return { id, duration: a.duration || s.adInterval };
  });

  const state = {
    title: s.title,
    mode: s.mode,
    replayDate: s.replayDate,
    showBoard: s.showBoard,
    position: s.position,
    scale: s.scale,
    accent: s.accent,
    logo,
    logoStyle: s.logoStyle,
    showAds: s.showAds,
    adWidth: s.adWidth,
    p1: side('p1'),
    p2: side('p2'),
    ads,
  };
  const assetsKey = Object.entries(assets).map(([k, val]) => `${k}:${val.length}:${val.slice(-24)}`).sort().join('|');
  return { v, state, assets, assetsKey };
}
