/* Receptbibeln – en enkel receptapp som läser handskrivna recept med Gemini.
   Recepten delas med familjen via en liten server. Man kommer igång med en inbjudningskod. */
'use strict';

const APP_VERSION = '2.5.1';
/* Familjens server på Vercel. Appen på GitHub Pages använder den här adressen,
   appen på Vercel använder sin egen. Ändra om Vercel-projektet får en annan adress. */
const HOSTED_SERVER = 'https://receptbibeln.vercel.app';
const API = /\.github\.io$/.test(location.hostname) ? HOSTED_SERVER : '';
const DEFAULT_MODEL = 'gemini-flash-latest';
const FALLBACK_MODEL = 'gemini-flash-lite-latest'; // snabbare, används om den vanliga är överbelastad
const FIRST_TRY_SECONDS = 30;
const DEFAULT_ICON = 'utensils';
const UNCLEAR = '[oläsligt?]';
const MAX_PAGES = 6; // högst så många foton i ett recept som läses på en gång
const BACKUP_REMIND_DAYS = 30;

/* ================= Hjälpfunktioner ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').toLocaleLowerCase('sv');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const hasUnclear = (s) => norm(s).includes('[oläsligt');

function svg(inner, size = 26, extra = '') {
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${inner}</svg>`;
}
const ui = (name, size) => svg(UI_ICONS[name] || '', size);
const catIcon = (name, size) => svg((CAT_ICONS[name] || CAT_ICONS[DEFAULT_ICON]).svg, size);

function highlightUnclear(text) {
  return esc(text).replace(/\[oläsligt\?\]/gi, '<mark class="unclear">[oläsligt?]</mark>');
}

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/* ================= Inställningar ================= */
const SETTINGS_KEY = 'receptbibeln:settings';
const settings = Object.assign(
  { model: '', textSize: 'normal', catIcons: {}, lastBackup: 0, backupReminderSnoozed: 0,
    member: null, inviteCode: '', syncEtag: '', members: [], pendingDeletes: [], lastSync: 0 },
  JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
);
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
function applyTextSize() {
  document.documentElement.classList.toggle('text-stor', settings.textSize === 'stor');
  document.documentElement.classList.toggle('text-extra', settings.textSize === 'extra');
}

/* ================= Databas (IndexedDB) ================= */
let dbPromise;
function db() {
  return (dbPromise ||= new Promise((resolve, reject) => {
    const req = indexedDB.open('receptbibeln', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('recipes', { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('recipes', mode);
    const req = fn(t.objectStore('recipes'));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const dbAll = () => tx('readonly', (s) => s.getAll());
const dbPut = (r) => tx('readwrite', (s) => s.put(r));
const dbDelete = (id) => tx('readwrite', (s) => s.delete(id));

let recipes = [];
const pathOf = new WeakMap(); // foto (Blob) → var det ligger på servern
async function loadRecipes() {
  recipes = (await dbAll()) || [];
  for (const r of recipes) (r.photos || []).forEach((b, i) => { if (r.photoPaths && r.photoPaths[i]) pathOf.set(b, r.photoPaths[i]); });
}
const recipeById = (id) => recipes.find((r) => r.id === id);
const byTitle = (a, b) => (a.title || '').localeCompare(b.title || '', 'sv');

function categories() {
  const m = new Map();
  for (const r of recipes) {
    const c = (r.category || '').trim() || 'Övrigt';
    m.set(c, (m.get(c) || 0) + 1);
  }
  return [...m]
    .map(([name, count]) => ({ name, count, icon: settings.catIcons[name] || DEFAULT_ICON }))
    .sort((a, b) => a.name.localeCompare(b.name, 'sv'));
}

/* ================= Bilder ================= */
async function loadImage(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* prova nästa sätt */ }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Bilden gick inte att öppna.')); };
    img.src = url;
  });
}
async function shrinkImage(file, max = 1600, quality = 0.85) {
  const img = await loadImage(file);
  const w = img.width, h = img.height;
  const scale = Math.min(1, max / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  if (img.close) img.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Bilden gick inte att spara.'))), 'image/jpeg', quality));
}
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}
async function base64ToBlob(b64, type = 'image/jpeg') {
  const res = await fetch(`data:${type};base64,${b64}`);
  return res.blob();
}
const urlCache = new WeakMap();
function blobUrl(blob) {
  if (!urlCache.has(blob)) urlCache.set(blob, URL.createObjectURL(blob));
  return urlCache.get(blob);
}

/* ================= Gemini ================= */
class AppError extends Error {
  constructor(title, text, kind) { super(title); this.title = title; this.text = text; this.kind = kind; }
}

/* Fotot läses via familjens server, som har nyckeln till Gemini. Telefonen behöver bara inbjudningskoden. */
async function geminiFetch(path, body, signal) {
  if (!joined()) {
    throw new AppError('Skriv din inbjudningskod först', 'För att appen ska kunna läsa recept från foton behöver du skriva in din inbjudningskod. Det gör du bara en gång.', 'notjoined');
  }
  return geminiViaServer(path, body, signal);
}

async function findWorkingModel(signal) {
  const data = await geminiFetch('/models?pageSize=200', null, signal);
  const names = (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => m.name.replace(/^models\//, ''));
  const version = (n) => parseFloat((n.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  const bad = /(tts|image|live|audio|embedding|omni|robotics|computer|learnlm|exp)/;
  const pick = (list) => list.sort((a, b) => version(b) - version(a))[0];
  return (
    (names.includes(DEFAULT_MODEL) && DEFAULT_MODEL) ||
    pick(names.filter((n) => n.includes('flash') && !n.includes('lite') && !n.includes('preview') && !bad.test(n))) ||
    pick(names.filter((n) => n.includes('flash') && !bad.test(n))) ||
    pick(names.filter((n) => n.includes('gemini') && !bad.test(n)))
  );
}

/* Försök först med den vanliga modellen. Svarar den inte inom FIRST_TRY_SECONDS, är överbelastad
   eller har slut på dagens kvot, prova den snabbare reservmodellen. */
/* Är båda modellerna överbelastade (503 från Google) väntar appen en stund och försöker igen. */
const BUSY_WAITS = [3, 8, 15]; // sekunder mellan omgångarna

function waitFor(seconds, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, seconds * 1000);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Avbrutet', 'AbortError')); }, { once: true });
  });
}

async function callWithFallback(body, userSignal, firstSeconds = FIRST_TRY_SECONDS) {
  const started = Date.now();
  for (let round = 0; ; round++) {
    try {
      return await callOnce(body, userSignal, firstSeconds);
    } catch (e) {
      // Bara snabba "upptaget"-svar försöks igen, inte när det redan har tagit lång tid.
      const busy = e.kind === 'server' && e.busy;
      if (!busy || round >= BUSY_WAITS.length || Date.now() - started > 90000) throw e;
      const p = $('#busy-text');
      if (p) p.innerHTML = 'Gemini har mycket att göra just nu.<br>Appen försöker igen strax …';
      await waitFor(BUSY_WAITS[round], userSignal);
    }
  }
}

async function callOnce(body, userSignal, firstSeconds) {
  const first = settings.model || DEFAULT_MODEL;
  const attempts = [[first, firstSeconds], [FALLBACK_MODEL, 115]];
  let lastErr;
  for (let i = 0; i < attempts.length; i++) {
    let [model, seconds] = attempts[i];
    if (i > 0 && model === attempts[0][0]) continue;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, seconds * 1000);
    const onUserAbort = () => ctrl.abort();
    if (userSignal) userSignal.addEventListener('abort', onUserAbort);
    try {
      try {
        const data = await geminiFetch(`/models/${model}:generateContent`, body, ctrl.signal);
        return { data, model };
      } catch (e) {
        if (e.kind !== 'nomodel') throw e;
        model = await findWorkingModel(ctrl.signal);
        if (!model) throw new AppError('Hittade ingen Gemini-modell', 'Försök igen senare.', 'nomodel');
        const data = await geminiFetch(`/models/${model}:generateContent`, body, ctrl.signal);
        return { data, model };
      }
    } catch (e) {
      if (userSignal && userSignal.aborted) throw e;
      lastErr = timedOut ? new AppError('Gemini svarar inte just nu', `Det tog för lång tid. Försök igen om en stund. (Väntade ${seconds} s på ${model})`, 'server') : e;
      const retryable = timedOut || ['server', 'quota', 'nomodel'].includes(e.kind);
      if (!retryable) throw lastErr;
    } finally {
      clearTimeout(timer);
      if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
    }
  }
  throw lastErr;
}

function recipePrompt() {
  const cats = categories().map((c) => c.name);
  const iconList = Object.entries(CAT_ICONS).map(([k, v]) => `${k} (${v.label})`).join(', ');
  return `Du skriver av recept från foton. Bilden eller bilderna visar ett recept, oftast handskrivet på svenska, ibland med gammal eller svårläst handstil. Flera bilder är olika sidor av samma recept.

Regler:
- Skriv av texten troget. Hitta aldrig på ingredienser, mängder eller steg som inte står där.
- Om ett ord eller en siffra inte går att läsa säkert: skriv ${UNCLEAR} just där. Gissa aldrig på mängder.
- Behåll mått och förkortningar som de står (dl, msk, tsk, krm, g, st, l). Skriv bråk som ½ och ¼.
- Rätta uppenbara stavfel men ändra inte innehållet.
- ingredients: en ingrediens per rad, t.ex. "2 ½ dl socker". Om receptet har delar (t.ex. "Fyllning:") blir rubriken en egen rad som slutar med kolon.
- steps: tillagningen uppdelad i tydliga steg i rätt ordning, utan numrering i texten. Är texten löpande, dela upp den i naturliga steg utan att lägga till något.
- notes: tips, anteckningar i marginalen eller vem receptet kommer från. Annars tom sträng.
- servings: antal portioner eller bitar om det står, t.ex. "4 portioner". Annars tom sträng.
- category: ${cats.length ? `välj helst en av de befintliga kategorierna: ${cats.join(', ')}.` : 'det finns inga kategorier än.'} Om ingen passar, skapa en ny kort och bred kategori på svenska med stor begynnelsebokstav, t.ex. "Bakning", "Middag", "Efterrätt", "Soppa", "Fisk", "Bröd". Välj hellre en bredare befintlig kategori än att skapa en smal ny.
- categoryIcon: den ikon som passar kategorin bäst. Tillgängliga ikoner: ${iconList}.
- isRecipe: false om bilden inte visar något recept.`;
}

const RECIPE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    isRecipe: { type: 'BOOLEAN' },
    title: { type: 'STRING' },
    category: { type: 'STRING' },
    categoryIcon: { type: 'STRING', enum: Object.keys(CAT_ICONS) },
    servings: { type: 'STRING' },
    ingredients: { type: 'ARRAY', items: { type: 'STRING' } },
    steps: { type: 'ARRAY', items: { type: 'STRING' } },
    notes: { type: 'STRING' },
  },
  required: ['isRecipe', 'title', 'category', 'categoryIcon', 'ingredients', 'steps'],
};

/* Servern tar emot högst 4,5 MB. Är fotona tillsammans för stora skickas mindre kopior (de sparade fotona ändras inte). */
const SEND_BUDGET = 2.4 * 1024 * 1024; // blir ca 3,2 MB som text, med god marginal till serverns 4,5 MB
async function fitForSending(photos) {
  const size = (list) => list.reduce((n, p) => n + p.size, 0);
  let out = photos;
  for (const [max, q] of [[1400, 0.8], [1150, 0.72], [900, 0.65]]) {
    if (size(out) <= SEND_BUDGET) break;
    const per = SEND_BUDGET / out.length;
    const next = [];
    for (const p of out) next.push(p.size > per ? await shrinkImage(p, max, q) : p);
    out = next;
  }
  return out;
}

async function readRecipeFromPhotos(photos, signal) {
  const parts = [{ text: recipePrompt() }];
  for (const p of await fitForSending(photos)) parts.push({ inlineData: { mimeType: 'image/jpeg', data: await blobToBase64(p) } });
  return askGemini(parts, signal, {
    empty: 'Försök igen, gärna med mer ljus och hela lappen i bild.',
    norecipe: ['Hittade inget recept på bilden', 'Försök igen med mer ljus och hela lappen i bild.'],
  });
}

function linkPrompt(page) {
  return `${recipePrompt().replace(/^Du skriver av recept från foton\.[^\n]*/, `Du får innehållet från en webbsida (${page.url}) som ska ha ett recept. Plocka ut receptet och skriv det på svenska.`)}
- Är sidan på ett annat språk: översätt till svenska. Räkna om amerikanska mått till svenska och skriv originalet inom parentes, t.ex. "2 ½ dl mjölk (1 cup)", "175 °C (350 °F)".
- Ta inte med reklam, kommentarer, andra recept eller text om sajten.
- notes: kort om varifrån receptet kommer (sajtens namn) och viktiga tips från sidan. Inga länkar.
- isRecipe: false om sidan inte har något recept.

Sidans innehåll:
${page.text}`;
}

function textPrompt(text) {
  return `${recipePrompt().replace(/^Du skriver av recept från foton\.[^\n]*/, 'Du får text som någon har skrivit eller klistrat in, till exempel från en webbsida, ett mejl eller med egna ord. Gör ett ordnat recept av den, på svenska.')}
- Texten kan vara rörig eller sakna rubriker. Sortera ut ingredienser och steg. Står bara ingredienser och en kort beskrivning: dela upp beskrivningen i steg utan att lägga till något.
- Är texten på ett annat språk: översätt till svenska. Räkna om amerikanska mått till svenska och skriv originalet inom parentes, t.ex. "2 ½ dl mjölk (1 cup)", "175 °C (350 °F)".
- Ta inte med reklam, kommentarer, andra recept eller text om webbsidor.
- isRecipe: false om texten inte innehåller något recept.

Texten:
${text}`;
}

async function readRecipeFromText(text, signal) {
  return askGemini([{ text: textPrompt(text) }], signal, {
    empty: 'Försök igen om en stund.',
    norecipe: ['Hittade inget recept i texten', 'Kontrollera att hela receptet kom med.'],
  });
}

async function readRecipeFromLink(page, signal) {
  return askGemini([{ text: linkPrompt(page) }], signal, {
    empty: 'Försök igen om en stund.',
    norecipe: ['Hittade inget recept på sidan', 'Kontrollera att länken går till själva receptet.'],
  });
}

async function askGemini(parts, signal, msg) {
  const body = {
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature: 0.1, responseMimeType: 'application/json', responseSchema: RECIPE_SCHEMA },
  };
  // Flera sidor tar längre tid att läsa: ge den vanliga modellen mer tid innan reservmodellen tar över.
  const pages = parts.filter((p) => p.inlineData).length;
  const firstSeconds = Math.min(FIRST_TRY_SECONDS + 12 * Math.max(0, pages - 1), 70);
  const { data, model } = await callWithFallback(body, signal, firstSeconds);
  if (settings.model !== model && model !== FALLBACK_MODEL) { settings.model = model; saveSettings(); }

  const cand = data.candidates && data.candidates[0];
  const text = cand && cand.content && (cand.content.parts || []).map((p) => p.text || '').join('');
  if (!text) throw new AppError('Receptet gick inte att läsa', msg.empty, 'empty');
  let r;
  try { r = JSON.parse(text); } catch (e) {
    throw new AppError('Receptet gick inte att läsa', 'Svaret blev konstigt. Försök igen.', 'parse');
  }
  if (r.isRecipe === false || !String(r.title || '').trim()) {
    throw new AppError(msg.norecipe[0], msg.norecipe[1], 'norecipe');
  }
  const clean = (a) => (Array.isArray(a) ? a : []).map((s) => String(s).trim()).filter(Boolean);
  return {
    title: String(r.title || '').trim(),
    category: String(r.category || '').trim() || 'Övrigt',
    categoryIcon: CAT_ICONS[r.categoryIcon] ? r.categoryIcon : DEFAULT_ICON,
    servings: String(r.servings || '').trim(),
    ingredients: clean(r.ingredients),
    steps: clean(r.steps).map((s) => s.replace(/^\d+[.)]\s*/, '')),
    notes: String(r.notes || '').trim(),
  };
}

/* ================= Familjen: gemensamma recept på servern ================= */
/* Recepten finns kvar i telefonen (för fart och utan nät) men den gemensamma kopian på servern är den som gäller.
   Ett recept med pending: true har ändrats i telefonen men inte skickats än. Ett recept utan ownerId har aldrig skickats. */
const joined = () => !!(settings.member && settings.member.token);
const me = () => settings.member || {};
const isMine = (r) => !joined() || !r.ownerId || r.ownerId === me().id;
const needsPush = (r) => joined() && (r.pending || !r.ownerId);

async function api(path, { method = 'GET', json, body, headers = {}, signal } = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: { ...(json ? { 'Content-Type': 'application/json' } : {}), ...(joined() ? { Authorization: `Bearer ${me().token}` } : {}), ...headers },
      body: json ? JSON.stringify(json) : body,
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new AppError('Ingen internetanslutning', 'Kontrollera att telefonen är ansluten till internet och försök igen.', 'offline');
  }
  return res;
}
async function apiJson(path, opts) {
  const res = await api(path, opts);
  let data = null;
  try { data = await res.json(); } catch (e) { /* tomt */ }
  if (!res.ok) {
    const code = data && data.error && data.error.code;
    const msg = (data && data.error && data.error.message) || `Felkod ${res.status}`;
    if (code === 'not-member') throw new AppError('Du behöver gå med i familjen igen', 'Be om en ny inbjudningslänk.', 'notmember');
    if (code === 'not-owner') throw new AppError('Det är inte ditt recept', msg, 'notowner');
    if (code === 'bad-invite') throw new AppError('Koden stämmer inte', 'Kontrollera att du har skrivit koden rätt och försök igen.', 'badinvite');
    if (res.status === 404 && !code) throw new AppError('Servern hittades inte', 'Familjens server är inte igång än.', 'noserver');
    throw new AppError('Något gick fel', msg, res.status >= 500 ? 'server' : 'other');
  }
  return data;
}

/* Gemini via servern: ingen nyckel behövs i telefonen. Samma felhantering som direkt mot Gemini. */
async function geminiViaServer(path, body, signal) {
  const res = body
    ? await api('/api/gemini', { method: 'POST', json: { path, body }, signal })
    : await api('/api/gemini', { signal });
  let data = null;
  try { data = await res.json(); } catch (e) { /* tomt */ }
  if (res.ok) return data;
  const code = data && data.error && data.error.code;
  const msg = (data && data.error && data.error.message) || '';
  if (code === 'not-member') throw new AppError('Du behöver gå med i familjen igen', 'Be om en ny inbjudningslänk.', 'notmember');
  if (code === 'no-gemini-key' || (res.status === 400 && /api key/i.test(msg)) || res.status === 401 || res.status === 403) {
    throw new AppError('Servern kan inte läsa recept just nu', 'Nyckeln till Gemini saknas eller fungerar inte på servern. Säg till den som sköter appen.', 'serverkey');
  }
  if (res.status === 413) throw new AppError('Fotona är för stora', 'Försök med färre sidor åt gången. (Felkod 413)', 'toobig');
  if (res.status === 429) throw new AppError('Dagens gratiskvot är slut', 'Det går inte att läsa fler recept just nu. Försök igen imorgon – eller skriv in receptet själv.', 'quota');
  if (res.status === 404) throw new AppError('Modellen finns inte', msg, 'nomodel');
  if (res.status >= 500) {
    const busy = code === 'gemini' && (res.status === 503 || res.status === 500);
    const err = new AppError(busy ? 'Gemini är överbelastat' : 'Gemini svarar inte just nu',
      busy ? `Googles Gemini har för mycket att göra just nu. Vänta en minut och försök igen. (Felkod ${res.status})`
        : `Försök igen om en liten stund. (Felkod ${res.status}${code ? ` ${code}` : ''})`, 'server');
    err.busy = busy;
    throw err;
  }
  throw new AppError('Något gick fel', `${msg || 'Okänt fel'} (Felkod ${res.status}${code ? ` ${code}` : ''})`, 'other');
}

async function uploadPhoto(blob) {
  const data = await apiJson('/api/photo', { method: 'POST', body: blob, headers: { 'Content-Type': 'image/jpeg' } });
  pathOf.set(blob, data.path);
  return data.path;
}

/* Hämtar foton som bara finns på servern (t.ex. någon annans recept) och sparar dem i telefonen. */
async function ensurePhotos(r) {
  const paths = r.photoPaths || [];
  if (!paths.length || (r.photos || []).length === paths.length) return r.photos || [];
  const t = setTimeout(() => toast('Hämtar fotot …', 8000), 400);
  try {
    const photos = [];
    for (const p of paths) {
      const res = await api(`/api/photo?path=${encodeURIComponent(p)}`);
      if (!res.ok) throw new AppError('Fotot gick inte att hämta', 'Försök igen senare.', 'other');
      const b = await res.blob();
      pathOf.set(b, p);
      photos.push(b);
    }
    r.photos = photos;
    await dbPut(r);
    return photos;
  } finally {
    clearTimeout(t);
    $('#toast').classList.remove('show');
  }
}

/* Lägger in serverns version av familjens recept i telefonen. */
async function applyFamily(data) {
  if (!data || !Array.isArray(data.recipes)) return false;
  settings.syncEtag = data.etag || '';
  settings.members = data.members || [];
  settings.catIcons = { ...settings.catIcons, ...(data.catIcons || {}) };
  settings.lastSync = Date.now();
  saveSettings();
  const server = new Map(data.recipes.map((r) => [r.id, r]));
  let changed = false;
  for (const r of recipes) {
    if (needsPush(r) || server.has(r.id)) continue;
    await dbDelete(r.id); // borttaget av ägaren
    changed = true;
  }
  for (const s of data.recipes) {
    if ((settings.pendingDeletes || []).includes(s.id)) continue;
    const local = recipeById(s.id);
    if (local && local.pending) continue;
    if (local && local.updatedAt === s.updatedAt && local.ownerId === s.ownerId) continue;
    const byPath = new Map();
    if (local) (local.photoPaths || []).forEach((p, i) => local.photos && local.photos[i] && byPath.set(p, local.photos[i]));
    let photos = (s.photoPaths || []).map((p) => byPath.get(p));
    if (photos.some((b) => !b)) photos = [];
    await dbPut({ ...s, photos });
    changed = true;
  }
  await loadRecipes();
  return changed;
}

/* Skickar det som ändrats i telefonen. Körs bara en gång i taget. */
/* Kör fn bara en gång i taget; den som anropar under tiden får samma löfte. */
function single(fn) {
  let running = null;
  return (...args) => {
    if (!running) running = Promise.resolve().then(() => fn(...args)).finally(() => { running = null; });
    return running;
  };
}

const pushPending = single(async () => {
  if (!joined()) return;
  {
    {
      for (const id of [...(settings.pendingDeletes || [])]) {
        try {
          await applyFamily(await apiJson('/api/recipe', { method: 'POST', json: { delete: true, id } }));
        } catch (e) { if (!['notowner', 'other'].includes(e.kind)) throw e; }
        settings.pendingDeletes = settings.pendingDeletes.filter((x) => x !== id);
        saveSettings();
      }
      for (const r of recipes.filter(needsPush)) {
        const photoPaths = [];
        for (const b of r.photos || []) photoPaths.push(pathOf.get(b) || await uploadPhoto(b));
        const body = { ...r, photos: undefined, pending: undefined, photoPaths };
        let data;
        try {
          data = await apiJson('/api/recipe', { method: 'POST', json: { recipe: body, categoryIcon: settings.catIcons[r.category] || '' } });
        } catch (e) {
          if (e.kind !== 'notowner') throw e;
          delete r.pending; // någon annans recept: serverns version gäller
          await dbPut(r);
          continue;
        }
        const saved = data.recipes.find((x) => x.id === r.id);
        await dbPut({ ...r, ...saved, photos: r.photos, pending: undefined });
        await loadRecipes();
        await applyFamily(data);
      }
    }
  }
});

/* Skicka ändringar och hämta det de andra har lagt in. Tyst om det inte går (t.ex. utan nät). */
const sync = single(async ({ quiet = true } = {}) => {
  if (!joined()) return false;
  {
    try {
      await pushPending();
      const data = await apiJson(`/api/sync?etag=${encodeURIComponent(settings.syncEtag || '')}`);
      if (data.unchanged) { settings.lastSync = Date.now(); saveSettings(); return false; }
      const changed = await applyFamily(data);
      if (changed) refreshView();
      return changed;
    } catch (e) {
      if (e.kind === 'notmember') { settings.member = null; saveSettings(); refreshView(); }
      if (!quiet) throw e;
      return false;
    }
  }
});

/* Rita om listor efter en synk, men stör inte den som skriver eller läser ett recept. */
function refreshView() {
  if ($('#overlay-root').children.length) return;
  const h = location.hash;
  if (/^#\/(ny|granska|andra)/.test(h)) return;
  if (/^#\/recept\//.test(h) && recipeById(decodeURIComponent(h.split('/')[2] || ''))) return;
  if (/^#\/installningar/.test(h)) return renderSettings();
  if (/^#\/kategori\//.test(h) || h === '' || h === '#/' || h === '#') {
    const y = window.scrollY;
    route();
    window.scrollTo(0, y);
  }
}

function inviteLink() {
  const base = API || (location.origin + location.pathname.replace(/index\.html$/, ''));
  return `${base.replace(/\/?$/, '/')}#bjud=${encodeURIComponent(settings.inviteCode)}`;
}

async function shareInvite() {
  const url = inviteLink();
  const text = `Hej! Här kan vi dela recept med varandra i Receptbibeln. Öppna länken i Safari, skriv ditt namn och tryck på Gå med:`;
  if (navigator.share) {
    try { await navigator.share({ title: 'Receptbibeln', text, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); } catch (e) { /* visa länken i stället */ }
  infoDialog('Skicka länken', `Länken är kopierad. Skicka den till den du vill bjuda in: ${url}`);
}

/* Inbjudningslänk: https://…/#bjud=KOD */
function takeInviteFromLink() {
  const m = location.hash.match(/^#bjud=(.+)$/);
  if (!m) return false;
  settings.pendingInvite = decodeURIComponent(m[1]).trim();
  saveSettings();
  history.replaceState(null, '', location.pathname + location.search + '#/ga-med');
  return true;
}

function renderJoin() {
  if (joined()) return go('#/', true);
  const mine = recipes.filter((r) => !r.ownerId).length;
  const fromLink = !!settings.pendingInvite;
  app().innerHTML = `
    <div class="page">
      <div class="empty-state" style="padding-top:12px">
        <div class="cat-badge">${ui('users', 46)}</div>
        <h1>Välkommen till Receptbibeln</h1>
        <p class="lead">Appen är för familjen. Skriv koden du har fått. Det behöver du bara göra en gång.</p>
      </div>
      <div class="stack">
        <label class="lbl" for="f-code">Inbjudningskod</label>
        <input id="f-code" class="field" type="text" value="${esc(settings.pendingInvite || '')}" placeholder="Koden du har fått" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go">
      </div>
      ${mine ? `<p class="lead small">Dina ${mine} recept i telefonen finns kvar och delas med familjen.</p>` : ''}
      <button class="btn btn-primary" data-act="join">${ui('check', 30)}Gå med</button>
    </div>`;
  $('#f-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); joinFamily(); } });
  // Kom man hit via en inbjudningslänk finns koden redan: gå med direkt.
  if (fromLink) joinFamily();
}

let joining = false;
async function joinFamily() {
  const codeInput = $('#f-code');
  if (!codeInput || joining) return;
  const code = codeInput.value.trim();
  codeInput.classList.toggle('need', !code);
  if (!code) { codeInput.focus(); toast('Skriv inbjudningskoden först'); return; }
  const btn = $('[data-act="join"]');
  joining = true;
  btn.disabled = true;
  try {
    const data = await apiJson('/api/join', { method: 'POST', json: { code } });
    settings.member = { token: data.token, id: data.member.id, name: data.member.name };
    settings.inviteCode = code;
    delete settings.pendingInvite;
    saveSettings();
    await applyFamily(data.family);
    const mine = recipes.filter((r) => !r.ownerId).length;
    go('#/', true);
    toast(mine ? 'Välkommen! Dina recept skickas till familjen …' : 'Välkommen! Nu kan du fota recept.', 4500);
    await sync();
    if (mine) toast('Klart! Nu delar du recept med familjen.', 4000);
    refreshView();
  } catch (e) {
    // En kod från en gammal länk ska inte prövas om och om igen.
    if (settings.pendingInvite) { delete settings.pendingInvite; saveSettings(); }
    if (btn.isConnected) btn.disabled = false;
    if (e.kind === 'badinvite' && codeInput.isConnected) { codeInput.classList.add('need'); codeInput.focus(); }
    infoDialog(e.title || 'Något gick fel', e.text || String(e.message || e));
  } finally {
    joining = false;
  }
}

/* ================= Överlägg: ark, dialoger, laddning ================= */
function overlay(html, cls = 'scrim') {
  const root = $('#overlay-root');
  const el = document.createElement('div');
  el.className = cls;
  el.innerHTML = html;
  root.appendChild(el);
  return el;
}
function closeOverlay(el) { if (el && el.parentNode) el.parentNode.removeChild(el); }
function closeAllOverlays() { $('#overlay-root').innerHTML = ''; }

/* Ark underifrån. buttons: [{label, icon, value, cls}] → Promise med valt värde eller null */
function sheet(title, buttons, extraHtml = '') {
  return new Promise((resolve) => {
    const el = overlay(`
      <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="grab" aria-hidden="true"></div>
        <h2>${esc(title)}</h2>
        ${extraHtml}
        ${buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-i="${i}">${b.icon ? ui(b.icon) : ''}${esc(b.label)}</button>`).join('')}
        <button class="btn btn-dark" data-close>Stäng</button>
      </div>`);
    const done = (v) => { closeOverlay(el); resolve(v); };
    el.addEventListener('click', (e) => {
      if (e.target === el || e.target.closest('[data-close]')) return done(null);
      const b = e.target.closest('[data-i]');
      if (b) done(buttons[+b.dataset.i].value);
      const pick = e.target.closest('[data-pick]');
      if (pick) done(pick.dataset.pick);
    });
  });
}

function confirmDialog({ title, text, yes, no = 'Avbryt', danger = false, icon = 'trash-2' }) {
  return new Promise((resolve) => {
    const el = overlay(`
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t">
        ${danger ? `<div class="round" aria-hidden="true">${ui(icon, 32)}</div>` : ''}
        <h2 id="dlg-t">${esc(title)}</h2>
        ${text ? `<p>${esc(text)}</p>` : ''}
        <button class="btn btn-dark" data-v="no">${esc(no)}</button>
        <button class="btn ${danger ? 'btn-danger' : ''}" data-v="yes">${esc(yes)}</button>
      </div>`, 'scrim center');
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) { closeOverlay(el); resolve(b.dataset.v === 'yes'); }
    });
    setTimeout(() => $('[data-v="no"]', el).focus(), 50);
  });
}

function infoDialog(title, text, buttons = [{ label: 'OK', value: true, cls: 'btn-dark' }]) {
  return new Promise((resolve) => {
    const el = overlay(`
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t">
        <div class="round" aria-hidden="true">${ui('circle-alert', 32)}</div>
        <h2 id="dlg-t">${esc(title)}</h2>
        ${text ? `<p>${esc(text)}</p>` : ''}
        ${buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-i="${i}">${esc(b.label)}</button>`).join('')}
      </div>`, 'scrim center');
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (b) { closeOverlay(el); resolve(buttons[+b.dataset.i].value); }
    });
  });
}

function promptDialog({ title, label, value = '', ok = 'Spara' }) {
  return new Promise((resolve) => {
    const el = overlay(`
      <form class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-t">
        <h2 id="dlg-t">${esc(title)}</h2>
        <label class="lbl" for="dlg-in">${esc(label)}</label>
        <input id="dlg-in" class="field" type="text" value="${esc(value)}" autocomplete="off">
        <button class="btn btn-dark" type="submit">${esc(ok)}</button>
        <button class="btn" type="button" data-cancel>Avbryt</button>
      </form>`, 'scrim center');
    const form = $('form', el);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('#dlg-in', el).value.trim();
      closeOverlay(el);
      resolve(v || null);
    });
    $('[data-cancel]', el).addEventListener('click', () => { closeOverlay(el); resolve(null); });
    setTimeout(() => { const i = $('#dlg-in', el); i.focus(); i.select(); }, 50);
  });
}

function iconPicker(current) {
  const grid = Object.entries(CAT_ICONS).map(([k, v]) =>
    `<button data-pick="${esc(k)}" aria-pressed="${k === current}">${catIcon(k, 30)}<span>${esc(v.label)}</span></button>`).join('');
  return sheet('Välj ikon', [], `<div class="icon-grid">${grid}</div>`);
}

function photoViewer(photos) {
  const el = overlay(`
    <div class="bar"><button class="btn btn-dark" data-close>Stäng</button></div>
    ${photos.map((p, i) => `<img src="${blobUrl(p)}" alt="Originalfoto ${i + 1}">`).join('')}`, 'viewer');
  el.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeOverlay(el); });
}

function busyScreen(photo, onCancel, pages = 1, icon = 'link') {
  const el = overlay(`
    ${photo ? `<img src="${blobUrl(photo)}" alt="">` : `<div class="cat-badge busy-link">${ui(icon, 46)}</div>`}
    ${pages > 1 ? `<p class="lead" style="margin:0">${pages} sidor</p>` : ''}
    <div class="spinner" aria-hidden="true"></div>
    <h1 style="text-align:center">Läser receptet …</h1>
    <p class="lead" id="busy-text" style="text-align:center">Det brukar ta några sekunder.<br>Du kan lägga ifrån dig lappen.</p>
    <div class="spacer"></div>
    <button class="btn" data-cancel>Avbryt</button>`, 'busy');
  $('[data-cancel]', el).addEventListener('click', onCancel);
  const t = setTimeout(() => { const p = $('#busy-text', el); if (p) p.innerHTML = 'Det tar lite längre tid än vanligt.<br>Vänta en liten stund till …'; }, 15000);
  return el;
}

/* ================= Skärmen hålls tänd ================= */
let wakeLock = null;
let wantWake = false;
async function keepAwake(on) {
  wantWake = on;
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (e) { wakeLock = null; }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wantWake) keepAwake(true);
});

/* ================= Navigering ================= */
const app = () => $('#app');
let homeQuery = '';
let draft = null; // receptet som håller på att skapas/ändras

function go(hash, replace = false) {
  if (replace) location.replace(hash); else location.hash = hash;
}

function route() {
  closeAllOverlays();
  keepAwake(false);
  const h = decodeURIComponent(location.hash.replace(/^#/, '')) || '/';
  const parts = h.split('/').filter(Boolean);
  window.scrollTo(0, 0);
  // Appen är bara för familjen: utan inbjudningskod kommer man inte längre än hit.
  if (!joined()) return renderJoin();
  if (parts[0] === 'kategori' && parts[1]) return renderCategory(parts.slice(1).join('/'));
  if (parts[0] === 'recept' && parts[1]) return renderRecipe(parts[1]);
  if (parts[0] === 'andra' && parts[1]) return startEdit(parts[1]);
  if (parts[0] === 'ny') return renderEditor('ny');
  if (parts[0] === 'granska') return renderEditor('granska');
  if (parts[0] === 'installningar') return renderSettings();
  if (parts[0] === 'ga-med') return renderJoin();
  return renderHome();
}

/* ================= Startsida ================= */
function needsBackupReminder() {
  if (recipes.length < 3) return false;
  const day = 86400000;
  const last = Math.max(settings.lastBackup || 0, settings.backupReminderSnoozed || 0);
  return Date.now() - last > BACKUP_REMIND_DAYS * day;
}

function renderHome() {
  app().innerHTML = `
    <div class="page has-bottombar">
      <div class="topbar">
        <h1 class="app-title">Receptbibeln</h1>
        <a class="icon-btn" href="#/installningar" aria-label="Inställningar">${ui('settings', 28)}</a>
      </div>
      ${needsBackupReminder() ? `<div class="banner"><strong>Dags för en säkerhetskopia?</strong>Spara en kopia av dina recept så att de inte försvinner om telefonen går sönder.<button class="btn" data-act="backup">${ui('download')}Spara säkerhetskopia</button><button class="link-btn" data-act="snooze-backup">Påminn mig senare</button></div>` : ''}
      <div id="home-main"></div>
      <div class="bottombar">
        <label class="sr-only" for="search">Sök recept</label>
        <div class="searchbox">
          ${ui('search', 28)}
          <input id="search" type="search" placeholder="Sök recept eller ingrediens" value="${esc(homeQuery)}" autocomplete="off" enterkeyhint="search">
          <button class="clear" data-act="clear-search" aria-label="Töm sökningen" ${homeQuery ? '' : 'hidden'}>${ui('x', 24)}</button>
        </div>
        <div class="add-row">
          <button class="btn btn-primary" data-act="camera">${ui('camera', 34)}Fota recept</button>
          <button class="btn more-ways" data-act="more-ways" aria-label="Fler sätt att lägga in ett recept">${ui('plus', 30)}<span>Mer</span></button>
        </div>
      </div>
    </div>`;
  renderHomeMain();
  const input = $('#search');
  input.addEventListener('input', () => {
    homeQuery = input.value;
    $('[data-act="clear-search"]').hidden = !homeQuery;
    renderHomeMain();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
}

function recipeRow(r) {
  return `<a class="list-item" href="#/recept/${encodeURIComponent(r.id)}">
      <span class="grow"><span class="title">${esc(r.title || 'Namnlöst recept')}</span><span class="sub">${esc([r.category || 'Övrigt', isMine(r) ? '' : `från ${r.ownerName}`].filter(Boolean).join(' · '))}</span></span>
      ${ui('chevron-right', 24)}
    </a>`;
}

function renderHomeMain() {
  const main = $('#home-main');
  if (!main) return;
  const q = norm(homeQuery.trim());
  if (q) {
    const words = q.split(/\s+/);
    const hits = recipes.filter((r) => {
      const hay = norm([r.title, r.category, r.servings, r.notes, ...(r.ingredients || []), ...(r.steps || [])].join(' '));
      return words.every((w) => hay.includes(w));
    }).sort(byTitle);
    main.innerHTML = `<div class="stack-lg">
      <h2>${hits.length ? `${hits.length} ${hits.length === 1 ? 'recept' : 'recept'} hittades` : 'Inga recept hittades'}</h2>
      <div class="list">${hits.map(recipeRow).join('')}</div>
    </div>`;
    return;
  }
  if (!recipes.length) {
    main.innerHTML = `<div class="empty-state">
      <div class="cat-badge">${ui('book-open', 46)}</div>
      <h2>Välkommen till Receptbibeln!</h2>
      <p class="lead">Tryck på <strong>Fota recept</strong> längst ner för att lägga in ditt första recept.</p>
    </div>`;
    return;
  }
  main.innerHTML = `<div class="cat-grid">${categories().map((c) => `
      <a class="cat-tile" href="#/kategori/${encodeURIComponent(c.name)}">
        <span class="cat-badge">${catIcon(c.icon, 28)}</span>
        <span class="cat-name-row"><span class="cat-name">${esc(c.name)}</span><span class="cat-count">${c.count}</span></span>
      </a>`).join('')}</div>`;
}

/* ================= Kategori ================= */
function renderCategory(name) {
  const list = recipes.filter((r) => ((r.category || '').trim() || 'Övrigt') === name).sort(byTitle);
  if (!list.length) return go('#/', true);
  const icon = settings.catIcons[name] || DEFAULT_ICON;
  app().innerHTML = `
    <div class="page">
      <a class="back-link" href="#/">${ui('chevron-left', 26)}Alla kategorier</a>
      <div class="stack">
        <div style="display:flex;align-items:center;gap:14px"><span class="cat-badge">${catIcon(icon, 28)}</span><h1>${esc(name)}</h1></div>
        <span class="muted">${list.length} recept</span>
      </div>
      <div class="list">${list.map(recipeRow).join('')}</div>
    </div>`;
}

/* ================= Recept ================= */
function renderRecipe(id) {
  const r = recipeById(id);
  if (!r) return go('#/', true);
  const cat = (r.category || '').trim() || 'Övrigt';
  const photoCount = Math.max((r.photos || []).length, (r.photoPaths || []).length);
  const used = getUsed(id);
  const ingHtml = (r.ingredients || []).map((text, i) => /:\s*$/.test(text)
    ? `<li class="heading">${highlightUnclear(text)}</li>`
    : `<li class="ing-item${used.includes(i) ? ' used' : ''}" data-ing="${i}" role="button" tabindex="0" aria-pressed="${used.includes(i)}">
        <span class="ing-check" aria-hidden="true">${ui('check', 18)}</span><span class="ing-text">${highlightUnclear(text)}</span>
      </li>`).join('');
  const stepHtml = (r.steps || []).map((s, i) =>
    `<li><span class="num">${i + 1}</span><span>${highlightUnclear(s)}</span></li>`).join('');
  app().innerHTML = `
    <div class="page">
      <a class="back-link" href="#/kategori/${encodeURIComponent(cat)}">${ui('chevron-left', 26)}${esc(cat)}</a>
      <div class="stack">
        <span class="kicker">${esc([cat, r.servings].filter(Boolean).join(' · '))}</span>
        ${isMine(r) ? '' : `<span class="muted">Från ${esc(r.ownerName)}</span>`}
        <h1>${highlightUnclear(r.title || 'Namnlöst recept')}</h1>
      </div>
      ${photoCount ? `<button class="btn" data-act="show-photos">${ui('image')}${r.source ? 'Visa bilden' : photoCount > 1 ? `Visa originallapparna (${photoCount})` : 'Visa originallappen'}</button>` : ''}
      ${r.source ? `<a class="btn" href="${esc(r.source)}" target="_blank" rel="noopener noreferrer">${ui('external-link')}Öppna receptets webbsida</a>` : ''}
      ${'wakeLock' in navigator ? `<div class="wake-note">${ui('sun', 22)}Skärmen hålls tänd medan receptet är öppet</div>` : ''}
      ${ingHtml ? `<div class="card">
        <div class="ing-head"><h2>Ingredienser</h2><button class="link-btn" data-act="reset-used" ${used.length ? '' : 'hidden'}>Visa alla igen</button></div>
        <p class="small muted" style="margin:4px 0 0">Svep eller tryck på det du har använt.</p>
        <ul class="ing-list">${ingHtml}</ul></div>` : ''}
      ${stepHtml ? `<div class="stack-lg"><h2>Gör så här</h2><ol class="step-list">${stepHtml}</ol></div>` : ''}
      ${r.notes ? `<div class="card"><h2>Anteckningar</h2><p class="notes" style="margin:8px 0 0">${highlightUnclear(r.notes)}</p></div>` : ''}
      <button class="btn" data-act="recipe-menu" style="margin-top:8px">${ui('ellipsis', 26)}Fler val</button>
    </div>`;
  app().dataset.recipe = id;
  bindIngredientSwipe(id);
  keepAwake(true);
}

/* ----- Bocka av använda ingredienser (svep eller tryck) -----
   Sparas i telefonen i 12 timmar, så att det finns kvar om appen stängs mitt i bakningen. */
const USED_KEY = 'receptbibeln:used';
const USED_HOURS = 12;
function usedStore() {
  const all = JSON.parse(localStorage.getItem(USED_KEY) || '{}');
  const limit = Date.now() - USED_HOURS * 3600000;
  for (const k of Object.keys(all)) if (!all[k] || all[k].at < limit) delete all[k];
  return all;
}
function getUsed(id) { const e = usedStore()[id]; return e ? e.items : []; }
function setUsed(id, items) {
  const all = usedStore();
  if (items.length) all[id] = { at: Date.now(), items }; else delete all[id];
  localStorage.setItem(USED_KEY, JSON.stringify(all));
  const reset = $('[data-act="reset-used"]');
  if (reset) reset.hidden = !items.length;
}
function toggleUsed(id, li) {
  const i = +li.dataset.ing;
  const items = getUsed(id);
  const on = !items.includes(i);
  setUsed(id, on ? [...items, i] : items.filter((x) => x !== i));
  li.classList.toggle('used', on);
  li.setAttribute('aria-pressed', String(on));
}

function bindIngredientSwipe(id) {
  const list = $('.ing-list');
  if (!list) return;
  let g = null; // pågående gest
  const reset = (li) => { li.style.transform = ''; li.style.opacity = ''; };
  list.addEventListener('pointerdown', (e) => {
    const li = e.target.closest('.ing-item');
    if (!li || (e.pointerType === 'mouse' && e.button !== 0)) return;
    g = { li, id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, swiping: false };
  });
  list.addEventListener('pointermove', (e) => {
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.x, dy = e.clientY - g.y;
    if (!g.swiping) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        g.swiping = true;
        if (g.li.setPointerCapture) g.li.setPointerCapture(e.pointerId);
        g.li.style.transition = 'none';
      } else if (Math.abs(dy) > 12) { g = null; return; }
    }
    if (g.swiping) {
      g.dx = dx;
      g.li.style.transform = `translateX(${dx}px)`;
      g.li.style.opacity = String(Math.max(0.25, 1 - Math.abs(dx) / 260));
    }
  });
  list.addEventListener('pointerup', (e) => {
    if (!g || e.pointerId !== g.id) return;
    const { li, swiping, dx } = g;
    g = null;
    li.style.transition = '';
    if (!swiping) return toggleUsed(id, li);
    if (Math.abs(dx) < 70) return reset(li);
    li.style.transform = `translateX(${dx > 0 ? 110 : -110}%)`;
    li.style.opacity = '0';
    setTimeout(() => { toggleUsed(id, li); reset(li); }, 180);
  });
  list.addEventListener('pointercancel', () => { if (g) { g.li.style.transition = ''; reset(g.li); g = null; } });
  list.addEventListener('keydown', (e) => {
    const li = e.target.closest('.ing-item');
    if (li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleUsed(id, li); }
  });
}

async function recipeMenu() {
  const id = app().dataset.recipe;
  const r = recipeById(id);
  if (!r) return;
  if (!isMine(r)) {
    return infoDialog(`Receptet är från ${r.ownerName}`, `Bara ${r.ownerName} kan ändra eller ta bort det.`);
  }
  const choice = await sheet('Vad vill du göra med receptet?', [
    { label: 'Ändra receptet', icon: 'pencil', value: 'edit' },
    { label: 'Ta bort receptet', icon: 'trash-2', value: 'delete', cls: 'btn-danger' },
  ]);
  if (choice === 'edit') go(`#/andra/${encodeURIComponent(id)}`);
  if (choice === 'delete') {
    const ok = await confirmDialog({
      title: `Ta bort ${r.title || 'receptet'}?`,
      text: 'Receptet och fotot försvinner. Det går inte att ångra.',
      no: 'Nej, behåll receptet', yes: 'Ja, ta bort', danger: true,
    });
    if (!ok) return;
    if (joined() && r.ownerId) { settings.pendingDeletes = [...(settings.pendingDeletes || []), id]; saveSettings(); }
    await dbDelete(id);
    setUsed(id, []);
    await loadRecipes();
    toast('Receptet är borttaget');
    go('#/', true);
    sync();
  }
}

/* ================= Fota och läsa ================= */
let readController = null;

async function shrinkAll(files) {
  const out = [];
  for (const f of files) {
    try { out.push(await shrinkImage(f)); } catch (e) { /* hoppa över bilder som inte går att öppna */ }
  }
  if (files.length && !out.length) infoDialog('Bilden gick inte att öppna', 'Försök ta ett nytt foto.');
  return out;
}

/* Ett recept kan ligga på flera sidor. Efter varje foto frågar appen om det finns fler, och läser sedan alla på en gång. */
let collecting = []; // sidor som har fotats men inte lästs än

async function collectPages(added) {
  collecting = [...collecting, ...added].slice(0, MAX_PAGES);
  if (!collecting.length) return;
  const n = collecting.length;
  const full = n >= MAX_PAGES;
  const thumbs = `<div class="page-thumbs">${collecting.map((p, i) =>
    `<figure><img src="${blobUrl(p)}" alt=""><figcaption>Sida ${i + 1}</figcaption></figure>`).join('')}</div>
    ${full ? `<p class="small muted" style="margin:0">Det går att läsa ${MAX_PAGES} sidor på en gång.</p>` : ''}`;
  const v = await sheet(n === 1 ? 'Har receptet fler sidor?' : `${n} sidor. Finns det fler?`, [
    { label: 'Nej, läs receptet', icon: 'check', value: 'read', cls: 'btn-primary' },
    ...(full ? [] : [
      { label: 'Ja, fota nästa sida', icon: 'camera', value: 'camera' },
      { label: 'Ja, välj från album', icon: 'images', value: 'album' },
    ]),
  ], thumbs);
  if (v === 'read') {
    const photos = collecting;
    collecting = [];
    return readPhotos(photos);
  }
  if (v === 'camera' || v === 'album') {
    pendingPhotoMode = 'more';
    return $(v === 'camera' ? '#camera-input' : '#album-input').click();
  }
  collecting = []; // Stäng = börja om
}

async function readPhotos(photos, { keepDraft = false } = {}) {
  readController = new AbortController();
  const busy = busyScreen(photos[photos.length - 1], () => readController && readController.abort(), photos.length);
  try {
    const result = await readRecipeFromPhotos(photos, readController.signal);
    closeOverlay(busy);
    const base = keepDraft && draft ? draft : {};
    draft = { ...base, ...result, photos, fromPhoto: true, fromLink: false, fromText: false, source: base.source || '', mode: 'granska', dirty: true };
    if (location.hash === '#/granska') renderEditor('granska'); else go('#/granska');
  } catch (e) {
    closeOverlay(busy);
    if (e.name === 'AbortError') return;
    const err = e instanceof AppError ? e : new AppError('Något gick fel', String(e.message || e), 'other');
    const buttons = [];
    if (['offline', 'server', 'empty', 'parse', 'norecipe', 'other', 'nomodel'].includes(err.kind)) buttons.push({ label: 'Försök igen', value: 'retry', cls: 'btn-dark' });
    buttons.push({ label: 'Skriv in receptet själv', value: 'manual' });
    buttons.push({ label: 'Avbryt', value: null });
    const v = await infoDialog(err.title, err.text, buttons);
    if (v === 'retry') return readPhotos(photos, { keepDraft });
    if (v === 'manual') {
      if (keepDraft && draft) { draft.photos = photos; renderPhotoArea(); return; }
      draft = { ...emptyDraft({ photos }), mode: 'ny', dirty: true };
      if (location.hash === '#/ny') renderEditor('ny'); else go('#/ny');
    }
  } finally {
    readController = null;
  }
}

/* ================= Recept från en länk ================= */
function linkDialog() {
  return new Promise((resolve) => {
    const canPaste = !!(navigator.clipboard && navigator.clipboard.readText);
    const el = overlay(`
      <form class="dialog" novalidate role="dialog" aria-modal="true" aria-labelledby="dlg-t">
        <div class="round" aria-hidden="true">${ui('link', 32)}</div>
        <h2 id="dlg-t">Recept från en länk</h2>
        <p>Kopiera länken till receptet, till exempel i Safari, och klistra in den här.</p>
        <label class="lbl sr-only" for="dlg-in">Länk</label>
        <input id="dlg-in" class="field" type="url" inputmode="url" placeholder="https://…" autocomplete="off" autocapitalize="off" spellcheck="false">
        ${canPaste ? `<button class="btn" type="button" data-paste>${ui('clipboard-paste')}Klistra in</button>` : ''}
        <button class="btn btn-primary" type="submit">${ui('check')}Läs receptet</button>
        <button class="btn" type="button" data-cancel>Avbryt</button>
      </form>`, 'scrim center');
    const input = $('#dlg-in', el);
    const done = (v) => { closeOverlay(el); resolve(v); };
    $('form', el).addEventListener('submit', (e) => {
      e.preventDefault();
      const m = /https?:\/\/[^\s<>"]+/i.exec(input.value) || (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(input.value.trim()) ? [`https://${input.value.trim()}`] : null);
      if (!m) { input.classList.add('need'); input.focus(); toast('Klistra in en länk som börjar med https://'); return; }
      done(m[0]);
    });
    const paste = $('[data-paste]', el);
    if (paste) paste.addEventListener('click', async () => {
      try { input.value = (await navigator.clipboard.readText()).trim(); input.classList.remove('need'); } catch (e) { input.focus(); toast('Håll fingret i rutan och välj Klistra in'); }
    });
    $('[data-cancel]', el).addEventListener('click', () => done(null));
    setTimeout(() => input.focus(), 50);
  });
}

async function readLink(url) {
  readController = new AbortController();
  const signal = readController.signal;
  const busy = busyScreen(null, () => readController && readController.abort());
  try {
    const page = await apiJson('/api/link', { method: 'POST', json: { url }, signal });
    let photos = [];
    if (page.image) {
      try { photos = [await shrinkImage(await base64ToBlob(page.image.data, page.image.type))]; } catch (e) { /* utan bild */ }
    }
    const result = await readRecipeFromLink(page, signal);
    closeOverlay(busy);
    draft = { ...emptyDraft(), ...result, photos, source: page.url, fromLink: true, fromPhoto: false, mode: 'granska', dirty: true };
    if (location.hash === '#/granska') renderEditor('granska'); else go('#/granska');
  } catch (e) {
    closeOverlay(busy);
    if (e.name === 'AbortError') return;
    const err = e instanceof AppError ? e : new AppError('Något gick fel', String(e.message || e), 'other');
    if (err.title === 'Något gick fel') err.title = 'Sidan gick inte att läsa';
    const v = await infoDialog(err.title, err.text, [
      ...(['offline', 'server', 'empty', 'parse', 'nomodel'].includes(err.kind) ? [{ label: 'Försök igen', value: 'retry', cls: 'btn-dark' }] : []),
      { label: 'Klistra in receptets text', value: 'text' },
      { label: 'Skriv in receptet själv', value: 'manual' },
      { label: 'Avbryt', value: null },
    ]);
    if (v === 'retry') return readLink(url);
    if (v === 'text') { const t = await textDialog(); if (t) readText(t); return; }
    if (v === 'manual') {
      draft = { ...emptyDraft({ source: url }), mode: 'ny', dirty: true };
      if (location.hash === '#/ny') renderEditor('ny'); else go('#/ny');
    }
  } finally {
    readController = null;
  }
}

/* ================= Recept från text ================= */
const MAX_TEXT = 40000;

function textDialog(start = '') {
  return new Promise((resolve) => {
    const canPaste = !!(navigator.clipboard && navigator.clipboard.readText);
    const el = overlay(`
      <form class="dialog" novalidate role="dialog" aria-modal="true" aria-labelledby="dlg-t">
        <div class="round" aria-hidden="true">${ui('clipboard-paste', 32)}</div>
        <h2 id="dlg-t">Recept från text</h2>
        <p>Klistra in texten från en webbsida eller ett mejl, eller skriv receptet med egna ord. Appen sorterar ut ingredienser och steg.</p>
        <label class="lbl sr-only" for="dlg-in">Receptets text</label>
        <textarea id="dlg-in" class="field text-in" rows="7" placeholder="Till exempel: Mormors bullar. 5 dl mjöl, 50 g jäst …"></textarea>
        ${canPaste ? `<button class="btn" type="button" data-paste>${ui('clipboard-paste')}Klistra in</button>` : ''}
        <button class="btn btn-primary" type="submit">${ui('check')}Läs receptet</button>
        <button class="btn" type="button" data-cancel>Avbryt</button>
      </form>`, 'scrim center');
    const input = $('#dlg-in', el);
    input.value = start;
    input.addEventListener('input', () => input.classList.remove('need'));
    const done = (v) => { closeOverlay(el); resolve(v); };
    $('form', el).addEventListener('submit', (e) => {
      e.preventDefault();
      const t = input.value.trim();
      if (t.length < 10) { input.classList.add('need'); input.focus(); toast('Skriv eller klistra in receptet först'); return; }
      done(t.slice(0, MAX_TEXT));
    });
    const paste = $('[data-paste]', el);
    if (paste) paste.addEventListener('click', async () => {
      try { input.value = (await navigator.clipboard.readText()).trim(); input.classList.remove('need'); } catch (e) { input.focus(); toast('Håll fingret i rutan och välj Klistra in'); }
    });
    $('[data-cancel]', el).addEventListener('click', () => done(null));
    setTimeout(() => input.focus(), 50);
  });
}

async function readText(text) {
  readController = new AbortController();
  const signal = readController.signal;
  const busy = busyScreen(null, () => readController && readController.abort(), 1, 'clipboard-paste');
  try {
    const result = await readRecipeFromText(text, signal);
    closeOverlay(busy);
    draft = { ...emptyDraft(), ...result, photos: [], fromText: true, mode: 'granska', dirty: true };
    if (location.hash === '#/granska') renderEditor('granska'); else go('#/granska');
  } catch (e) {
    closeOverlay(busy);
    if (e.name === 'AbortError') return;
    const err = e instanceof AppError ? e : new AppError('Något gick fel', String(e.message || e), 'other');
    if (err.title === 'Något gick fel') err.title = 'Texten gick inte att läsa';
    const v = await infoDialog(err.title, err.text, [
      ...(['offline', 'server', 'empty', 'parse', 'nomodel'].includes(err.kind) ? [{ label: 'Försök igen', value: 'retry', cls: 'btn-dark' }] : []),
      { label: 'Ändra texten', value: 'edit' },
      { label: 'Avbryt', value: null },
    ]);
    if (v === 'retry') return readText(text);
    if (v === 'edit') { const t = await textDialog(text); if (t) readText(t); }
  } finally {
    readController = null;
  }
}

async function moreWays() {
  const v = await sheet('Lägg in ett recept', [
    { label: 'Välj bilder från album', icon: 'images', value: 'album' },
    { label: 'Från en länk', icon: 'link', value: 'link' },
    { label: 'Klistra in eller skriv text', icon: 'clipboard-paste', value: 'text' },
    { label: 'Fyll i receptet själv', icon: 'pencil', value: 'manual' },
  ]);
  if (v === 'album' || v === 'link' || v === 'text') return actions[v]();
  if (v === 'manual') go('#/ny');
}

/* ================= Redigera (granska / nytt / ändra) ================= */
function emptyDraft(extra = {}) {
  return { title: '', category: '', categoryIcon: '', servings: '', ingredients: [], steps: [], notes: '', photos: [], source: '', fromPhoto: false, fromLink: false, fromText: false, dirty: false, ...extra };
}

async function startEdit(id) {
  const r = recipeById(id);
  if (!r || !isMine(r)) return go('#/', true);
  if (!draft || draft.id !== id) {
    try { await ensurePhotos(r); } catch (e) { /* ändra utan foto om det inte går att hämta */ }
    draft = { ...emptyDraft(), ...JSON.parse(JSON.stringify({ ...r, photos: [] })), photos: [...(r.photos || [])], mode: 'andra', dirty: false };
  }
  renderEditor('andra');
}

function renderEditor(mode) {
  if (mode === 'granska' && (!draft || !(draft.fromPhoto || draft.fromLink || draft.fromText))) return go('#/', true);
  if (mode === 'ny' && (!draft || draft.id || draft.fromPhoto || draft.fromLink || draft.fromText || draft.mode !== 'ny')) draft = { ...emptyDraft(), mode: 'ny' };
  draft.mode = mode;
  const d = draft;
  const heading = mode === 'granska' ? 'Stämmer det?' : mode === 'ny' ? 'Nytt recept' : 'Ändra receptet';
  const lead = mode === 'granska' && (d.fromLink || d.fromText) ? 'Kolla att allt kom med. Tryck i texten om något behöver ändras.'
    : mode === 'granska' ? 'Jämför med lappen. Tryck i texten om något behöver ändras.'
    : mode === 'ny' ? 'Skriv in receptet själv. Du behöver inte fylla i allt.' : 'Tryck i texten för att ändra.';
  const back = mode === 'andra' ? `#/recept/${encodeURIComponent(d.id)}` : '#/';

  const cats = categories().map((c) => c.name);
  const catOptions = [...new Set([...cats, ...(d.category ? [d.category] : [])])].sort((a, b) => a.localeCompare(b, 'sv'));

  app().innerHTML = `
    <div class="page">
      <button class="back-link" data-act="leave-editor" data-back="${esc(back)}">${ui('chevron-left', 26)}${mode === 'andra' ? 'Tillbaka' : 'Avbryt'}</button>
      <div class="stack">
        <h1>${heading}</h1>
        <p class="lead">${lead}</p>
      </div>

      ${d.source ? `<p class="source-line">${ui('link', 20)}<span>Från <a href="${esc(d.source)}" target="_blank" rel="noopener noreferrer">${esc(hostOf(d.source))}</a></span></p>` : ''}
      <div class="photos" id="photo-area"></div>

      <div class="stack">
        <label class="lbl" for="f-title">Namn på receptet</label>
        <input id="f-title" class="field" type="text" value="${esc(d.title)}" placeholder="T.ex. Farmors kålpudding" autocomplete="off" enterkeyhint="next">
      </div>

      <div class="two-col">
        <div class="stack">
          <label class="lbl" for="f-cat">Kategori</label>
          <div class="select-wrap">
            <select id="f-cat" class="field">
              <option value="" ${d.category ? '' : 'selected'}>Välj</option>
              ${catOptions.map((c) => `<option value="${esc(c)}" ${c === d.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}
              <option value="__new__">Ny kategori …</option>
            </select>
            ${ui('chevron-down', 22)}
          </div>
        </div>
        <div class="stack">
          <label class="lbl" for="f-serv">Portioner</label>
          <input id="f-serv" class="field" type="text" value="${esc(d.servings)}" placeholder="T.ex. 4" autocomplete="off">
        </div>
      </div>

      <p class="new-cat-note" id="new-cat-note" ${d.category && !cats.includes(d.category) ? '' : 'hidden'}>${ui('info', 18).replace('class="ic"', 'class="ic" style="display:inline;vertical-align:-3px"')} <span>Kategorin är ny och skapas när du sparar.</span></p>
      <div id="warn-area"></div>

      <div class="stack" id="ing-area"></div>
      <div class="stack" id="step-area"></div>

      <div class="stack">
        <label class="lbl" for="f-notes">Anteckningar (valfritt)</label>
        <textarea id="f-notes" class="field" rows="2" placeholder="T.ex. Från moster Karin. Gott med vaniljsås.">${esc(d.notes)}</textarea>
      </div>

      <button class="btn btn-primary" data-act="save" style="margin-top:6px">${ui('check', 30)}Spara receptet</button>
    </div>`;

  renderPhotoArea();
  renderRows('ing');
  renderRows('step');
  updateWarnings();
  autoGrowAll();

  const title = $('#f-title');
  title.addEventListener('input', () => { d.title = title.value; d.dirty = true; title.classList.remove('need'); markField(title); updateWarnings(); });
  markField(title);
  const serv = $('#f-serv');
  serv.addEventListener('input', () => { d.servings = serv.value; d.dirty = true; markField(serv); updateWarnings(); });
  markField(serv);
  const notes = $('#f-notes');
  notes.addEventListener('input', () => { d.notes = notes.value; d.dirty = true; autoGrow(notes); updateWarnings(); });
  const cat = $('#f-cat');
  cat.addEventListener('change', async () => {
    if (cat.value === '__new__') {
      const name = await promptDialog({ title: 'Ny kategori', label: 'Vad ska kategorin heta?', ok: 'Skapa' });
      if (name) {
        const nice = name.charAt(0).toLocaleUpperCase('sv') + name.slice(1);
        d.category = nice;
        d.categoryIcon = '';
        d.dirty = true;
        if (![...cat.options].some((o) => o.value === nice)) {
          const o = new Option(nice, nice);
          cat.insertBefore(o, cat.options[cat.options.length - 1]);
        }
      }
      cat.value = d.category || '';
    } else {
      d.category = cat.value;
      d.dirty = true;
    }
    $('#new-cat-note').hidden = !d.category || cats.includes(d.category);
  });
}

function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url; } }

function markField(el) { el.classList.toggle('warn', hasUnclear(el.value)); }

function renderPhotoArea() {
  const area = $('#photo-area');
  if (!area || !draft) return;
  const p = draft.photos || [];
  if (!p.length) {
    area.innerHTML = `<button class="btn btn-dashed" data-act="add-photo">${ui('camera')}Lägg till ett foto (valfritt)</button>`;
    return;
  }
  area.innerHTML = `
    <button class="thumb-btn" data-act="show-draft-photos" aria-label="Visa fotot stort"><img class="thumb" src="${blobUrl(p[0])}" alt=""></button>
    <div class="photo-actions">
      <button class="btn" data-act="show-draft-photos">${ui('image', 22)}${p.length > 1 ? `Visa fotona (${p.length})` : 'Visa fotot stort'}</button>
      ${draft.fromPhoto
        ? (p.length < MAX_PAGES ? `<button class="btn" data-act="add-page">${ui('camera', 22)}Lägg till en sida</button>` : '')
        : `<button class="btn" data-act="add-photo">${ui('camera', 22)}Lägg till foto</button>`}
    </div>`;
}

function renderRows(kind) {
  const isIng = kind === 'ing';
  const area = $(isIng ? '#ing-area' : '#step-area');
  const list = isIng ? draft.ingredients : draft.steps;
  const rows = list.map((v, i) => `
    <div class="row-edit">
      ${isIng ? '' : `<span class="num">${i + 1}</span>`}
      ${isIng
        ? `<input class="field" type="text" value="${esc(v)}" data-row="${kind}" data-i="${i}" aria-label="Ingrediens ${i + 1}" autocomplete="off">`
        : `<textarea class="field" rows="1" data-row="${kind}" data-i="${i}" aria-label="Steg ${i + 1}">${esc(v)}</textarea>`}
      <button class="row-del" data-act="del-row" data-kind="${kind}" data-i="${i}" aria-label="Ta bort ${isIng ? 'ingrediensen' : 'steget'}">${ui('x', 22)}</button>
    </div>`).join('');
  area.innerHTML = `
    <h2>${isIng ? 'Ingredienser' : 'Gör så här'}</h2>
    ${rows}
    <div class="row-edit row-new">
      ${isIng ? '' : `<span class="num outline">${list.length + 1}</span>`}
      ${isIng
        ? `<input class="field" type="text" id="new-${kind}" placeholder="Skriv en ingrediens" aria-label="Ny ingrediens" autocomplete="off" enterkeyhint="enter">`
        : `<textarea class="field" rows="1" id="new-${kind}" placeholder="${list.length ? 'Skriv nästa steg' : 'Skriv första steget'}" aria-label="Nytt steg"></textarea>`}
      <button class="row-add" data-act="add-row" data-kind="${kind}" aria-label="Lägg till ${isIng ? 'ingrediens' : 'steg'}">${ui('plus', 30)}</button>
    </div>
    ${list.length ? '' : `<p class="small muted" style="margin:0">Skriv och tryck på plus. Då kommer en ny tom rad under.</p>`}`;

  $$('[data-row]', area).forEach((el) => {
    markField(el);
    el.addEventListener('input', () => {
      list[+el.dataset.i] = el.value;
      draft.dirty = true;
      markField(el);
      if (el.tagName === 'TEXTAREA') autoGrow(el);
      updateWarnings();
    });
  });
  const nw = $(`#new-${kind}`);
  nw.addEventListener('input', () => { draft.dirty = true; if (nw.tagName === 'TEXTAREA') autoGrow(nw); });
  nw.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addRow(kind); }
  });
  autoGrowAll(area);
}

function addRow(kind) {
  const nw = $(`#new-${kind}`);
  const v = nw.value.trim();
  if (!v) { nw.focus(); return; }
  (kind === 'ing' ? draft.ingredients : draft.steps).push(v);
  draft.dirty = true;
  renderRows(kind);
  updateWarnings();
  $(`#new-${kind}`).focus();
}

function commitPendingRows() {
  for (const kind of ['ing', 'step']) {
    const nw = $(`#new-${kind}`);
    const v = nw && nw.value.trim();
    if (v) (kind === 'ing' ? draft.ingredients : draft.steps).push(v);
  }
}

function updateWarnings() {
  const area = $('#warn-area');
  if (!area || !draft) return;
  const all = [draft.title, draft.servings, draft.notes, ...draft.ingredients, ...draft.steps];
  const n = all.filter(hasUnclear).length;
  area.innerHTML = n ? `<div class="warn-box">${ui('circle-alert', 24)}<span><strong>Kolla den röda ${n === 1 ? 'raden' : 'raderna'}.</strong> ${n === 1 ? 'Något' : 'Några ord'} gick inte att läsa. Titta på lappen och skriv in det rätta.</span></div>` : '';
}

function autoGrow(el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 4 + 'px'; }
function autoGrowAll(root = document) { $$('textarea.field', root).forEach(autoGrow); }

async function saveDraft() {
  commitPendingRows();
  const d = draft;
  d.title = d.title.trim();
  if (!d.title) {
    const t = $('#f-title');
    t.classList.add('need');
    t.focus();
    t.scrollIntoView({ block: 'center' });
    toast('Skriv ett namn på receptet först');
    return;
  }
  const category = (d.category || '').trim() || 'Övrigt';
  if (!settings.catIcons[category]) {
    settings.catIcons[category] = d.categoryIcon && CAT_ICONS[d.categoryIcon] ? d.categoryIcon : guessIcon(category);
    saveSettings();
  }
  const now = Date.now();
  const existing = d.id ? recipeById(d.id) : null;
  const r = {
    id: d.id || uid(),
    title: d.title,
    category,
    servings: (d.servings || '').trim(),
    ingredients: d.ingredients.map((s) => s.trim()).filter(Boolean),
    steps: d.steps.map((s) => s.trim()).filter(Boolean),
    notes: (d.notes || '').trim(),
    photos: d.photos || [],
    source: d.source || '',
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };
  if (joined()) Object.assign(r, { ownerId: me().id, ownerName: me().name, photoPaths: r.photos.map((b) => pathOf.get(b) || ''), pending: true });
  try {
    await dbPut(r);
  } catch (e) {
    return infoDialog('Receptet kunde inte sparas', 'Telefonen kan ha fullt minne. Försök igen.');
  }
  await loadRecipes();
  draft = null;
  toast('Receptet är sparat');
  go(`#/recept/${encodeURIComponent(r.id)}`, true);
  sync();
}

function guessIcon(category) {
  const c = norm(category);
  const table = [
    [/bak|bulle|bröd|limpa|kaka|kakor|småkak/, 'croissant'], [/tårt/, 'cake'], [/efterr|dessert|pudding|paj/, 'dessert'],
    [/glass/, 'ice-cream-cone'], [/sopp/, 'soup'], [/sallad/, 'salad'], [/fisk|lax|sill/, 'fish'], [/skaldjur|räk/, 'shrimp'],
    [/kött|biff|fläsk|nöt/, 'beef'], [/kyckling|fågel/, 'drumstick'], [/middag|gryta|varmrätt|lunch/, 'cooking-pot'],
    [/frukost|ägg/, 'egg'], [/dryck|saft/, 'cup-soda'], [/kaffe/, 'coffee'], [/jul/, 'tree-pine'], [/godis|konfekt/, 'candy'],
    [/grönsak|vegetar|veg/, 'leafy-green'], [/pizza/, 'pizza'], [/sylt|marmelad|inläg/, 'cherry'], [/smörgås|macka/, 'sandwich'],
  ];
  for (const [re, icon] of table) if (re.test(c)) return icon;
  return DEFAULT_ICON;
}

async function leaveEditor(target) {
  if (draft && draft.dirty) {
    const ok = await confirmDialog({
      title: 'Sluta utan att spara?',
      text: 'Det du har skrivit eller fotat försvinner.',
      no: 'Nej, fortsätt skriva', yes: 'Ja, sluta', danger: true, icon: 'x',
    });
    if (!ok) return;
  }
  draft = null;
  go(target, true);
}

/* ================= Inställningar ================= */
function renderSettings() {
  const cats = categories();
  const lastBackup = settings.lastBackup ? new Date(settings.lastBackup).toLocaleDateString('sv-SE', { day: 'numeric', month: 'long', year: 'numeric' }) : null;
  app().innerHTML = `
    <div class="page">
      <a class="back-link" href="#/">${ui('chevron-left', 26)}Tillbaka</a>
      <h1>Inställningar</h1>

      <section class="section">
        <h2>Textstorlek</h2>
        <div class="seg" role="group" aria-label="Textstorlek">
          ${[['normal', 'Normal'], ['stor', 'Stor'], ['extra', 'Extra stor']].map(([v, l]) =>
            `<button data-act="text-size" data-v="${v}" aria-pressed="${settings.textSize === v}">${l}</button>`).join('')}
        </div>
      </section>

      ${familySection()}

      <section class="section">
        <h2>Kategorier</h2>
        ${cats.length ? `<p class="lead small">Tryck på en kategori för att byta namn, byta ikon eller slå ihop den med en annan.</p>
        <div class="list">${cats.map((c) => `
          <button class="list-item" data-act="cat-menu" data-cat="${esc(c.name)}">
            <span class="cat-badge">${catIcon(c.icon, 26)}</span>
            <span class="grow"><span class="title">${esc(c.name)}</span><span class="sub">${c.count} recept</span></span>
            ${ui('chevron-right', 24)}
          </button>`).join('')}</div>`
        : `<p class="lead small">Kategorierna skapas automatiskt när du sparar recept.</p>`}
      </section>

      <section class="section">
        <h2>Säkerhetskopia</h2>
        <p class="lead small">${joined() ? 'Recepten sparas på familjens server. Du kan också spara en egen kopia i telefonen, t.ex. i Filer eller iCloud Drive.' : 'Recepten finns bara i den här telefonen. Spara en kopia ibland, t.ex. i Filer eller iCloud Drive.'}${lastBackup ? ` Senaste kopian: ${esc(lastBackup)}.` : ' Ingen kopia sparad än.'}</p>
        <button class="btn" data-act="backup">${ui('download')}Spara säkerhetskopia</button>
        <button class="btn" data-act="restore">${ui('upload')}Läs in säkerhetskopia</button>
      </section>

      <section class="section">
        <h2>Om appen</h2>
        <p class="small muted" style="margin:0">Receptbibeln ${APP_VERSION}${settings.model ? ` · ${esc(settings.model)}` : ''}<br>
        ${recipes.length} recept${joined() ? ' i familjen' : ' sparade i telefonen'}.<br>
        Ikoner: Lucide (ISC-licens). Typsnitt: Atkinson Hyperlegible (OFL).</p>
      </section>
    </div>`;
}

function familySection() {
  if (!joined()) return '';
  const waiting = recipes.filter(needsPush).length + (settings.pendingDeletes || []).length;
  return `<section class="section">
        <h2>Familjen</h2>
        <p class="lead small">Alla som har inbjudningskoden ser samma recept, och alla kan lägga till, ändra och ta bort recept.</p>
        <button class="btn" data-act="invite">${ui('user-plus')}Bjud in någon</button>
        <p class="small muted sync-status">${waiting
          ? `${ui('cloud-off', 20)} ${waiting} ${waiting === 1 ? 'ändring väntar' : 'ändringar väntar'} på att skickas. Det sker av sig självt när telefonen har internet.`
          : `${ui('cloud-check', 20)} Allt är sparat på familjens server.`}</p>
      </section>`;
}

async function catMenu(name) {
  const choice = await sheet(name, [
    { label: 'Byt namn', icon: 'pencil', value: 'rename' },
    { label: 'Byt ikon', icon: 'image', value: 'icon' },
    { label: 'Slå ihop med en annan kategori', icon: 'refresh-cw', value: 'merge' },
  ]);
  if (choice === 'rename') {
    const nn = await promptDialog({ title: 'Byt namn på kategorin', label: 'Nytt namn', value: name });
    if (nn && nn !== name) await moveCategory(name, nn);
  }
  if (choice === 'icon') {
    const icon = await iconPicker(settings.catIcons[name] || DEFAULT_ICON);
    if (icon) {
      if (joined()) {
        try { await applyFamily(await apiJson('/api/category', { method: 'POST', json: { from: name, icon } })); } catch (e) {
          return infoDialog(e.title || 'Något gick fel', e.text || '');
        }
      }
      settings.catIcons[name] = icon; saveSettings(); toast('Ikonen är bytt');
    }
  }
  if (choice === 'merge') {
    const others = categories().filter((c) => c.name !== name);
    if (!others.length) return infoDialog('Det finns ingen annan kategori', 'Skapa fler kategorier först.');
    const target = await sheet(`Flytta alla recept från ${name} till …`, others.map((c) => ({ label: `${c.name} (${c.count})`, value: c.name })));
    if (target) {
      const ok = await confirmDialog({ title: `Slå ihop ${name} med ${target}?`, text: `Alla recept i ${name} flyttas till ${target}.`, no: 'Avbryt', yes: 'Ja, slå ihop' });
      if (ok) await moveCategory(name, target);
    }
  }
  renderSettings();
}

async function moveCategory(from, to) {
  if (joined()) {
    try {
      await applyFamily(await apiJson('/api/category', { method: 'POST', json: { from, to } }));
    } catch (e) {
      return infoDialog(e.title || 'Något gick fel', e.text || '');
    }
  }
  // Recept som inte har skickats än (eller utan familj: alla) ändras i telefonen.
  for (const r of recipes.filter((x) => ((x.category || '').trim() || 'Övrigt') === from && (!joined() || needsPush(x)))) {
    r.category = to;
    r.updatedAt = Date.now();
    await dbPut(r);
  }
  if (!settings.catIcons[to]) settings.catIcons[to] = settings.catIcons[from] || DEFAULT_ICON;
  delete settings.catIcons[from];
  saveSettings();
  await loadRecipes();
  toast('Klart');
}

/* ================= Säkerhetskopia ================= */
async function makeBackup() {
  try {
    const out = { app: 'Receptbibeln', version: 1, exportedAt: new Date().toISOString(), catIcons: settings.catIcons, recipes: [] };
    for (const r of recipes) {
      const photos = [];
      for (const p of r.photos || []) photos.push(await blobToBase64(p));
      out.recipes.push({ ...r, photos });
    }
    const date = new Date().toISOString().slice(0, 10);
    const name = `receptbibeln-${date}.json`;
    const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
    const file = new File([blob], name, { type: 'application/json' });
    let saved = false;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Receptbibeln – säkerhetskopia' });
        saved = true;
      } catch (e) {
        if (e.name === 'AbortError') return;
      }
    }
    if (!saved) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    }
    settings.lastBackup = Date.now();
    saveSettings();
    toast('Säkerhetskopian är klar');
    route();
  } catch (e) {
    infoDialog('Säkerhetskopian misslyckades', String(e.message || e));
  }
}

async function restoreBackup(file) {
  if (!file) return;
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) {
    return infoDialog('Filen gick inte att läsa', 'Välj en säkerhetskopia från Receptbibeln (.json).');
  }
  if (!data || data.app !== 'Receptbibeln' || !Array.isArray(data.recipes)) {
    return infoDialog('Fel sorts fil', 'Det här är ingen säkerhetskopia från Receptbibeln.');
  }
  const ok = await confirmDialog({
    title: `Läsa in ${data.recipes.length} recept?`,
    text: 'Recept som redan finns i telefonen ersätts med versionen i kopian. Andra recept påverkas inte.',
    no: 'Avbryt', yes: 'Ja, läs in',
  });
  if (!ok) return;
  for (const r of data.recipes) {
    const photos = [];
    for (const p of r.photos || []) photos.push(await base64ToBlob(p));
    const rec = { ...r, photos };
    if (joined() && isMine(rec)) { rec.pending = true; rec.photoPaths = []; }
    await dbPut(rec);
  }
  settings.catIcons = { ...(data.catIcons || {}), ...settings.catIcons };
  saveSettings();
  await loadRecipes();
  toast(`${data.recipes.length} recept inlästa`);
  route();
  sync();
}

/* ================= Händelser ================= */
const actions = {
  camera: () => { draft = null; collecting = []; $('#camera-input').click(); },
  album: () => { draft = null; collecting = []; $('#album-input').click(); },
  link: async () => { const url = await linkDialog(); if (url) { draft = null; readLink(url); } },
  text: async () => { const t = await textDialog(); if (t) { draft = null; readText(t); } },
  'more-ways': moreWays,
  'clear-search': () => { homeQuery = ''; const i = $('#search'); i.value = ''; i.dispatchEvent(new Event('input')); i.focus(); },
  'recipe-menu': recipeMenu,
  'show-photos': async () => {
    const r = recipeById(app().dataset.recipe);
    if (!r) return;
    try { photoViewer(await ensurePhotos(r)); } catch (e) { infoDialog(e.title || 'Fotot gick inte att hämta', e.text || 'Försök igen när telefonen har internet.'); }
  },
  join: joinFamily,
  invite: shareInvite,
  'show-draft-photos': () => draft && photoViewer(draft.photos),
  'add-page': async () => {
    const v = await sheet('Lägg till en sida', [
      { label: 'Fota sidan', icon: 'camera', value: 'camera' },
      { label: 'Välj från album', icon: 'images', value: 'album' },
    ], '<p class="small muted" style="margin:0">Hela receptet läses om med alla sidor.</p>');
    if (!v) return;
    pendingPhotoMode = 'page';
    $(v === 'camera' ? '#camera-input' : '#album-input').click();
  },
  'add-photo': async () => {
    const v = await sheet('Lägg till foto', [
      { label: 'Ta ett foto', icon: 'camera', value: 'camera' },
      { label: 'Välj från album', icon: 'images', value: 'album' },
    ]);
    if (!v) return;
    pendingPhotoMode = 'attach';
    $(v === 'camera' ? '#camera-input' : '#album-input').click();
  },
  'add-row': (el) => addRow(el.dataset.kind),
  'del-row': (el) => {
    const list = el.dataset.kind === 'ing' ? draft.ingredients : draft.steps;
    list.splice(+el.dataset.i, 1);
    draft.dirty = true;
    renderRows(el.dataset.kind);
    updateWarnings();
  },
  save: saveDraft,
  'leave-editor': (el) => leaveEditor(el.dataset.back),
  'text-size': (el) => { settings.textSize = el.dataset.v; saveSettings(); applyTextSize(); renderSettings(); },
  'cat-menu': (el) => catMenu(el.dataset.cat),
  'reset-used': () => {
    const id = app().dataset.recipe;
    setUsed(id, []);
    $$('.ing-item.used').forEach((li) => { li.classList.remove('used'); li.setAttribute('aria-pressed', 'false'); });
  },
  backup: makeBackup,
  'snooze-backup': () => { settings.backupReminderSnoozed = Date.now(); saveSettings(); renderHome(); },
  restore: () => $('#backup-input').click(),
};

let pendingPhotoMode = null; // null = nytt recept, 'more' = fler sidor innan läsning, 'page' = fler sidor efter läsning, 'attach' = bara bifoga

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || !actions[el.dataset.act]) return;
  e.preventDefault();
  actions[el.dataset.act](el, e);
});

async function onPhotoPicked(input) {
  const files = [...(input.files || [])];
  input.value = '';
  const mode = pendingPhotoMode;
  pendingPhotoMode = null;
  if (!files.length) {
    if (mode === 'more' && collecting.length) collectPages([]); // tillbaka till frågan om fler sidor
    return;
  }
  const room = mode === 'more' ? MAX_PAGES - collecting.length
    : (mode === 'page' || mode === 'attach') && draft ? MAX_PAGES - draft.photos.length : MAX_PAGES;
  if (files.length > room) toast(`Högst ${MAX_PAGES} bilder i ett recept`);
  const photos = await shrinkAll(files.slice(0, Math.max(room, 0)));
  if (!photos.length) return;
  if (mode === 'attach' && draft) {
    draft.photos = [...draft.photos, ...photos];
    draft.dirty = true;
    renderPhotoArea();
    return;
  }
  if (mode === 'page' && draft) return readPhotos([...draft.photos, ...photos], { keepDraft: true });
  if (mode !== 'more') collecting = [];
  await collectPages(photos);
}
$('#camera-input').addEventListener('change', (e) => onPhotoPicked(e.target));
$('#album-input').addEventListener('change', (e) => onPhotoPicked(e.target));
$('#backup-input').addEventListener('change', async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  await restoreBackup(f);
});

window.addEventListener('hashchange', () => {
  dropOldKey();
  takeInviteFromLink();
  route();
});

/* Hämta det de andra har lagt in när appen öppnas igen eller får internet. */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - (settings.lastSync || 0) > 20000) sync();
});
window.addEventListener('online', () => sync());

/* ================= Start ================= */
/* Äldre versioner hade en egen nyckel till Gemini i telefonen. Nu ligger nyckeln på servern.
   Ta bort den gamla nyckeln, och låt inte en gammal inställningslänk (#nyckel=…) ligga kvar i adressen. */
function dropOldKey() {
  if ('apiKey' in settings) { delete settings.apiKey; settings.model = ''; saveSettings(); }
  if (/^#nyckel=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search + '#/');
}

async function start() {
  applyTextSize();
  dropOldKey();
  takeInviteFromLink();
  try {
    await loadRecipes();
  } catch (e) {
    app().innerHTML = `<div class="page"><h1>Något gick fel</h1><p class="lead">Recepten kunde inte öppnas. Starta om appen. (${esc(e.message || e)})</p></div>`;
    return;
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  route();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // updateViaCache: 'none' – leta alltid efter en ny version på servern, aldrig i webbläsarens sparade kopia.
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    }).catch(() => {});
  }
  sync();
}
start();
