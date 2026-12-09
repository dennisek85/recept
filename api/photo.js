/* POST: ladda upp ett foto (JPEG). GET ?path=…: hämta ett foto. Bara för familjemedlemmar. */
import { handler, send, rawBody, requireMember, putPhoto, getPhoto, newId, PHOTO_RE, HttpError } from '../server/lib.js';
import { Readable } from 'node:stream';

export default handler(['GET', 'POST'], async (req, res) => {
  const me = requireMember(req);
  if (req.method === 'POST') {
    const buf = await rawBody(req);
    if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) throw new HttpError(400, 'not-jpeg', 'Fotot måste vara en JPEG-bild');
    const pathname = `photos/${me.id}/${newId(12)}.jpg`;
    await putPhoto(pathname, buf);
    return send(res, 200, { path: pathname });
  }
  const p = new URL(req.url, 'http://x').searchParams.get('path') || '';
  if (!PHOTO_RE.test(p)) throw new HttpError(400, 'bad-path');
  const r = await getPhoto(p);
  if (!r) throw new HttpError(404, 'not-found', 'Fotot finns inte');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  if (r.buffer) return res.end(r.buffer);
  Readable.fromWeb(r.stream).pipe(res);
});
