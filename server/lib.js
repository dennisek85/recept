/* Receptbibeln – gemensam kod för serverfunktionerna i api/.
   All familjedata ligger i ett JSON-dokument (data/family.json) och foton som egna filer,
   i Vercel Blob. Lokalt (tester) används en mapp på disken i stället, se LOCAL_STORE_DIR. */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/* ================= Svar och anrop ================= */
export function send(res, status, data, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(data));
}

export class HttpError extends Error {
  constructor(status, code, message) { super(message || code); this.status = status; this.code = code; }
}

/* Appen kan också köras från GitHub Pages och anropar då servern från en annan adress. */
export function cors(req, res) {
  const origin = req.headers.origin || '';
  const allowed = (process.env.ALLOWED_ORIGINS || 'https://dennisek85.github.io')
    .split(',').map((s) => s.trim()).filter(Boolean);
  if (allowed.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return true; }
  return false;
}

/* Vercel tolkar ibland kroppen själv (req.body), ibland inte. Hantera båda. */
export async function rawBody(req, limit = 4 * 1024 * 1024) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === 'string') return Buffer.from(req.body);
    return Buffer.from(JSON.stringify(req.body));
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'too-large', 'För stor fil');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
export async function jsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const buf = await rawBody(req);
  try { return JSON.parse(buf.toString('utf8') || '{}'); } catch (e) { throw new HttpError(400, 'bad-json'); }
}

/* Gemensam inramning: CORS, fel → JSON. */
export function handler(methods, fn) {
  return async (req, res) => {
    if (cors(req, res)) return;
    try {
      if (!methods.includes(req.method)) throw new HttpError(405, 'method');
      await fn(req, res);
    } catch (e) {
      if (e instanceof HttpError) return send(res, e.status, { error: { code: e.code, message: e.message } });
      console.error(e);
      send(res, 500, { error: { code: 'server', message: 'Något gick fel på servern' } });
    }
  };
}

/* ================= Medlemmar: signerade nycklar ================= */
/* En medlemsnyckel är "v1.<data>.<signatur>". Servern behöver inte slå upp något för att kontrollera den.
   Hemligheten är APP_SECRET (eller Blob-nyckeln om APP_SECRET saknas). Byts hemligheten loggas alla ut. */
function secret() {
  const s = process.env.APP_SECRET || process.env.BLOB_READ_WRITE_TOKEN;
  if (!s) throw new HttpError(503, 'not-configured', 'Servern saknar APP_SECRET');
  return s;
}
const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sign = (data) => b64u(crypto.createHmac('sha256', secret()).update(data).digest());

/* Koden räcker för att gå med: alla som har den delar på samma medlem. */
export const FAMILY = { id: 'familjen', name: 'Familjen' };

export function makeToken(member) {
  const data = b64u(JSON.stringify({ i: member.id, n: member.name }));
  return `v1.${data}.${sign(data)}`;
}

export function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function requireMember(req) {
  const m = /^Bearer\s+(v1\.[\w-]+\.[\w-]+)$/.exec(req.headers.authorization || '');
  if (!m) throw new HttpError(401, 'not-member', 'Du är inte med i familjen än');
  const [, data, sig] = m[1].split('.');
  if (!safeEqual(sig, sign(data))) throw new HttpError(401, 'not-member', 'Inbjudan gäller inte längre');
  const p = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  // Alla delar på samma medlem. Nycklar från äldre versioner (egna medlemmar med namn) gäller inte längre.
  if (p.i !== FAMILY.id) throw new HttpError(401, 'not-member', 'Inbjudan gäller inte längre');
  return { id: p.i, name: p.n };
}

export const newId = (bytes = 9) => crypto.randomBytes(bytes).toString('base64url').replace(/[-_]/g, 'x').toLowerCase();

/* ================= Lagring ================= */
const DOC = 'data/family.json';
const localDir = () => process.env.LOCAL_STORE_DIR;
let blobAccess = process.env.BLOB_ACCESS || 'private';

async function blobApi() { return import('@vercel/blob'); }

/* Försök med privata filer. Har Blob-lagringen skapats som publik, använd det i stället. */
async function withAccess(fn) {
  try { return await fn(blobAccess); } catch (e) {
    const msg = String(e && e.message);
    if (blobAccess === 'private' && /access|private|public/i.test(msg) && !/precondition|not found/i.test(msg)) {
      blobAccess = 'public';
      return fn(blobAccess);
    }
    throw e;
  }
}

const emptyDoc = () => ({ version: 1, recipes: {}, catIcons: {}, members: {} });

/* När dokumentet skickas komprimerat svarar Blob med en "svag" ETag (W/"…"). Den godtas inte av ifMatch,
   och då misslyckas varje sparning. Ta bort W/ så att samma värde fungerar för både läsning och skrivning. */
const strongEtag = (e) => String(e || '').replace(/^W\//, '');

/* Läser familjedokumentet. Med knownEtag: { unchanged: true } om inget har ändrats. */
export async function readDoc(knownEtag) {
  if (localDir()) {
    const file = path.join(localDir(), DOC);
    let text;
    try { text = await fs.readFile(file, 'utf8'); } catch (e) { return { doc: emptyDoc(), etag: '' }; }
    const etag = crypto.createHash('sha1').update(text).digest('hex');
    if (knownEtag && knownEtag === etag) return { unchanged: true, etag };
    return { doc: JSON.parse(text), etag };
  }
  const { get } = await blobApi();
  const r = await withAccess((access) => get(DOC, { access, useCache: false, ...(knownEtag ? { ifNoneMatch: knownEtag } : {}) }));
  if (!r) return { doc: emptyDoc(), etag: '' };
  if (r.statusCode === 304) return { unchanged: true, etag: knownEtag };
  return { doc: await new Response(r.stream).json(), etag: strongEtag(r.blob.etag) };
}

/* Ändrar dokumentet säkert även om två personer sparar samtidigt (försöker igen vid krock). */
export async function updateDoc(change) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const { doc, etag } = await readDoc();
    const result = await change(doc);
    const text = JSON.stringify(doc);
    try {
      if (localDir()) {
        const file = path.join(localDir(), DOC);
        await fs.mkdir(path.dirname(file), { recursive: true });
        let now = '';
        try { now = crypto.createHash('sha1').update(await fs.readFile(file, 'utf8')).digest('hex'); } catch (e) { /* ny */ }
        if (now !== etag) throw Object.assign(new Error('precondition'), { conflict: true });
        await fs.writeFile(file, text);
        return { result, doc, etag: crypto.createHash('sha1').update(text).digest('hex') };
      }
      const { put } = await blobApi();
      const out = await withAccess((access) => put(DOC, text, {
        access, contentType: 'application/json', addRandomSuffix: false, cacheControlMaxAge: 60,
        allowOverwrite: !!etag, ...(etag ? { ifMatch: etag } : {}),
      }));
      return { result, doc, etag: strongEtag(out.etag) };
    } catch (e) {
      const conflict = e.conflict || /precondition|already exists/i.test(String(e && e.message)) || (e && e.name === 'BlobPreconditionFailedError');
      if (!conflict) throw e;
      await new Promise((r) => setTimeout(r, 100 + Math.random() * 300));
    }
  }
  throw new HttpError(409, 'busy', 'Många sparar samtidigt. Försök igen.');
}

export const PHOTO_RE = /^photos\/[a-z0-9]{4,40}\/[a-z0-9]{6,40}\.jpg$/;

export async function putPhoto(pathname, buf) {
  if (localDir()) {
    const file = path.join(localDir(), pathname);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, buf);
    return;
  }
  const { put } = await blobApi();
  await withAccess((access) => put(pathname, buf, { access, contentType: 'image/jpeg', addRandomSuffix: false }));
}

/* Returnerar { stream | buffer } eller null. */
export async function getPhoto(pathname) {
  if (localDir()) {
    try { return { buffer: await fs.readFile(path.join(localDir(), pathname)) }; } catch (e) { return null; }
  }
  const { get } = await blobApi();
  const r = await withAccess((access) => get(pathname, { access }));
  return r && r.statusCode === 200 ? { stream: r.stream } : null;
}

export async function deletePhotos(paths) {
  const list = paths.filter((p) => PHOTO_RE.test(p));
  if (!list.length) return;
  try {
    if (localDir()) { for (const p of list) await fs.rm(path.join(localDir(), p), { force: true }); return; }
    const { del } = await blobApi();
    await del(list);
  } catch (e) { console.error('Kunde inte ta bort foton', e); }
}

/* ================= Kontroll av recept ================= */
const str = (v, max) => String(v ?? '').slice(0, max).trim();
const list = (v, maxItems, maxLen) => (Array.isArray(v) ? v : []).slice(0, maxItems).map((s) => str(s, maxLen)).filter(Boolean);
export const ID_RE = /^[a-z0-9]{6,40}$/;

export function cleanRecipe(r) {
  if (!r || !ID_RE.test(String(r.id))) throw new HttpError(400, 'bad-recipe', 'Receptet saknar id');
  const title = str(r.title, 200);
  if (!title) throw new HttpError(400, 'bad-recipe', 'Receptet saknar namn');
  return {
    id: r.id,
    title,
    category: str(r.category, 60) || 'Övrigt',
    servings: str(r.servings, 80),
    ingredients: list(r.ingredients, 200, 300),
    steps: list(r.steps, 100, 3000),
    notes: str(r.notes, 5000),
    photoPaths: (Array.isArray(r.photoPaths) ? r.photoPaths : []).filter((p) => PHOTO_RE.test(p)).slice(0, 10),
    source: /^https?:\/\/\S+$/i.test(String(r.source || '')) ? String(r.source).slice(0, 1000) : '',
    createdAt: Number(r.createdAt) || Date.now(),
  };
}

/* Det som skickas till telefonerna. */
export function publicDoc(doc, etag) {
  return {
    etag,
    recipes: Object.values(doc.recipes || {}),
    catIcons: doc.catIcons || {},
    members: Object.entries(doc.members || {}).map(([id, m]) => ({ id, name: m.name, joinedAt: m.joinedAt })),
  };
}
