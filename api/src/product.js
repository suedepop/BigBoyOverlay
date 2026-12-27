// Reads a product's name, price and photo from a Big Boy Tournaments store page, for the
// full-screen ad pages. Only store pages on bigboytourneys.com are read, so this can't be
// used to fetch anything else.

const STORE_HOSTS = new Set(['bigboytourneys.com', 'www.bigboytourneys.com']);
const MAX_PAGE_CHARS = 2_000_000;

/** The link as a URL if it's a store page on bigboytourneys.com, else null. */
function storeUrl(link) {
  let url;
  try { url = new URL(String(link || '').trim()); } catch { return null; }
  if (url.protocol !== 'https:' || !STORE_HOSTS.has(url.hostname.toLowerCase()) || !url.pathname.startsWith('/store/')) return null;
  url.hash = '';
  return url;
}

const decode = s => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');

/** The content of a <meta property="og:..."> tag (either attribute order). */
function meta(html, property) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const attr = name => (new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag) || [])
      .slice(2).find(v => v !== undefined);
    if ((attr('property') || attr('name') || '').toLowerCase() === property) return decode(attr('content') || '').trim();
  }
  return '';
}

/**
 * { name, price, image } from a store page. The page's share tags look like:
 *   og:title        "Meucci ME2020BL Pool Cue | Big Boy Tournaments Store"
 *   og:description  "Meucci Cue Case. Price: $1225.00. Shop quality billiard equipment..."
 *   og:image        "https://bigboytournaments.blob.core.windows.net/store-image/ME2020BL.jpg"
 * price is a number (1225), or null if the page doesn't give one. A page that isn't a
 * product (og:type "product"), such as the site's page for an unknown product code, gives
 * an empty name.
 */
function parseProduct(html) {
  if (meta(html, 'og:type').toLowerCase() !== 'product') return { name: '', price: null, image: '' };
  const title = meta(html, 'og:title') || decode((/<title>([^<]*)/i.exec(html) || [])[1] || '').trim();
  const name = title.split(' | ')[0].trim();
  const priceMatch = /Price:\s*\$\s*([\d,]+(?:\.\d{1,2})?)/i.exec(meta(html, 'og:description') || html);
  const price = priceMatch ? Number(priceMatch[1].replace(/,/g, '')) : null;
  const image = meta(html, 'og:image');
  return { name, price: Number.isFinite(price) ? price : null, image: /^https:\/\//i.test(image) ? image : '' };
}

/** Fetch and read a store page. Throws an Error with `status` set for the API's answer. */
async function readProduct(link) {
  const url = storeUrl(link);
  if (!url) throw Object.assign(new Error('Only product links from the bigboytourneys.com store can be read.'), { status: 400 });
  let res;
  try {
    res = await fetch(url, {
      redirect: 'manual', // a redirect could lead off the store: don't follow it
      signal: AbortSignal.timeout(10000),
      headers: { Accept: 'text/html', 'User-Agent': 'BigBoyOverlay/1.0 (+ad pages)' },
    });
  } catch (err) {
    throw Object.assign(new Error(err.name === 'TimeoutError' ? 'The store page took too long to answer.' : 'Could not reach the store page.'), { status: 504 });
  }
  if (res.status !== 200) throw Object.assign(new Error(`The store page answered ${res.status}.`), { status: 502 });
  const product = parseProduct((await res.text()).slice(0, MAX_PAGE_CHARS));
  if (!product.name) throw Object.assign(new Error('No product found on that page.'), { status: 404 });
  return { url: url.href, ...product };
}

module.exports = { storeUrl, parseProduct, readProduct };
