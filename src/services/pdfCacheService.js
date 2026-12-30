/**
 * Cache local de PDFs em IndexedDB + cache do catálogo da pasta do Drive.
 *
 * Objetivo:
 * - Exibir a Biblioteca imediatamente ao abrir o app (PC ou celular) sem travar em tela de login do Drive.
 * - Reabrir livros já acessados instantaneamente (inclusive offline ou após expirar a janela de 1h do OAuth),
 *   sem precisar reconectar o Google Drive toda vez que abre o app.
 * - Política de segurança: NUNCA armazena tokens OAuth — apenas binários de PDFs já abertos e metadados públicos do catálogo.
 */

const DB_NAME = 'man_pdf_cache_v1';
const DB_VERSION = 1;
const STORE_NAME = 'pdfs';
const MAX_CACHED_DOCS = 6;
const CATALOG_STORAGE_KEY = 'man_drive_catalog_v1';

let dbPromise = null;

function openCacheDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'fileId' });
            store.createIndex('accessedAt', 'accessedAt', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return dbPromise;
}

/**
 * Busca os bytes de um PDF no cache local IndexedDB.
 * Se encontrado, atualiza `accessedAt` (LRU) e retorna Uint8Array.
 * @param {string} fileId
 * @param {string} [expectedModifiedTime]
 * @returns {Promise<Uint8Array | null>}
 */
export async function getCachedPdfBytes(fileId, expectedModifiedTime = '') {
  if (!fileId) return null;
  const db = await openCacheDb();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(fileId);

      req.onsuccess = () => {
        const record = req.result;
        if (!record || !record.buffer) {
          resolve(null);
          return;
        }

        // Se o arquivo no Drive foi modificado depois do cache, invalida
        if (expectedModifiedTime && record.modifiedTime && record.modifiedTime !== expectedModifiedTime) {
          store.delete(fileId);
          resolve(null);
          return;
        }

        record.accessedAt = Date.now();
        try {
          store.put(record);
        } catch {
          // ignora erro ao atualizar timestamp
        }
        resolve(new Uint8Array(record.buffer));
      };

      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Salva os bytes de um PDF no cache local IndexedDB com limite LRU de documentos.
 */
export async function saveCachedPdfBytes(fileMeta, uint8Bytes) {
  if (!fileMeta?.id || !uint8Bytes?.byteLength) return;
  const db = await openCacheDb();
  if (!db) return;

  // Copia um ArrayBuffer limpo para armazenar no IndexedDB
  const buffer = uint8Bytes.buffer.slice(
    uint8Bytes.byteOffset,
    uint8Bytes.byteOffset + uint8Bytes.byteLength
  );

  await new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      store.put({
        fileId: fileMeta.id,
        name: fileMeta.name || 'Documento.pdf',
        modifiedTime: fileMeta.modifiedTime || '',
        size: uint8Bytes.byteLength,
        accessedAt: Date.now(),
        buffer,
      });

      // Remove excedentes mais antigos (LRU)
      const allReq = store.getAllKeys();
      allReq.onsuccess = () => {
        const keys = allReq.result || [];
        if (keys.length <= MAX_CACHED_DOCS) return;

        const cursorReq = store.index('accessedAt').openCursor();
        let toRemove = keys.length - MAX_CACHED_DOCS;
        cursorReq.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (!cursor || toRemove <= 0) return;
          if (cursor.value.fileId !== fileMeta.id) {
            cursor.delete();
            toRemove -= 1;
          }
          cursor.continue();
        };
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Retorna o Set de `fileId`s atualmente salvos em cache offline no dispositivo.
 * @returns {Promise<Set<string>>}
 */
export async function listCachedPdfIds() {
  const db = await openCacheDb();
  if (!db) return new Set();

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAllKeys();
      req.onsuccess = () => resolve(new Set(req.result || []));
      req.onerror = () => resolve(new Set());
    } catch {
      resolve(new Set());
    }
  });
}

/**
 * Limpa o cache de PDFs locais (ex.: ao sair da conta).
 */
export async function clearCachedPdfs() {
  const db = await openCacheDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// ============================================================================
// Cache de metadados do catálogo da pasta do Drive (apenas lista de arquivos)
// ============================================================================

export function loadCachedDriveCatalog(folderId) {
  if (!folderId) return [];
  try {
    const raw = window.localStorage.getItem(CATALOG_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (parsed?.folderId === folderId && Array.isArray(parsed.files)) {
      return parsed.files;
    }
    return [];
  } catch {
    return [];
  }
}

export function saveCachedDriveCatalog(folderId, files) {
  if (!folderId || !Array.isArray(files)) return;
  try {
    window.localStorage.setItem(
      CATALOG_STORAGE_KEY,
      JSON.stringify({
        folderId,
        savedAt: Date.now(),
        files: files.map((f) => ({
          id: f.id,
          name: f.name,
          size: f.size || 0,
          modifiedTime: f.modifiedTime || '',
          webViewLink: f.webViewLink || '',
          source: 'drive',
        })),
      })
    );
  } catch {
    // ignora erro de quota
  }
}

export function clearCachedDriveCatalog() {
  try {
    window.localStorage.removeItem(CATALOG_STORAGE_KEY);
  } catch {
    // ignora
  }
}
