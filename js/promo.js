// Promo images for a match (YouTube thumbnail, Facebook post, square), drawn on a canvas.
// The background is one of the pool hall photos in assets/promo-bg, darkened and muted;
// if it can't load, a pool hall drawn here is used instead.
import { sideNames, gameType, formatStart, teamFormat } from './state.js';

export const PROMO_SIZES = [
  { id: 'youtube', label: 'YouTube thumbnail (1280 × 720)', w: 1280, h: 720 },
  { id: 'facebook', label: 'Facebook post / link (1200 × 630)', w: 1200, h: 630 },
  { id: 'square', label: 'Square post (1080 × 1080)', w: 1080, h: 1080 },
];

/** Pool hall photos for the background: each promo picks one at random. */
export const PROMO_BACKGROUNDS = [1, 2, 3, 4, 5, 6].map(n => `assets/promo-bg/hall-${n}.jpg`);

/** A random background index, other than `not` (so "another background" always changes it). */
export function randomBackground(not = -1) {
  const n = PROMO_BACKGROUNDS.length;
  let i = Math.floor(Math.random() * n);
  if (i === not && n > 1) i = (i + 1 + Math.floor(Math.random() * (n - 1))) % n;
  return i;
}

const FONT = '"Oswald", "Bahnschrift SemiCondensed", "Bahnschrift", "Arial Narrow", sans-serif';
const DEFAULT_LOGO = 'assets/logo.svg';

const imageCache = new Map();
function loadImage(src) {
  if (!src) return Promise.resolve(null);
  if (!imageCache.has(src)) {
    imageCache.set(src, new Promise(resolve => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => { imageCache.delete(src); resolve(null); };
      img.src = src;
    }));
  }
  return imageCache.get(src);
}

/** The headline a match starts with: "Live match", "Upcoming match" or "Tournament replay". */
export function defaultHeadline(m) {
  if (m.mode === 'replay') return 'Tournament replay';
  const t = m.startsAt && new Date(m.startsAt);
  return t && t > new Date() ? 'Upcoming match' : 'Live match';
}

/**
 * Draw the promo for match `m` onto `canvas` (resized to the chosen size).
 * opts: { size, headline, players, settings, background } (background: index into PROMO_BACKGROUNDS)
 */
export async function drawPromo(canvas, m, opts) {
  const size = PROMO_SIZES.find(s => s.id === opts.size) || PROMO_SIZES[0];
  const W = size.w, H = size.h;
  const square = H / W > 0.9;
  const s = square ? W / 1100 : Math.min(W / 1280, H / 720); // layout scale
  const accent = opts.settings.accent || '#f5b301';

  const photoOf = id => opts.players.find(p => p.id === id)?.photo || null;
  const sides = ['p1', 'p2'].map(side => {
    const names = sideNames(m, side, opts.players).map(n => n || '');
    const ids = m.doubles ? [m[side].playerId, m[side].playerId2] : [m[side].playerId];
    return { names, photos: ids.map(photoOf) };
  });
  const logoSetting = opts.settings.logo;
  const logoSrc = logoSetting === 'default' ? DEFAULT_LOGO : logoSetting || null;
  const [bg, logo, ...photoImgs] = await Promise.all([
    loadImage(PROMO_BACKGROUNDS[opts.background ?? 0] || null),
    loadImage(logoSrc),
    ...sides.flatMap(sd => sd.photos.map(loadImage)),
  ]);
  let k = 0;
  for (const sd of sides) sd.imgs = sd.photos.map(() => photoImgs[k++]);

  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'alphabetic';

  if (bg) drawPhotoBackground(ctx, bg, W, H);
  else drawPoolHall(ctx, W, H);

  const P = 48 * s;

  // --- Top: logo left, headline + title right
  const logoBox = (square ? 190 : 165) * s;
  if (logo) drawLogo(ctx, logo, P, P * 0.8, logoBox, opts.settings.logoStyle);

  const rightX = W - P;
  const headline = String(opts.headline ?? '').trim().toUpperCase();
  let y = P * 0.8;
  if (headline) {
    ctx.font = `600 ${34 * s}px ${FONT}`;
    const tw = Math.min(ctx.measureText(headline).width, W * 0.55);
    const ph = 58 * s, pw = tw + 44 * s;
    ctx.fillStyle = accent;
    roundRect(ctx, rightX - pw, y, pw, ph, 10 * s);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.textAlign = 'center';
    fitText(ctx, headline, rightX - pw / 2, y + ph / 2 + 12 * s, tw, 34 * s, 600, 2 * s);
    y += ph + 18 * s;
  }
  const title = String(m.title || '').trim().toUpperCase();
  if (title) {
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fff';
    shadow(ctx, 12 * s);
    const maxW = W - P * 2 - logoBox - 30 * s;
    fitText(ctx, title, rightX, y + 40 * s, maxW, 40 * s, 600, 1.5 * s, 24 * s);
    noShadow(ctx);
  }

  // --- Middle: players and VS
  const cy = H * (square ? 0.47 : 0.47);
  const r = (square ? 150 : 128) * s;
  const cx = [W * 0.25, W * 0.75];
  sides.forEach((sd, i) => drawPhotos(ctx, sd, cx[i], cy, r, accent, s));

  ctx.textAlign = 'center';
  ctx.fillStyle = accent;
  shadow(ctx, 20 * s);
  ctx.font = `italic 700 ${(square ? 150 : 128) * s}px ${FONT}`;
  ctx.fillText('VS', W / 2, cy + 45 * s);
  noShadow(ctx);

  // Names under the photos
  const nameW = W * 0.42;
  sides.forEach((sd, i) => {
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    shadow(ctx, 14 * s);
    const top = cy + r + 22 * s;
    const names = sd.names.filter(n => n.trim()).map(n => n.toUpperCase());
    if (names.length > 1) {
      names.forEach((n, j) => fitText(ctx, n, cx[i], top + (48 + j * 54) * s, nameW, 50 * s, 700, 1 * s, 26 * s));
    } else {
      fitText(ctx, names[0] || 'TBD', cx[i], top + 64 * s, nameW, 70 * s, 700, 1 * s, 30 * s);
    }
    noShadow(ctx);
  });

  // --- Bottom bar: start time left, game + race right
  const barH = (square ? 130 : 104) * s;
  const barY = H - barH;
  const grad = ctx.createLinearGradient(0, barY, 0, H);
  grad.addColorStop(0, 'rgba(8, 10, 14, .82)');
  grad.addColorStop(1, 'rgba(8, 10, 14, .95)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, barY, W, barH);
  ctx.fillStyle = accent;
  ctx.fillRect(0, barY, W, 5 * s);

  const g = gameType(m.game);
  const race = m.p1.target === m.p2.target ? `${m.p1.target}` : `${m.p1.target}/${m.p2.target}`;
  const unit = { points: ' points', frames: ' frames' }[g.scoring] || '';
  const balls = g.scoring === 'balls'
    ? ` · ${m.p1.ballTarget === m.p2.ballTarget ? m.p1.ballTarget : `${m.p1.ballTarget}/${m.p2.ballTarget}`} balls`
    : '';
  // BCA stage 1 plays every game on the sheet: "15 games" rather than a race
  const fmt = teamFormat(m);
  const length = fmt?.allPlayed ? `${fmt.games.length} games` : `Race to ${race}${unit}${balls}`;
  const gameLine = `${g.label} · ${length}`.toUpperCase();
  const when = m.mode === 'replay'
    ? (m.replayDate ? `REPLAY · ${formatStart(m.replayDate + 'T00:00', false).toUpperCase()}` : '')
    : (m.startsAt ? formatStart(m.startsAt).toUpperCase() : '');
  const midY = barY + barH / 2 + 16 * s;
  const channel = String(opts.settings.youtube ?? '').trim();
  if (channel) {
    // Where to watch on the right; start time over the game on the left
    const watch = m.mode === 'replay' ? 'WATCH ON YOUTUBE' : 'WATCH LIVE ON YOUTUBE';
    const badgeW = drawYouTubeBadge(ctx, W - P, barY + barH / 2 + 2 * s, watch, channel, s, square);
    const leftW = W - P * 2 - badgeW - 40 * s;
    ctx.textAlign = 'left';
    if (when) {
      ctx.fillStyle = accent;
      fitText(ctx, when, P, barY + barH * 0.5, leftW, 44 * s, 700, 1.5 * s, 22 * s);
      ctx.fillStyle = '#fff';
      fitText(ctx, gameLine, P, barY + barH * 0.83, leftW, 26 * s, 500, 2 * s, 16 * s);
    } else {
      ctx.fillStyle = '#fff';
      fitText(ctx, gameLine, P, midY, leftW, 36 * s, 600, 2 * s, 18 * s);
    }
  } else if (when) {
    ctx.textAlign = 'left';
    ctx.fillStyle = accent;
    fitText(ctx, when, P, midY + 4 * s, W * 0.55, 50 * s, 700, 1.5 * s, 26 * s);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#fff';
    fitText(ctx, gameLine, W - P, midY, W * 0.38, 36 * s, 500, 2 * s, 20 * s);
  } else {
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff';
    fitText(ctx, gameLine, W / 2, midY, W - P * 2, 42 * s, 600, 2 * s, 22 * s);
  }
  return canvas;
}

/**
 * The YouTube logo (red rounded rectangle, white play triangle) with "Watch live on YouTube"
 * over the channel, right-aligned at x and centered on y. Returns its width.
 */
function drawYouTubeBadge(ctx, right, y, watch, channel, s, square) {
  const iconH = (square ? 62 : 54) * s;
  const iconW = iconH * 1.42;
  const gap = 18 * s;
  const smallPx = (square ? 21 : 18) * s, bigPx = (square ? 44 : 38) * s;
  const maxText = 380 * s;
  ctx.font = `500 ${smallPx}px ${FONT}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${2 * s}px`;
  const w1 = ctx.measureText(watch).width;
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  ctx.font = `700 ${bigPx}px ${FONT}`;
  const w2 = ctx.measureText(channel).width;
  const textW = Math.min(maxText, Math.max(w1, w2));
  const x0 = right - textW - gap - iconW;

  // Logo
  ctx.fillStyle = '#FF0000';
  roundRect(ctx, x0, y - iconH / 2, iconW, iconH, iconH * 0.28);
  ctx.fill();
  ctx.fillStyle = '#fff';
  const tw = iconH * 0.42, th = iconH * 0.46, tx = x0 + iconW / 2 - tw * 0.38;
  ctx.beginPath();
  ctx.moveTo(tx, y - th / 2);
  ctx.lineTo(tx + tw, y);
  ctx.lineTo(tx, y + th / 2);
  ctx.closePath();
  ctx.fill();

  // Text
  const textX = x0 + iconW + gap;
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(255, 255, 255, .78)';
  fitText(ctx, watch, textX, y - bigPx * 0.42, textW, smallPx, 500, 2 * s, 12 * s);
  ctx.fillStyle = '#fff';
  fitText(ctx, channel, textX, y + bigPx * 0.66, textW, bigPx, 700, 0.5 * s, 20 * s);
  return right - x0;
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function drawPhotos(ctx, sd, x, y, r, accent, s) {
  const n = sd.names.length;
  if (n === 1) return drawAvatar(ctx, sd.imgs[0], sd.names[0], x, y, r, accent, s);
  // Doubles: two smaller circles, overlapping
  const rr = r * 0.8;
  const dx = rr * 0.72;
  drawAvatar(ctx, sd.imgs[1], sd.names[1], x + dx, y, rr, accent, s);
  drawAvatar(ctx, sd.imgs[0], sd.names[0], x - dx, y, rr, accent, s);
}

function drawAvatar(ctx, img, name, x, y, r, accent, s) {
  ctx.save();
  shadow(ctx, 30 * s, 'rgba(0,0,0,.7)');
  ctx.beginPath();
  ctx.arc(x, y, r + 6 * s, 0, Math.PI * 2);
  ctx.fillStyle = accent;
  ctx.fill();
  noShadow(ctx);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.clip();
  if (img) {
    // cover-fit, biased a little toward the top where faces usually are
    const k = Math.max((2 * r) / img.naturalWidth, (2 * r) / img.naturalHeight);
    const w = img.naturalWidth * k, h = img.naturalHeight * k;
    ctx.drawImage(img, x - w / 2, y - r - (h - 2 * r) * 0.3, w, h);
  } else {
    const g = ctx.createLinearGradient(x, y - r, x, y + r);
    g.addColorStop(0, '#2a3140');
    g.addColorStop(1, '#151a23');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.textAlign = 'center';
    ctx.font = `700 ${r * 0.8}px ${FONT}`;
    ctx.fillText(initials(name), x, y + r * 0.28);
  }
  ctx.restore();
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** The logo, in the style chosen in Settings (white silhouette, original, or on a white circle). */
function drawLogo(ctx, img, x, y, box, style) {
  const iw = img.naturalWidth || 1024, ih = img.naturalHeight || 1024;
  const k = Math.min(box / iw, box / ih);
  const w = iw * k, h = ih * k;
  if (style === 'badge') {
    ctx.save();
    shadow(ctx, 24, 'rgba(0,0,0,.6)');
    ctx.beginPath();
    ctx.arc(x + box / 2, y + box / 2, box * 0.56, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.restore();
    ctx.drawImage(img, x + (box - w * 0.82) / 2, y + (box - h * 0.82) / 2, w * 0.82, h * 0.82);
    return;
  }
  let src = img;
  if (style !== 'original') {
    // White silhouette (like the scoreboard): paint white through the logo's shape.
    const off = document.createElement('canvas');
    off.width = Math.ceil(w);
    off.height = Math.ceil(h);
    const o = off.getContext('2d');
    o.drawImage(img, 0, 0, w, h);
    o.globalCompositeOperation = 'source-in';
    o.fillStyle = '#fff';
    o.fillRect(0, 0, w, h);
    src = off;
  }
  ctx.save();
  shadow(ctx, 24, 'rgba(0,0,0,.65)');
  ctx.drawImage(src, x + (box - w) / 2, y + (box - h) / 2, w, h);
  ctx.restore();
}

/** Draw text centred/aligned at x, shrinking it until it fits maxW. */
function fitText(ctx, text, x, y, maxW, size, weight, spacing = 0, min = size * 0.5) {
  let px = size;
  const set = () => {
    ctx.font = `${weight} ${px}px ${FONT}`;
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${spacing * (px / size)}px`;
  };
  set();
  while (ctx.measureText(text).width > maxW && px > min) { px -= 1; set(); }
  let t = text;
  if (ctx.measureText(t).width > maxW) {
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    t += '…';
  }
  ctx.fillText(t, x, y);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function shadow(ctx, blur, color = 'rgba(0,0,0,.75)') {
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
  ctx.shadowOffsetY = blur / 4;
}
function noShadow(ctx) {
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
}

// ---------------------------------------------------------------------------
// Pool hall background: dark panelled wall, a billiard lamp, and a table in
// perspective with a few balls; then muted (darkened, desaturated, vignette).
// ---------------------------------------------------------------------------

/** A photo filling the image (cropped to fit), softened a touch, then muted and darkened. */
function drawPhotoBackground(ctx, img, W, H) {
  const k = Math.max(W / img.naturalWidth, H / img.naturalHeight) * 1.02; // a little over, so the blur has no edge
  const w = img.naturalWidth * k, h = img.naturalHeight * k;
  if ('filter' in ctx) ctx.filter = `blur(${Math.max(1, Math.round(H / 500))}px)`;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  if ('filter' in ctx) ctx.filter = 'none';
  mute(ctx, W, H, 0.5, 0.48);
}

// Takes the color down (saturation), darkens, and adds a vignette so the text stands out.
function mute(ctx, W, H, gray, dark) {
  ctx.save();
  ctx.globalCompositeOperation = 'saturation';
  ctx.fillStyle = `rgba(128,128,128,${gray})`;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  ctx.fillStyle = `rgba(8, 10, 14, ${dark})`;
  ctx.fillRect(0, 0, W, H);
  const vig = ctx.createRadialGradient(W / 2, H * 0.45, Math.min(W, H) * 0.25, W / 2, H * 0.5, Math.max(W, H) * 0.75);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,.7)');
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, W, H);
}

function drawPoolHall(ctx, W, H) {
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const c = off.getContext('2d');

  // Back wall: warm dark wood panels
  const wall = c.createLinearGradient(0, 0, 0, H * 0.7);
  wall.addColorStop(0, '#1b1512');
  wall.addColorStop(1, '#2a1f19');
  c.fillStyle = wall;
  c.fillRect(0, 0, W, H);
  const panel = W / 9;
  for (let i = 0; i <= 9; i++) {
    c.fillStyle = 'rgba(0,0,0,.35)';
    c.fillRect(i * panel - 2, 0, 4, H * 0.66);
    c.fillStyle = 'rgba(255,220,180,.04)';
    c.fillRect(i * panel + 6, H * 0.06, panel - 12, H * 0.5);
  }
  // Wainscot rail
  c.fillStyle = '#120d0b';
  c.fillRect(0, H * 0.6, W, H * 0.06);

  // Floor
  const floor = c.createLinearGradient(0, H * 0.66, 0, H);
  floor.addColorStop(0, '#15110f');
  floor.addColorStop(1, '#0b0909');
  c.fillStyle = floor;
  c.fillRect(0, H * 0.66, W, H * 0.34);

  // Table in perspective
  const top = H * 0.56, bottom = H * 1.12;
  const tl = W * 0.2, tr = W * 0.8, bl = -W * 0.12, br = W * 1.12;
  const rail = H * 0.035;
  quad(c, tl - rail * 1.6, top - rail, tr + rail * 1.6, top - rail, br + rail * 3, bottom, bl - rail * 3, bottom);
  c.fillStyle = '#2b1a10';
  c.fill();
  quad(c, tl - rail * 0.6, top - rail * 0.35, tr + rail * 0.6, top - rail * 0.35, br + rail, bottom, bl - rail, bottom);
  c.fillStyle = '#0f3a2a';
  c.fill();
  quad(c, tl, top, tr, top, br, bottom, bl, bottom);
  const felt = c.createRadialGradient(W / 2, H * 0.78, H * 0.05, W / 2, H * 0.78, W * 0.6);
  felt.addColorStop(0, '#2f7a55');
  felt.addColorStop(0.6, '#1d5a3e');
  felt.addColorStop(1, '#0f3426');
  c.fillStyle = felt;
  c.fill();
  // Pockets
  c.fillStyle = '#050505';
  for (const [px, py, pr] of [[tl - rail * 0.2, top, rail * 0.75], [tr + rail * 0.2, top, rail * 0.75], [bl + W * 0.03, H * 0.98, rail * 1.6], [br - W * 0.03, H * 0.98, rail * 1.6]]) {
    c.beginPath(); c.ellipse(px, py, pr * 1.3, pr * 0.7, 0, 0, Math.PI * 2); c.fill();
  }
  // Balls (fixed layout)
  const balls = [
    [0.47, 0.70, '#f2c230'], [0.5, 0.68, '#d23a2a'], [0.53, 0.70, '#2a4fb0'],
    [0.485, 0.725, '#5a2a8a'], [0.515, 0.725, '#e07a22'], [0.5, 0.745, '#111'],
    [0.36, 0.86, '#f5f1e6'], [0.66, 0.8, '#1f7a3a'], [0.29, 0.74, '#8a1f2a'],
  ];
  for (const [bx, by, col] of balls) {
    const br2 = H * 0.019 * (0.7 + (by - 0.6) * 1.6);
    const x = W * bx, y = H * by;
    c.fillStyle = 'rgba(0,0,0,.35)';
    c.beginPath(); c.ellipse(x + br2 * 0.3, y + br2 * 0.8, br2 * 1.1, br2 * 0.45, 0, 0, Math.PI * 2); c.fill();
    const g = c.createRadialGradient(x - br2 * 0.35, y - br2 * 0.4, br2 * 0.1, x, y, br2);
    g.addColorStop(0, 'rgba(255,255,255,.9)');
    g.addColorStop(0.25, col);
    g.addColorStop(1, shade(col));
    c.fillStyle = g;
    c.beginPath(); c.arc(x, y, br2, 0, Math.PI * 2); c.fill();
  }
  // Cue stick
  c.save();
  c.translate(W * 0.36, H * 0.86);
  c.rotate(Math.atan2(H * 0.3, W * 0.42) + Math.PI);
  const cue = c.createLinearGradient(0, 0, W * 0.6, 0);
  cue.addColorStop(0, '#efe3c8');
  cue.addColorStop(0.55, '#c49a62');
  cue.addColorStop(1, '#3a2416');
  c.fillStyle = cue;
  c.beginPath();
  c.moveTo(H * 0.03, -H * 0.004);
  c.lineTo(W * 0.62, -H * 0.012);
  c.lineTo(W * 0.62, H * 0.012);
  c.lineTo(H * 0.03, H * 0.004);
  c.closePath();
  c.fill();
  c.restore();

  // Billiard lamp: a long bar with three shades, and their light
  const lampY = H * 0.16;
  c.fillStyle = '#0c0c0c';
  c.fillRect(W * 0.3, lampY - H * 0.012, W * 0.4, H * 0.016);
  c.fillRect(W * 0.38, 0, 3, lampY);
  c.fillRect(W * 0.62, 0, 3, lampY);
  for (const lx of [0.36, 0.5, 0.64]) {
    const x = W * lx;
    const cone = c.createRadialGradient(x, lampY + H * 0.05, 0, x, lampY + H * 0.45, H * 0.55);
    cone.addColorStop(0, 'rgba(255,214,150,.35)');
    cone.addColorStop(1, 'rgba(255,214,150,0)');
    c.fillStyle = cone;
    c.beginPath();
    c.moveTo(x - W * 0.04, lampY + H * 0.04);
    c.lineTo(x + W * 0.04, lampY + H * 0.04);
    c.lineTo(x + W * 0.2, H);
    c.lineTo(x - W * 0.2, H);
    c.closePath();
    c.fill();
    quad(c, x - W * 0.035, lampY, x + W * 0.035, lampY, x + W * 0.05, lampY + H * 0.05, x - W * 0.05, lampY + H * 0.05);
    c.fillStyle = '#1f3d2c';
    c.fill();
    c.fillStyle = 'rgba(255,230,180,.9)';
    c.beginPath(); c.ellipse(x, lampY + H * 0.05, W * 0.046, H * 0.007, 0, 0, Math.PI * 2); c.fill();
  }

  // Onto the real canvas, softened, then muted
  if ('filter' in ctx) ctx.filter = `blur(${Math.round(H / 260)}px)`;
  ctx.drawImage(off, 0, 0);
  if ('filter' in ctx) ctx.filter = 'none';

  mute(ctx, W, H, 0.55, 0.5);
}

function quad(c, x1, y1, x2, y2, x3, y3, x4, y4) {
  c.beginPath();
  c.moveTo(x1, y1); c.lineTo(x2, y2); c.lineTo(x3, y3); c.lineTo(x4, y4);
  c.closePath();
}

function shade(hex) {
  const n = parseInt(hex.slice(1), 16);
  const f = v => Math.round(v * 0.35);
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}
