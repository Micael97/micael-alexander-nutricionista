/**
 * Armazenamento local em IndexedDB para conteúdo rico (HTML formatado, checklist, estilo de papel)
 * e desenhos/escrita à mão com Caneta S-Pen das notas do Caderno.
 *
 * Mantém o Firestore enxuto (título + resumo em texto puro sincronizados entre PC/celular)
 * enquanto preserva formatação completa e tinta S-Pen de alta resolução no dispositivo.
 */

const DB_NAME = 'man_rich_notes_v1';
const DB_VERSION = 1;
const STORE_NOTES = 'notes';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NOTES)) {
        db.createObjectStore(STORE_NOTES, { keyPath: 'noteId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Erro ao abrir IndexedDB de notas ricas.'));
  });
  return dbPromise;
}

export async function saveRichNote(noteId, data, ownerUid = '') {
  if (!noteId) return;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NOTES, 'readwrite');
      tx.objectStore(STORE_NOTES).put({
        noteId: String(noteId),
        ownerUid: String(ownerUid || ''),
        htmlContent: String(data?.htmlContent || ''),
        inkStrokes: Array.isArray(data?.inkStrokes) ? data.inkStrokes : [],
        inkDataUrl: String(data?.inkDataUrl || ''),
        paperStyle: data?.paperStyle || 'ruled',
        canvasWidth: Number(data?.canvasWidth) || 0,
        canvasHeight: Number(data?.canvasHeight) || 0,
        updatedAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn('[richNoteStorage] Aviso ao salvar nota rica:', err?.message || err);
  }
}

export async function loadRichNote(noteId, ownerUid = '', allowLegacyUnowned = false) {
  if (!noteId) return null;
  try {
    const db = await openDb();
    const record = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NOTES, 'readonly');
      const req = tx.objectStore(STORE_NOTES).get(String(noteId));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    if (!record) return null;
    if (ownerUid) {
      if (record.ownerUid && record.ownerUid !== ownerUid) return null;
      if (!record.ownerUid && !allowLegacyUnowned) return null;
    }
    return record;
  } catch {
    return null;
  }
}

export async function deleteRichNote(noteId) {
  if (!noteId) return;
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NOTES, 'readwrite');
      tx.objectStore(STORE_NOTES).delete(String(noteId));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignora
  }
}

/**
 * Retorna um mapa leve { [noteId]: { hasInk, hasRichHtml, inkDataUrl, photoCount, firstPhotoUrl } } filtrado pelo UID autenticado.
 */
export async function listRichNoteMeta(ownerUid = '', allowLegacyUnowned = false) {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NOTES, 'readonly');
      const req = tx.objectStore(STORE_NOTES).getAll();
      req.onsuccess = () => {
        const out = {};
        for (const item of req.result || []) {
          if (!item?.noteId) continue;
          if (ownerUid) {
            if (item.ownerUid && item.ownerUid !== ownerUid) continue;
            if (!item.ownerUid && !allowLegacyUnowned) continue;
          }
          const html = String(item.htmlContent || '');
          const hasInk = (Array.isArray(item.inkStrokes) && item.inkStrokes.length > 0) || Boolean(item.inkDataUrl);
          const hasRichHtml = html.trim().length > 0;
          const imgMatches = html.match(/<img[^>]+src=["'](data:image\/[^"']+)["']/gi) || [];
          let firstPhotoUrl = '';
          if (imgMatches.length > 0) {
            const m = imgMatches[0].match(/src=["'](data:image\/[^"']+)["']/i);
            firstPhotoUrl = m?.[1] || '';
          }
          out[item.noteId] = {
            hasInk,
            hasRichHtml,
            inkDataUrl: hasInk ? item.inkDataUrl || '' : '',
            photoCount: imgMatches.length,
            firstPhotoUrl,
          };
        }
        resolve(out);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return {};
  }
}
