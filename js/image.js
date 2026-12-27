// Image helpers: read uploads, crop/resize them, and return a data URL so
// images can live in IndexedDB and be sent to the overlay.

export function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('That file could not be read as an image.'));
    img.src = src;
  });
}

/**
 * @param {File} file
 * @param {{square?: boolean, max: number}} opts
 *   square: center-crop to 1:1 (player photos)
 *   max: longest side in pixels after resizing
 */
export async function processImage(file, { square = false, max }) {
  if (!file.type.startsWith('image/')) throw new Error(`${file.name} is not an image.`);
  const url = await readFile(file);

  // Keep animated GIFs and SVGs as they are (resizing would flatten them).
  if (file.type === 'image/gif' || file.type === 'image/svg+xml') {
    if (file.size > 4 * 1024 * 1024) throw new Error(`${file.name} is over 4 MB. Please use a smaller file.`);
    return url;
  }

  const img = await loadImage(url);
  let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight, dw, dh;
  if (square) {
    const s = Math.min(sw, sh);
    sx = (sw - s) / 2;
    sy = (sh - s) / 2;
    sw = sh = s;
    dw = dh = Math.min(max, s);
  } else {
    const k = Math.min(1, max / Math.max(sw, sh));
    dw = Math.round(sw * k);
    dh = Math.round(sh * k);
  }
  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

  // WebP keeps transparency and is much smaller than PNG.
  const hasAlpha = file.type === 'image/png' || file.type === 'image/webp';
  return hasAlpha ? canvas.toDataURL('image/webp', 0.92) : canvas.toDataURL('image/jpeg', 0.88);
}

/**
 * True for a light logo on a transparent background (like a white logo saved as PNG):
 * enough see-through pixels, and the visible ones mostly light. Ads like that get a
 * dark glow on the overlay so they stand out on bright video.
 */
export async function looksLightOnTransparent(src) {
  try {
    const img = await loadImage(src);
    const n = 64;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = n;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, n, n);
    const px = ctx.getImageData(0, 0, n, n).data;
    let clear = 0, seen = 0, light = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 128) { clear++; continue; }
      seen++;
      if (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2] > 190) light++;
    }
    return clear > n * n * 0.1 && seen > 0 && light / seen > 0.6;
  } catch {
    return false;
  }
}
