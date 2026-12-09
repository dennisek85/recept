/* Receptbibeln – service worker. Sparar appens filer i telefonen så att den startar utan nät.
   Byt CACHE-versionen när appen uppdateras. Recepten ligger i IndexedDB och påverkas inte. */
const CACHE = 'receptbibeln-v5';
const FILES = [
  './', './index.html', './style.css', './app.js', './icons.js', './manifest.webmanifest',
  './fonts/atkinson-hyperlegible-latin-400-normal.woff2', './fonts/atkinson-hyperlegible-latin-700-normal.woff2',
  './img/icon-192.png', './img/icon-512.png', './img/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Egna filer: visa sparad version direkt och hämta en ny i bakgrunden (nästa start får uppdateringen).
   Anrop till servern (/api/), Gemini och andra sajter går alltid direkt ut på nätet. */
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.includes('/api/')) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(e.request, { ignoreSearch: true });
      const network = fetch(e.request)
        .then((res) => { if (res.ok) cache.put(e.request, res.clone()); return res; })
        .catch(() => cached);
      return cached || network;
    })
  );
});
