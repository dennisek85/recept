/* Läser en receptsida åt appen: POST { url } → { url, title, text, structured, image }.
   Själva tolkningen görs sedan av Gemini (api/gemini.js), precis som för foton. */
import { handler, send, jsonBody, requireMember, HttpError } from '../server/lib.js';
import { fetchRecipePage } from '../server/link.js';

export default handler(['POST'], async (req, res) => {
  requireMember(req);
  const { url } = await jsonBody(req);
  if (!url || String(url).length > 2000) throw new HttpError(400, 'bad-link', 'Klistra in en länk');
  send(res, 200, await fetchRecipePage(url));
});
