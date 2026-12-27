// Shared data model: defaults, and turning stored data into what the overlay draws.

export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/**
 * A match's start time ("2027-01-09T19:00", local time, as a datetime-local input gives it)
 * for people: "Sat, Jan 9 · 7:00 PM", or "Sat, Jan 9" without the time. '' if not set.
 */
export function formatStart(value, withTime = true) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  if (!withTime) return date;
  return `${date} · ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

/**
 * Game types, and how each one is scored:
 *   games   `score` is games (racks) won, a race to `target`; "Hill" shows one game out
 *   points  Straight Pool: `score` is points (one per ball), a race to `target` points;
 *           fouls take a point off, so the score can go below zero
 *   frames  Snooker: `score` is frames won, a race to `target` frames; `points` is the
 *           current frame's score (1–7 a ball), cleared when a frame is won
 *   balls   One Pocket, Bank Pool: `score` is games won, a race to `target` games; `points`
 *           is the current game's ball count, a race to `ballTarget` balls (per side, for
 *           spots). Fouls take a ball off, so it can go below zero. Reaching `ballTarget`
 *           wins the game: `score` goes up and both ball counts go back to 0.
 *   teams   BCA team formats: each side is a team with a roster, and the match is a fixed
 *           lineup of games (see TEAM_FORMATS) scored one by one on a score sheet
 *           (`m.sheet`). `score` is games won, counted from the sheet.
 * `target` / `ballTarget` are what a new match (or a change of game type) starts with, and
 * `targetStep` how far the remote's race buttons move the race; `tab` is a shorter label for the overlay.
 */
export const GAME_TYPES = [
  { id: '8ball', label: '8 Ball', scoring: 'games', target: 7 },
  { id: '9ball', label: '9 Ball', scoring: 'games', target: 9 },
  { id: '10ball', label: '10 Ball', scoring: 'games', target: 7 },
  { id: 'mixed89', label: '8/9 Ball Mixed', scoring: 'games', target: 7, mixed: true },
  { id: 'straight', label: 'Straight Pool', scoring: 'points', target: 100, targetStep: 5 },
  { id: 'onepocket', label: 'One Pocket', scoring: 'balls', target: 3, ballTarget: 8 },
  { id: 'snooker', label: 'Snooker', scoring: 'frames', target: 4 },
  { id: 'bank', label: 'Bank Pool', scoring: 'balls', target: 3, ballTarget: 5 },
  { id: 'bca8-s1', label: 'BCA 8 Ball Teams · Stage 1', tab: '8-Ball', scoring: 'teams', format: 's1x5', target: 0 },
  { id: 'bca9-s1', label: 'BCA 9 Ball Teams · Stage 1', tab: '9-Ball', scoring: 'teams', format: 's1x3', target: 0 },
  { id: 'bca8-s2', label: 'BCA 8 Ball Teams · Stage 2', tab: '8-Ball', scoring: 'teams', format: 's2x5', target: 13 },
  { id: 'bca9-s2', label: 'BCA 9 Ball Teams · Stage 2', tab: '9-Ball', scoring: 'teams', format: 's2x3', target: 11 },
];

/**
 * The lineup of a BCA team format, as on the BCAPL World Championships score sheets.
 * Each round, home position h plays visitor position ((h - 1 + offset) % players) + 1,
 * the offset going up by one each round. `breaks` gives who breaks in each round:
 * h = home in every game, v = visitor, a = alternating, starting with home.
 */
function lineup(players, breaks) {
  const games = [];
  [...breaks].forEach((b, r) => {
    for (let h = 1; h <= players; h++) {
      const brk = b === 'a' ? (h % 2 ? 'h' : 'v') : b;
      games.push({ round: r + 1, h, v: ((h - 1 + r) % players) + 1, brk });
    }
  });
  return games;
}

/**
 * Stage 1 is a round robin: all 15 games are played, and the score is games won (no race:
 * `target` is 0).
 * Stage 2 is a race (at most 11 for 3-player teams, 13 for 5-player): play stops once
 * a team reaches it, so later games on the sheet may never be played.
 */
export const TEAM_FORMATS = {
  s1x3: { players: 3, allPlayed: true, games: lineup(3, 'hvhva') },   // 9 Ball, 15 games
  s1x5: { players: 5, allPlayed: true, games: lineup(5, 'hva') },     // 8 Ball, 15 games
  s2x3: { players: 3, allPlayed: false, games: lineup(3, 'hvhvhva') }, // 9 Ball, 21 games
  s2x5: { players: 5, allPlayed: false, games: lineup(5, 'hvhva') },   // 8 Ball, 25 games
};

/** The game type with this id, or 8 Ball (matches from before game types were 8 Ball). */
export const gameType = id => GAME_TYPES.find(g => g.id === id) || GAME_TYPES[0];

/** The team format of a BCA team match, or null for any other game type. */
export const teamFormat = m => TEAM_FORMATS[gameType(m.game).format] || null;

/** Game types that keep a running count inside each game or frame (`points`). */
export const hasPoints = m => ['frames', 'balls'].includes(gameType(m.game).scoring);

/** Allowed score and race values for a match's game type. */
export function scoreLimits(m) {
  const fmt = teamFormat(m);
  if (fmt) return { min: 0, max: fmt.games.length, targetMax: fmt.games.length, targetStep: 1 };
  return gameType(m.game).scoring === 'points'
    ? { min: -99, max: 999, targetMax: 999, targetStep: gameType(m.game).targetStep || 1 }
    : { min: 0, max: 99, targetMax: 99, targetStep: 1 };
}

const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// ---------------------------------------------------------------------------
// Sets: a match of several sets, each a race to the side's game target.
//   m.sets    = how many sets (1 = a single race, no sets)
//   m.setsAll = false: best of m.sets, the match ends when a side has won more than half;
//               true: every set is played (2 or 3 sets), and the side with more sets wins,
//               or with sets level, the side with more games in all (else a tie)
//   m.setLog  = finished sets: [{ p1: games, p2: games, w: 'p1' | 'p2' }]
// The side's `score` is its games in the set being played. A set ends when a side
// reaches its race; the score stays up until the next game is scored, which starts
// the next set.
// ---------------------------------------------------------------------------

export const SET_OPTIONS = [1, 3, 5, 7, 9];  // best of
export const SETS_ALL_OPTIONS = [2, 3];      // every set played

/** The Sets dropdown value for a match: '1', '3' … for best of, 'a2' / 'a3' for every set played. */
export const setsValue = m => (m.setsAll ? `a${m.sets}` : String(m.sets));

// ---------------------------------------------------------------------------
// 8/9 Ball Mixed: the game changes between 8-Ball and 9-Ball every game, or every set.
//   m.mix = { first: '8' | '9', every: 'game' | 'set' }
// The game on the table comes from how many games (or sets) have been played.
// ---------------------------------------------------------------------------

export const isMixed = m => !!gameType(m.game).mixed;
const otherGame = g => (g === '8' ? '9' : '8');

/** '8' or '9': the game being played now in an 8/9 Ball Mixed match ('' for other game types). */
export function mixedGame(m) {
  if (!isMixed(m)) return '';
  const { first, every } = m.mix;
  let n;
  if (setsOn(m) && every === 'set') {
    n = m.setLog.length + (setsInfo(m).setOver ? 1 : 0); // a won set's next game starts the next set
  } else {
    n = m.p1.score + m.p2.score + (setsOn(m) ? m.setLog.reduce((t, x) => t + x.p1 + x.p2, 0) : 0);
  }
  return n % 2 ? otherGame(first) : first;
}

/** Play the other game now (and alternate from there): for when the order changes at the table. */
export function switchMixed(m) {
  m.mix.first = otherGame(m.mix.first);
}

/** Sets are offered for the rack games (8, 9 and 10 Ball). */
export const canUseSets = m => gameType(m.game).scoring === 'games';

/** True if a match is played in sets. */
export const setsOn = m => canUseSets(m) && m.sets > 1;

/** The side that has won the set being played (reached its race), or ''. */
const setWinner = m => (m.p1.score >= m.p1.target ? 'p1' : m.p2.score >= m.p2.target ? 'p2' : '');

/**
 * Sets won by each side, games won in all sets, the set being played, whether the match
 * is over, and its winner ('p1', 'p2', or '' while it's on or after a tie).
 */
export function setsInfo(m) {
  const won = { p1: 0, p2: 0 };
  const games = { p1: m.p1.score, p2: m.p2.score };
  const log = setsOn(m) ? m.setLog : [];
  for (const x of log) { won[x.w]++; games.p1 += x.p1; games.p2 += x.p2; }
  const cur = setsOn(m) ? setWinner(m) : '';
  if (cur) won[cur]++;
  const need = Math.floor(m.sets / 2) + 1;
  const ahead = t => (t.p1 > t.p2 ? 'p1' : t.p2 > t.p1 ? 'p2' : '');
  let over, winner = '';
  if (m.setsAll) {
    over = log.length + (cur ? 1 : 0) >= m.sets;
    if (over) winner = ahead(won) || ahead(games);
  } else {
    over = won.p1 >= need || won.p2 >= need;
    if (over) winner = ahead(won);
  }
  return { count: m.sets, all: !!m.setsAll, need, won, games, number: log.length + 1, setOver: !!cur, over, winner };
}

/**
 * After a score change in a sets match, what happened to the sets: "Shane wins set 2 (7–5)",
 * "Shane wins the match, 2–1 in sets", or '' if no set was won. `before` is setsInfo from before.
 */
export function setsMessage(m, before, nameOf) {
  if (!setsOn(m)) return '';
  const after = setsInfo(m);
  const { p1, p2 } = after.won;
  const hi = t => Math.max(t.p1, t.p2), lo = t => Math.min(t.p1, t.p2);
  if (after.over && !before.over) {
    if (!after.winner) return `Match tied: sets ${p1}–${p2}, games ${after.games.p1}–${after.games.p2}`;
    return p1 !== p2
      ? `${nameOf(after.winner)} wins the match, ${hi(after.won)}–${lo(after.won)} in sets`
      : `${nameOf(after.winner)} wins the match on games, ${hi(after.games)}–${lo(after.games)} (sets ${p1}–${p2})`;
  }
  const side = ['p1', 'p2'].find(k => after.won[k] > before.won[k]);
  return side ? `${nameOf(side)} wins set ${after.number} (${m.p1.score}–${m.p2.score})` : '';
}

/**
 * Change the sets: a dropdown value ('1', '3' … best of; 'a2' / 'a3' every set played).
 * Turning sets off drops the finished sets.
 */
export function setSets(m, value) {
  const v = String(value);
  const all = v.startsWith('a');
  const n = parseInt(all ? v.slice(1) : v, 10);
  const ok = (all ? SETS_ALL_OPTIONS : SET_OPTIONS).includes(n);
  m.sets = ok ? n : 1;
  m.setsAll = ok && all;
  if (m.sets === 1) m.setLog = [];
}

// +1 game for a side in a sets match; starts the next set if the last one is finished.
function setGameUp(m, side) {
  if (setsInfo(m).over) return;
  const w = setWinner(m);
  if (w) {
    m.setLog.push({ p1: m.p1.score, p2: m.p2.score, w });
    m.p1.score = 0;
    m.p2.score = 0;
  }
  m[side].score = Math.min(m[side].score + 1, m[side].target);
}

// −1 game. At 0–0 (just after a new set started) it goes back into the last set.
function setGameDown(m, side) {
  if (m[side].score > 0) { m[side].score--; return; }
  if (m.p1.score || m.p2.score || !m.setLog.length) return;
  const last = m.setLog.pop();
  m.p1.score = last.p1;
  m.p2.score = last.p2;
  m[side].score = Math.max(0, m[side].score - 1);
}

// ---------------------------------------------------------------------------
// BCA team score sheets
//   m.sheet = { home: 'p1' | 'p2', results: [{ w: 'h' | 'v' | '', hs: '', vs: '' }] }
// One result per game on the sheet: who won it, and the name of a substitute who
// played it instead of the roster player (hs = home, vs = visitor). Results are kept
// as home/visitor, so swapping sides on the scoreboard only flips `home`.
// Each side's roster (m.p1.roster) is its players by position number.
// ---------------------------------------------------------------------------

const blankResult = () => ({ w: '', hs: '', vs: '' });

/** Home ('h') or visitor ('v') for a side of a team match. */
export const sheetSide = (m, side) => (m.sheet?.home === side ? 'h' : 'v');
const sideOf = (m, hv) => (hv === 'h' ? m.sheet.home : m.sheet.home === 'p1' ? 'p2' : 'p1');

/** Give a team match a sheet and rosters that fit its format (keeping what's there). */
function fitSheet(m) {
  const fmt = teamFormat(m);
  if (!fmt) return;
  const old = m.sheet && typeof m.sheet === 'object' ? m.sheet : {};
  const results = Array.isArray(old.results) ? old.results : [];
  m.sheet = {
    home: old.home === 'p2' ? 'p2' : 'p1',
    results: fmt.games.map((_, i) => ({ ...blankResult(), ...results[i] })),
  };
  for (const side of ['p1', 'p2']) {
    // Each side is a team: `name` is the team name, not a library player
    m[side].playerId = null;
    m[side].playerId2 = null;
    const roster = Array.isArray(m[side].roster) ? m[side].roster : [];
    m[side].roster = Array.from({ length: Math.max(fmt.players, roster.length) }, (_, i) => String(roster[i] ?? ''));
  }
  m.doubles = false;
  if (fmt.allPlayed) { m.p1.target = 0; m.p2.target = 0; } // no race in stage 1
  recountSheet(m);
}

/** Scores of a team match are the games each team has won on the sheet. */
function recountSheet(m) {
  for (const side of ['p1', 'p2']) {
    const hv = sheetSide(m, side);
    m[side].score = m.sheet.results.filter(r => r.w === hv).length;
  }
}

/** True once a stage 2 team has reached its race (stage 1 plays every game). */
export function sheetDecided(m) {
  const fmt = teamFormat(m);
  if (!fmt || fmt.allPlayed) return false;
  return ['p1', 'p2'].some(side => m[side].target > 0 && m[side].score >= m[side].target);
}

/** Index of the game being played: the first one without a result, or -1 when the match is over. */
export function currentGame(m) {
  if (!teamFormat(m) || sheetDecided(m)) return -1;
  return m.sheet.results.findIndex(r => !r.w);
}

/** Who plays game i: { round, h, v, brk, home, visitor, homeSub, visitorSub } with player names. */
export function sheetGame(m, i) {
  const g = teamFormat(m).games[i];
  const r = m.sheet.results[i];
  const name = (hv, pos, sub) => sub.trim() || m[sideOf(m, hv)].roster[pos - 1]?.trim() || `Player ${pos}`;
  return {
    ...g,
    home: name('h', g.h, r.hs),
    visitor: name('v', g.v, r.vs),
    homeSub: !!r.hs.trim(),
    visitorSub: !!r.vs.trim(),
  };
}

/** Record (or, with '', clear) who won game i: 'h', 'v' or ''. */
export function setSheetResult(m, i, w) {
  if (!m.sheet?.results[i]) return;
  m.sheet.results[i].w = w;
  recountSheet(m);
}

/** A substitute for game i ('' to go back to the roster player). */
export function setSheetSub(m, i, hv, name) {
  if (!m.sheet?.results[i]) return;
  m.sheet.results[i][hv === 'h' ? 'hs' : 'vs'] = String(name || '').trim().slice(0, 40);
}

/** "Race to 7" (or "Race to 9/7" for different races), or "15 games" in BCA stage 1. */
export function raceText(m) {
  const fmt = teamFormat(m);
  if (fmt?.allPlayed) return `${fmt.games.length} games`;
  const race = `Race to ${m.p1.target === m.p2.target ? m.p1.target : `${m.p1.target}/${m.p2.target}`}`;
  if (!setsOn(m)) return race;
  return m.setsAll ? `${race} · ${m.sets} sets` : `${race} · Best of ${m.sets} sets`;
}

/** "4–2", or in a sets match "Sets 1–0 · 4–2" (sets won, then games in this set). */
export function scoreText(m) {
  const games = `${m.p1.score}–${m.p2.score}`;
  if (!setsOn(m)) return games;
  const { won } = setsInfo(m);
  return `Sets ${won.p1}–${won.p2} · ${games}`;
}

/**
 * Swap the two sides on the scoreboard. In a team match the home/visitor role stays with
 * the side, so the teams trade it too; the lineup changes with it, so the sheet starts over.
 */
export function swapSides(m) {
  [m.p1, m.p2] = [m.p2, m.p1];
  m.setLog = (m.setLog || []).map(x => ({ p1: x.p2, p2: x.p1, w: x.w === 'p1' ? 'p2' : 'p1' }));
  if (m.sheet) {
    m.sheet.results = m.sheet.results.map(blankResult);
    recountSheet(m);
  }
}

/** True if any game on a team match's sheet has a result or a substitute. */
export const sheetStarted = m => !!m.sheet?.results.some(r => r.w || r.hs || r.vs);

/**
 * Make the visiting team the home team (and the other way round), as after a lag or
 * coin toss. The lineup depends on who is home, so the sheet starts over.
 */
export function swapHome(m) {
  if (!m.sheet) return;
  m.sheet.home = m.sheet.home === 'p1' ? 'p2' : 'p1';
  m.sheet.results = m.sheet.results.map(blankResult);
  recountSheet(m);
}

/** Switch a match's game type: races (and ball races) go to that game's usual length. */
export function setGameType(m, id) {
  const g = gameType(id);
  const wasTeams = !!teamFormat(m);
  const sameFormat = teamFormat(m) === TEAM_FORMATS[g.format];
  m.game = g.id;
  for (const side of ['p1', 'p2']) {
    m[side].target = g.target;
    m[side].ballTarget = g.ballTarget || 0;
    m[side].points = 0;
    m[side].score = clamp(m[side].score, scoreLimits(m).min, scoreLimits(m).max);
  }
  if (g.scoring === 'teams') {
    if (!sameFormat) m.sheet = null; // a different lineup: start a new sheet
    fitSheet(m);
  } else if (wasTeams) {
    resetScores(m);
  }
  if (!canUseSets(m)) m.setLog = [];
}

/**
 * Change a side's score (games, points or frames). Winning a frame or game clears the running counts.
 * Team matches: +1 records a win for that team in the game being played, −1 takes back its latest win.
 */
export function addScore(m, side, delta) {
  if (teamFormat(m)) {
    const hv = sheetSide(m, side);
    for (let k = 0; k < Math.abs(delta); k++) {
      const i = delta > 0 ? currentGame(m) : m.sheet.results.map(r => r.w).lastIndexOf(hv);
      if (i < 0) break;
      m.sheet.results[i].w = delta > 0 ? hv : '';
    }
    recountSheet(m);
    return;
  }
  if (setsOn(m)) {
    for (let k = 0; k < Math.abs(delta); k++) (delta > 0 ? setGameUp : setGameDown)(m, side);
    return;
  }
  const { min, max } = scoreLimits(m);
  const before = m[side].score;
  m[side].score = clamp(before + delta, min, max);
  if (hasPoints(m) && m[side].score > before) {
    m.p1.points = 0;
    m.p2.points = 0;
  }
}

/**
 * Add to (or, with a negative delta, take off) a side's count in the current frame or game.
 * Ball games: reaching the ball race wins the game. Returns true when it does.
 */
export function addPoints(m, side, delta) {
  if (gameType(m.game).scoring !== 'balls') {
    m[side].points = clamp((m[side].points || 0) + delta, 0, 999);
    return false;
  }
  m[side].points = clamp((m[side].points || 0) + delta, -99, 99);
  if (delta > 0 && m[side].ballTarget > 0 && m[side].points >= m[side].ballTarget) {
    addScore(m, side, 1);
    m.p1.points = 0; // also when the games score was already at its cap
    m.p2.points = 0;
    return true;
  }
  return false;
}

/** Change a side's race, within the game type's limits. */
export function setTarget(m, side, value) {
  const n = parseInt(value, 10);
  if (Number.isFinite(n)) m[side].target = clamp(n, 1, scoreLimits(m).targetMax);
}

/** Ball games: change how many balls a side needs to win a game. */
export function setBallTarget(m, side, value) {
  const n = parseInt(value, 10);
  if (Number.isFinite(n)) m[side].ballTarget = clamp(n, 1, 99);
}

/** Scores back to 0; a team match gets a clean score sheet (rosters stay). */
export function resetScores(m) {
  for (const side of ['p1', 'p2']) { m[side].score = 0; m[side].points = 0; }
  if (m.sheet?.results) m.sheet.results = m.sheet.results.map(blankResult);
  m.setLog = [];
}

/**
 * A blank match. `adIds: null` means "use the ads switched on in the library".
 * In doubles each side also has a partner: `playerId2` / `name2`.
 */
export function newMatch(fields = {}) {
  // `roster`: a team's players by position, in BCA team matches (`name` is then the team name)
  const side = name => ({ playerId: null, name, playerId2: null, name2: '', score: 0, points: 0, target: GAME_TYPES[0].target, ballTarget: 0, roster: [] });
  return {
    id: uid(),
    title: '',
    mode: 'live',
    replayDate: today(),
    startsAt: '',   // start date and time, local ("2027-01-09T19:00"), for listings and promo images
    game: GAME_TYPES[0].id,
    doubles: false,
    mix: { first: '8', every: 'game' }, // 8/9 Ball Mixed (see mixedGame)
    setsAll: false, // true: every set is played (see setsInfo)
    sets: 1,        // best of this many sets; 1 = a single race (see setsInfo)
    setLog: [],     // finished sets
    p1: side('Player 1'),
    p2: side('Player 2'),
    sheet: null,    // BCA team matches: the score sheet (see fitSheet)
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
  { id: 'store', label: 'Store ad pages', title: 'Store', message: '', noText: true },
];

// ---------------------------------------------------------------------------
// Store ad pages: full-screen pages (overlay.html?scene=store) that take turns, each a
// category of products from the bigboytourneys.com store.
//   adPages = [{ id, title, enabled, seconds, products: [{ id, url, name, price, image }] }]
// `seconds` 0 means the default in settings.store. `price` is a number, or null.
// ---------------------------------------------------------------------------

export const STORE_DEFAULTS = {
  seconds: 20,
  heading: 'We will be right back', // big, at the top of every page; the category goes under it
  headline: 'Buy these today at BigBoyTourneys.com',
  points: 'Fast shipping to all 50 states\nBest prices guaranteed',
  call: 'Call 304-780-8560 for more information',
};

export function newAdPage(fields = {}) {
  return { id: uid(), title: '', enabled: true, seconds: 0, products: [], ...fields };
}

export function newProduct(fields = {}) {
  return { id: uid(), url: '', name: '', price: null, image: '', ...fields };
}

/** "$1,225" for whole dollars, "$1,049.50" otherwise; '' without a price. */
export function formatPrice(price) {
  if (price === null || price === undefined || price === '' || !Number.isFinite(Number(price))) return '';
  const n = Number(price);
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
}

function normalizeAdPage(p) {
  const out = { ...newAdPage(), ...p };
  out.enabled = out.enabled !== false;
  out.seconds = Math.max(0, Math.min(600, parseInt(out.seconds, 10) || 0));
  out.products = (Array.isArray(out.products) ? out.products : [])
    .filter(x => x && typeof x === 'object')
    .map(x => ({ ...newProduct(), ...x }));
  return out;
}

function sceneDefaults() {
  const out = {};
  for (const s of SCENES) if (s.id !== 'match') out[s.id] = { title: s.title, message: s.message };
  return out;
}

// Instant replay macro: rewind the replay scene's Dynamic Delay filter to the start of its
// buffer, put the scene live, and after the replay go back to the scene that was live before.
//   scene   '' = the first OBS scene with "replay" in its name
//   seconds 0 = as long as the delay buffer (10 s if the scene has no Dynamic Delay filter)
//   slow    play the replay at the filter's slow-motion speed
export const REPLAY_DEFAULTS = { scene: '', seconds: 0, slow: false };

/** The OBS scene the instant replay uses, from the scenes OBS has ('' if none fits). */
export function replayScene(settings, scenes) {
  const want = settings?.replay?.scene;
  if (want && scenes.includes(want)) return want;
  return scenes.find(n => /replay/i.test(n)) || '';
}

/** The replay length set by hand, in seconds, or 0 for "as long as the delay buffer". */
export function replaySeconds(settings) {
  const n = Number(settings?.replay?.seconds) || 0;
  return n > 0 ? Math.min(120, Math.max(2, Math.round(n))) : 0;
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
      sheetPos: 'left',       // BCA team matches: score sheet grid 'left' | 'right' | 'off'
      store: { ...STORE_DEFAULTS }, // store ad pages: default seconds and the banner text
      youtube: '@bigboytourneys', // promo images: "Watch live on YouTube" with this channel ('' = leave it off)
      replay: { ...REPLAY_DEFAULTS }, // instant replay macro (see replayScene)
      scenes: sceneDefaults(),
    },
    match: newMatch({ id: 'match-1' }), // the match on air
    matches: [],   // every saved match; the on-air one is kept up to date in `match`
    players: [],   // { id, name, photo }
    ads: [],       // { id, name, image, enabled, duration, glow }
    adPages: [],   // store ad pages (see newAdPage)
  };
}

export const KEYS = ['settings', 'match', 'matches', 'players', 'ads', 'adPages'];

function normalizeMatch(m, fallback = {}) {
  const base = newMatch();
  const out = { ...base, ...fallback, ...m };
  if (!out.id) out.id = base.id;
  for (const side of ['p1', 'p2']) out[side] = { ...base[side], ...out[side] };
  out.doubles = !!out.doubles;
  out.setsAll = !!out.setsAll && SETS_ALL_OPTIONS.includes(out.sets);
  if (!out.setsAll && !SET_OPTIONS.includes(out.sets)) out.sets = 1;
  out.mix = { first: out.mix?.first === '9' ? '9' : '8', every: out.mix?.every === 'set' ? 'set' : 'game' };
  out.setLog = Array.isArray(out.setLog)
    ? out.setLog.filter(x => x && (x.w === 'p1' || x.w === 'p2')).map(x => ({ p1: Number(x.p1) || 0, p2: Number(x.p2) || 0, w: x.w }))
    : [];
  out.startsAt = typeof out.startsAt === 'string' ? out.startsAt : '';
  out.game = gameType(out.game).id;
  const ballTarget = gameType(out.game).ballTarget;
  if (ballTarget) for (const side of ['p1', 'p2']) if (!(out[side].ballTarget > 0)) out[side].ballTarget = ballTarget;
  if (teamFormat(out)) fitSheet(out);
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
  out.settings.store = { ...STORE_DEFAULTS, ...out.settings.store };
  out.settings.replay = { ...REPLAY_DEFAULTS, ...out.settings.replay };
  out.adPages = out.adPages.filter(p => p && typeof p === 'object').map(normalizeAdPage);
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

/** The store ad pages for the overlay: switched-on pages that have products. */
function storePayload(data) {
  const st = data.settings.store || STORE_DEFAULTS;
  const seconds = Math.max(5, Number(st.seconds) || STORE_DEFAULTS.seconds);
  return {
    heading: st.heading ?? STORE_DEFAULTS.heading,
    headline: st.headline ?? STORE_DEFAULTS.headline,
    points: String(st.points ?? '').split('\n').map(s => s.trim()).filter(Boolean),
    call: st.call ?? '',
    pages: (data.adPages || []).filter(p => p.enabled && p.products?.some(x => x.name || x.image)).map(p => ({
      id: p.id,
      title: p.title,
      seconds: Math.max(5, Number(p.seconds) || seconds),
      products: p.products.filter(x => x.name || x.image).map(x => ({ name: x.name, price: formatPrice(x.price), image: x.image })),
    })),
  };
}

/**
 * Build what the overlay renders. Images are passed as an `assets` map
 * (id -> URL or data URL) so they can be sent separately from score changes.
 */
export function buildPayload(data, v = Date.now()) {
  const s = data.settings;
  const m = data.match;
  const game = gameType(m.game);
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
    if (hasPoints(m)) out.points = ms.points || 0;
    // Sets: the big score is sets won; the games in this set go in the small box
    if (sets) Object.assign(out, { score: sets.won[key], points: ms.score });
    if (game.scoring === 'balls') out.ballTarget = ms.ballTarget;
    if (cur) out.player = key === m.sheet.home ? cur.home : cur.visitor; // who's at the table now
    return out;
  };

  const sets = setsOn(m) ? setsInfo(m) : null;

  // BCA team matches: the score sheet, one row per game
  const fmt = teamFormat(m);
  const curIndex = fmt ? currentGame(m) : -1;
  const cur = curIndex >= 0 ? sheetGame(m, curIndex) : null;
  const team = fmt && {
    home: m.sheet.home,
    allPlayed: fmt.allPlayed,
    current: curIndex,
    games: fmt.games.map((_, i) => {
      const g = sheetGame(m, i);
      return { round: g.round, home: g.home, visitor: g.visitor, homeSub: g.homeSub, visitorSub: g.visitorSub, brk: g.brk, w: m.sheet.results[i].w };
    }),
  };

  const ads = adsForMatch(m, data.ads).filter(a => a.image).map(a => {
    const id = 'ad:' + a.id;
    assets[id] = a.image;
    return { id, duration: a.duration || s.adInterval, glow: !!a.glow };
  });

  const state = {
    title: m.title,
    mode: m.mode,
    replayDate: m.replayDate,
    game: { label: game.label, tab: isMixed(m) ? `Mixed · ${mixedGame(m)}-Ball` : game.tab || game.label, scoring: game.scoring },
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
    team,
    sets: sets && { count: sets.count, all: sets.all, number: sets.number, setOver: sets.setOver, over: sets.over, winner: sets.winner },
    sheetPos: s.sheetPos || 'left',
    ads,
    store: storePayload(data),
  };
  const assetsKey = Object.entries(assets).map(([k, val]) => `${k}:${val.length}:${val.slice(-24)}`).sort().join('|');
  return { v, state, assets, assetsKey };
}
