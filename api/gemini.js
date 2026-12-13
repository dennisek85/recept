/* Skickar vidare till Gemini med serverns nyckel, så att ingen nyckel behöver ligga i telefonerna.
   POST { path: "/models/<modell>:generateContent", body } eller GET ?path=/models (lista modeller). */
import { handler, send, jsonBody, requireMember, HttpError } from '../server/lib.js';

const GEMINI_API = process.env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com/v1beta'; // GEMINI_API_URL: bara för tester
const GENERATE = /^\/models\/gemini-[a-z0-9.-]{1,60}:generateContent$/;

export default handler(['GET', 'POST'], async (req, res) => {
  requireMember(req);
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new HttpError(503, 'no-gemini-key', 'Servern saknar nyckel till Gemini');
  let target, init;
  if (req.method === 'GET') {
    target = `${GEMINI_API}/models?pageSize=200`;
    init = { method: 'GET' };
  } else {
    const { path, body } = await jsonBody(req);
    if (!GENERATE.test(String(path))) throw new HttpError(400, 'bad-path');
    target = GEMINI_API + path;
    init = { method: 'POST', body: JSON.stringify(body || {}) };
  }
  const upstream = await fetch(target, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    signal: AbortSignal.timeout(115000),
  }).catch((e) => { throw new HttpError(504, 'gemini-timeout', String(e && e.message)); });
  const text = await upstream.text();
  // Felmeddelanden från Google kan nämna nyckeln; skicka bara vidare status och meddelande.
  let data;
  try { data = JSON.parse(text); } catch (e) { data = { error: { message: text.slice(0, 300) } }; }
  if (!upstream.ok) {
    const msg = (data.error && data.error.message) || '';
    return send(res, upstream.status, { error: { code: 'gemini', message: msg.replace(/AIza[\w-]+|AQ\.[\w-]+/g, '…') } });
  }
  send(res, 200, data);
});
