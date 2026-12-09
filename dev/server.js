/* Lokal testserver: statiska filer + api/ som på Vercel, men med lagring i en mapp på disken.
   Kör: LOCAL_STORE_DIR=/tmp/recept-data INVITE_CODE=test APP_SECRET=test GEMINI_API_KEY=… npm run dev */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT || 8765);
process.env.LOCAL_STORE_DIR ||= path.join(root, '.local-data');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.txt': 'text/plain' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const m = /^\/api\/([a-z]+)$/.exec(url.pathname);
    if (m) {
      const mod = await import(pathToFileURL(path.join(root, 'api', `${m[1]}.js`)).href);
      return await mod.default(req, res);
    }
    let file = path.join(root, decodeURIComponent(url.pathname));
    if (!file.startsWith(root)) throw new Error('nej');
    if (url.pathname.endsWith('/')) file = path.join(file, 'index.html');
    const buf = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  } catch (e) {
    if (!res.headersSent) { res.writeHead(404); res.end('Not found'); }
  }
}).listen(port, () => console.log(`Receptbibeln: http://localhost:${port}/  (data i ${process.env.LOCAL_STORE_DIR})`));
