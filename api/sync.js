/* Hämtar alla familjens recept. ?etag=… ger { unchanged: true } om inget har ändrats sedan sist. */
import { handler, send, requireMember, readDoc, publicDoc } from '../server/lib.js';

export default handler(['GET'], async (req, res) => {
  requireMember(req);
  const known = new URL(req.url, 'http://x').searchParams.get('etag') || '';
  const r = await readDoc(known || undefined);
  if (r.unchanged) return send(res, 200, { unchanged: true, etag: r.etag });
  send(res, 200, publicDoc(r.doc, r.etag));
});
