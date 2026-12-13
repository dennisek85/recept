/* Receptbibeln – service worker. Sparar appens filer i telefonen så att den startar utan nät.
   Byt CACHE-versionen när appen uppdateras. Recepten ligger i IndexedDB och påverkas inte.

   Appens egna filer hämtas alltid från nätet först (med en kort tidsgräns), så att en uppdatering syns
   direkt när telefonen har nät. Utan nät, eller om nätet är för långsamt, används den sparade kopian. */
const CACHE = 'receptbibeln-v10';
const FILES = [
  './', './index.html', './style.css', './app.js', './icons.js', './manifest.webmanifest',
  './fonts/atkinson-hyperlegible-latin-400-normal.woff2', './fonts/atkinson-hyperlegible-latin-700-normal.woff2',
  './img/icon-192.png', './img/icon-512.png', './img/apple-touch-icon.png',
];
const NETWORK_WAIT_MS = 4000;

self.addEventListener('install', (e) => {
  // cache: 'reload' – hämta från servern, inte webbläsarens egen sparade kopia (den kan vara gammal).
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Typsnitt och bilder ändras nästan aldrig: sparad kopia först. Allt annat: nätet först.
   Anrop till servern (/api/), Gemini och andra sajter går alltid direkt ut på nätet. */
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  const stable = /\/(fonts|img)\//.test(url.pathname);
  e.respondWith(caches.open(CACHE).then(async (cache) => {
    const cached = await cache.match(e.request, { ignoreSearch: true });
    if (stable && cached) return cached;
    const network = fetch(e.request, { cache: 'no-cache' }).then((res) => {
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    });
    if (!cached) return network;
    const slow = new Promise((resolve) => setTimeout(() => resolve(cached), NETWORK_WAIT_MS));
    return Promise.race([network.catch(() => cached), slow]);
  }));
});
