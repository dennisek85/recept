/* Byt namn på, slå ihop eller byt ikon på en kategori. Gäller hela familjen. */
import { handler, send, jsonBody, requireMember, updateDoc, publicDoc, HttpError } from '../server/lib.js';

export default handler(['POST'], async (req, res) => {
  requireMember(req);
  const { from, to, icon } = await jsonBody(req);
  const src = String(from || '').trim();
  if (!src) throw new HttpError(400, 'bad-category');
  const dst = String(to || '').trim().slice(0, 60);
  const ic = String(icon || '').trim();
  const { doc, etag } = await updateDoc((doc) => {
    doc.catIcons ||= {};
    if (ic && /^[a-z0-9-]{1,40}$/.test(ic)) doc.catIcons[src] = ic;
    if (dst && dst !== src) {
      for (const r of Object.values(doc.recipes)) {
        if ((r.category || 'Övrigt') === src) { r.category = dst; r.updatedAt = Date.now(); }
      }
      if (!doc.catIcons[dst] && doc.catIcons[src]) doc.catIcons[dst] = doc.catIcons[src];
      delete doc.catIcons[src];
    }
  });
  send(res, 200, publicDoc(doc, etag));
});
