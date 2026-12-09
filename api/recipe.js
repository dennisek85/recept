/* Spara eller ta bort ett recept. Bara den som lagt in receptet får ändra det. */
import { handler, send, jsonBody, requireMember, updateDoc, cleanRecipe, deletePhotos, publicDoc, HttpError, ID_RE } from '../server/lib.js';

export default handler(['POST'], async (req, res) => {
  const me = requireMember(req);
  const body = await jsonBody(req);
  let removedPhotos = [];

  if (body.delete) {
    const id = String(body.id || '');
    if (!ID_RE.test(id)) throw new HttpError(400, 'bad-recipe');
    const { doc, etag } = await updateDoc((doc) => {
      const old = doc.recipes[id];
      if (!old) return;
      if (old.ownerId !== me.id) throw new HttpError(403, 'not-owner', `Bara ${old.ownerName} kan ta bort receptet`);
      removedPhotos = old.photoPaths || [];
      delete doc.recipes[id];
    });
    await deletePhotos(removedPhotos);
    return send(res, 200, publicDoc(doc, etag));
  }

  const r = cleanRecipe(body.recipe);
  const icon = String(body.categoryIcon || '').slice(0, 40);
  const { doc, etag } = await updateDoc((doc) => {
    const old = doc.recipes[r.id];
    if (old && old.ownerId !== me.id) throw new HttpError(403, 'not-owner', `Bara ${old.ownerName} kan ändra receptet`);
    const oldPaths = old ? old.photoPaths || [] : [];
    // Nya foton måste ligga i ens egen mapp (laddas upp med /api/photo).
    r.photoPaths = r.photoPaths.filter((p) => oldPaths.includes(p) || p.startsWith(`photos/${me.id}/`));
    removedPhotos = oldPaths.filter((p) => !r.photoPaths.includes(p));
    if (old) r.createdAt = old.createdAt;
    doc.recipes[r.id] = { ...r, ownerId: me.id, ownerName: me.name, updatedAt: Date.now() };
    doc.catIcons ||= {};
    if (icon && /^[a-z0-9-]+$/.test(icon) && !doc.catIcons[r.category]) doc.catIcons[r.category] = icon;
  });
  await deletePhotos(removedPhotos);
  send(res, 200, publicDoc(doc, etag));
});
