/* Visar om servern är inställd (utan att avslöja några hemligheter). Öppna /api/status i webbläsaren. */
import { handler, send } from '../server/lib.js';

export default handler(['GET'], async (req, res) => {
  const blob = !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);
  send(res, 200, {
    app: 'Receptbibeln',
    ok: blob && !!process.env.GEMINI_API_KEY && !!process.env.INVITE_CODE && !!(process.env.APP_SECRET || process.env.BLOB_READ_WRITE_TOKEN),
    blobStorage: blob,
    geminiKey: !!process.env.GEMINI_API_KEY,
    inviteCode: !!process.env.INVITE_CODE,
    appSecret: !!process.env.APP_SECRET,
  });
});
