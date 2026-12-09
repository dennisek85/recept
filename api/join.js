/* Gå med i familjen med inbjudningskoden. Samma namn igen (t.ex. ny telefon) ger samma medlem. */
import { handler, send, jsonBody, HttpError, safeEqual, updateDoc, makeToken, newId, publicDoc } from '../server/lib.js';

export default handler(['POST'], async (req, res) => {
  const { code, name } = await jsonBody(req);
  const invite = process.env.INVITE_CODE;
  if (!invite) throw new HttpError(503, 'not-configured', 'Servern saknar INVITE_CODE');
  if (!code || !safeEqual(String(code).trim().toLowerCase(), invite.trim().toLowerCase())) {
    await new Promise((r) => setTimeout(r, 1000)); // gör det långsamt att gissa koder
    throw new HttpError(403, 'bad-invite', 'Inbjudan gäller inte');
  }
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!clean) throw new HttpError(400, 'no-name', 'Skriv ditt namn');
  const key = clean.toLocaleLowerCase('sv');
  const { result: member, doc, etag } = await updateDoc((doc) => {
    doc.members ||= {};
    const found = Object.entries(doc.members).find(([, m]) => m.name.toLocaleLowerCase('sv') === key);
    if (found) return { id: found[0], name: found[1].name, existing: true };
    const id = newId();
    doc.members[id] = { name: clean, joinedAt: Date.now() };
    return { id, name: clean, existing: false };
  });
  send(res, 200, { token: makeToken(member), member, family: publicDoc(doc, etag) });
});
