/* Gå med i familjen med inbjudningskoden. Koden räcker: alla som har den delar på samma medlem ("Familjen"),
   så alla kan se, ändra och ta bort alla recept, även från en ny telefon. */
import { handler, send, jsonBody, HttpError, safeEqual, readDoc, updateDoc, makeToken, publicDoc, FAMILY } from '../server/lib.js';

export default handler(['POST'], async (req, res) => {
  const { code } = await jsonBody(req);
  const invite = process.env.INVITE_CODE;
  if (!invite) throw new HttpError(503, 'not-configured', 'Servern saknar INVITE_CODE');
  if (!code || !safeEqual(String(code).trim().toLowerCase(), invite.trim().toLowerCase())) {
    await new Promise((r) => setTimeout(r, 1000)); // gör det långsamt att gissa koder
    throw new HttpError(403, 'bad-invite', 'Inbjudan gäller inte');
  }
  // Skriv bara första gången, så att det går fort att gå med sedan.
  let { doc, etag } = await readDoc();
  if (!doc.members || !doc.members[FAMILY.id]) {
    ({ doc, etag } = await updateDoc((d) => {
      d.members ||= {};
      d.members[FAMILY.id] ||= { name: FAMILY.name, joinedAt: Date.now() };
    }));
  }
  send(res, 200, { token: makeToken(FAMILY), member: { ...FAMILY }, family: publicDoc(doc, etag) });
});
