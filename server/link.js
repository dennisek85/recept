/* Hämtar en receptsida åt appen och plockar ut texten. Används av api/link.js.
   Säkerhet: bara http/https, aldrig adresser inne i ett privat nät (servern ska inte kunna luras att
   läsa sådant som bara den själv når), högst 5 omdirigeringar, storleks- och tidsgräns. */
import dns from 'node:dns/promises';
import net from 'node:net';
import { HttpError } from './lib.js';

const MAX_PAGE = 3 * 1024 * 1024;
const MAX_IMAGE = 4 * 1024 * 1024;
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith('::ffff:')) return privateIp(v.slice(7));
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80');
}

async function checkHost(url) {
  if (!/^https?:$/.test(url.protocol)) throw new HttpError(400, 'bad-link', 'Länken måste börja med https://');
  if (url.username || url.password) throw new HttpError(400, 'bad-link', 'Länken fungerar inte');
  if (process.env.LINK_ALLOW_PRIVATE === '1') return; // bara för lokala tester
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!ips.length) throw new HttpError(400, 'bad-link', 'Sidan finns inte. Kontrollera länken.');
  if (ips.some(privateIp)) throw new HttpError(400, 'bad-link', 'Länken fungerar inte');
}

/* Hämtar en adress med egna kontroller vid varje omdirigering. Returnerar { res, url, buf }. */
export async function safeFetch(rawUrl, { accept = 'text/html,application/xhtml+xml', max = MAX_PAGE, timeout = 15000 } = {}) {
  let url;
  try { url = new URL(String(rawUrl).trim()); } catch (e) { throw new HttpError(400, 'bad-link', 'Det där ser inte ut som en länk'); }
  const deadline = AbortSignal.timeout(timeout);
  for (let hop = 0; hop < 6; hop++) {
    await checkHost(url);
    let res;
    try {
      res = await fetch(url, {
        redirect: 'manual',
        signal: deadline,
        headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'sv-SE,sv;q=0.9,en;q=0.8' },
      });
    } catch (e) {
      throw new HttpError(502, 'link-fetch', 'Sidan svarade inte. Försök igen senare.');
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location'), url);
      continue;
    }
    if (!res.ok) {
      throw new HttpError(502, 'link-fetch', res.status === 403 || res.status === 401
        ? 'Sidan släpper inte in appen. Fota receptet på skärmen i stället.'
        : 'Sidan gick inte att öppna. Kontrollera länken.');
    }
    const chunks = [];
    let size = 0;
    for await (const c of res.body) {
      size += c.length;
      if (size > max) throw new HttpError(413, 'link-too-big', 'Sidan är för stor');
      chunks.push(c);
    }
    return { res, url, buf: Buffer.concat(chunks) };
  }
  throw new HttpError(502, 'link-fetch', 'Sidan skickar vidare för många gånger');
}

/* ================= Plocka ut receptet ================= */
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', aring: 'å', auml: 'ä', ouml: 'ö', Aring: 'Å', Auml: 'Ä', Ouml: 'Ö', eacute: 'é', frac12: '½', frac14: '¼', frac34: '¾', deg: '°', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENT[e] ?? m;
  });
}
const stripTags = (s) => decodeEntities(String(s ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function decode(buf, contentType) {
  let cs = (/charset=([\w-]+)/i.exec(contentType || '') || [])[1];
  if (!cs) cs = (/<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 4096).toString('latin1')) || [])[1];
  try { return new TextDecoder(cs || 'utf-8').decode(buf); } catch (e) { return buf.toString('utf8'); }
}

const isRecipeType = (t) => (Array.isArray(t) ? t : [t]).some((x) => String(x).toLowerCase() === 'recipe');
function findRecipe(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  if (Array.isArray(node)) { for (const n of node) { const r = findRecipe(n, depth + 1); if (r) return r; } return null; }
  if (isRecipeType(node['@type'])) return node;
  for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    const r = findRecipe(node[k], depth + 1);
    if (r) return r;
  }
  return null;
}
function instructions(x, out = []) {
  if (!x) return out;
  if (typeof x === 'string') { out.push(stripTags(x)); return out; }
  if (Array.isArray(x)) { x.forEach((i) => instructions(i, out)); return out; }
  if (x.itemListElement) {
    if (x.name) out.push(`${stripTags(x.name)}:`);
    return instructions(x.itemListElement, out);
  }
  if (x.text || x.name) out.push(stripTags(x.text || x.name));
  return out;
}
const firstImage = (img) => {
  if (!img) return '';
  if (typeof img === 'string') return img;
  if (Array.isArray(img)) return firstImage(img[0]);
  return img.url || img.contentUrl || '';
};
const meta = (html, prop) => {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`, 'i');
  const tag = re.exec(html);
  return tag ? decodeEntities((/content=["']([^"']*)["']/i.exec(tag[0]) || [])[1] || '') : '';
};

/* Returnerar { title, text, image, structured }. text är det som skickas till Gemini. */
export function extractRecipe(html) {
  const title = meta(html, 'og:title') || stripTags((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  let image = meta(html, 'og:image');

  // 1. Strukturerad data (schema.org/Recipe) – de flesta receptsajter har det.
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try { data = JSON.parse(m[1].trim()); } catch (e) { continue; }
    const r = findRecipe(data);
    if (!r) continue;
    const lines = [
      `Namn: ${stripTags(r.name)}`,
      r.description && `Beskrivning: ${stripTags(r.description)}`,
      r.recipeYield && `Portioner: ${stripTags([].concat(r.recipeYield).join(', '))}`,
      r.totalTime && `Total tid: ${r.totalTime}`,
      r.recipeCategory && `Kategori på sidan: ${stripTags([].concat(r.recipeCategory).join(', '))}`,
      'Ingredienser:',
      ...[].concat(r.recipeIngredient || r.ingredients || []).map((i) => `- ${stripTags(i)}`),
      'Gör så här:',
      ...instructions(r.recipeInstructions).filter(Boolean).map((s) => `- ${s}`),
    ].filter(Boolean);
    image = firstImage(r.image) || image;
    return { title: stripTags(r.name) || title, text: lines.join('\n').slice(0, 40000), image, structured: true };
  }

  // 2. Annars sidans text utan meny, skript och annat runtomkring.
  let body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(head|script|style|noscript|svg|nav|footer|header|form|iframe|aside)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = /<(article|main)\b[\s\S]*?<\/\1>/i.exec(body);
  if (main && main[0].length > 500) body = main[0];
  const text = decodeEntities(body
    .replace(/<(br|\/p|\/li|\/h[1-6]|\/tr|\/div)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<[^>]*>/g, ' '))
    .replace(/[ \t\f\r]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return { title, text: `Sidans titel: ${title}\n\n${text}`.slice(0, 40000), image, structured: false };
}

export async function fetchRecipePage(url) {
  const { res, url: finalUrl, buf } = await safeFetch(url);
  const type = res.headers.get('content-type') || '';
  if (!/html|xml|text\/plain/i.test(type)) throw new HttpError(400, 'not-page', 'Länken går inte till en webbsida');
  const html = decode(buf, type);
  const page = extractRecipe(html);
  if (page.text.length < 80) throw new HttpError(422, 'no-text', 'Det fanns ingen text på sidan att läsa');

  // Receptets bild, om sidan har någon. Ingen bild är inget fel.
  let image = null;
  if (page.image) {
    try {
      const img = await safeFetch(new URL(page.image, finalUrl).href, { accept: 'image/*', max: MAX_IMAGE, timeout: 8000 });
      const t = img.res.headers.get('content-type') || '';
      if (/^image\/(jpeg|png|webp|gif|avif)/i.test(t)) image = { type: t.split(';')[0], data: img.buf.toString('base64') };
    } catch (e) { /* utan bild */ }
  }
  return { url: finalUrl.href, title: page.title, text: page.text, structured: page.structured, image };
}
