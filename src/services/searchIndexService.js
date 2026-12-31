/**
 * Índice de Busca Local em IndexedDB + Indexador de PDFs em Lotes (Etapa 3).
 *
 * Por que IndexedDB?
 * - Evita sobrecarregar o Cloud Firestore com texto bruto de livros de centenas de páginas.
 * - Permite busca instantânea por termos (insensível a acentos e maiúsculas) direto no navegador.
 * - Extrai texto página a página em lotes pequenos com `page.cleanup()` e pausa para a UI
 *   para não estourar a memória RAM no celular.
 */

import { extractBestCoverFromPdfDoc } from '../reader/pdfReader.js';

const INDEX_DB_NAME = 'man_search_index_v1';
const INDEX_DB_VERSION = 1;
const STORE_DOCS = 'docs';
const STORE_PAGES = 'pages';

const PDFJS_VERSION = '4.10.38';
const PDFJS_MODULE_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`;
const PDFJS_WORKER_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;

const BATCH_SIZE = 8;

let indexDbPromise = null;
let pdfjsPromise = null;

async function getPdfJs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(PDFJS_MODULE_URL).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      return lib;
    });
  }
  return pdfjsPromise;
}

function openIndexDb() {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (!indexDbPromise) {
    indexDbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(INDEX_DB_NAME, INDEX_DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_DOCS)) {
            db.createObjectStore(STORE_DOCS, { keyPath: 'fileId' });
          }
          if (!db.objectStoreNames.contains(STORE_PAGES)) {
            const store = db.createObjectStore(STORE_PAGES, { keyPath: 'key' });
            store.createIndex('byFileId', 'fileId', { unique: false });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return indexDbPromise;
}

/**
 * Remove acentos e normaliza espaços para busca tolerante em português (ex.: "glicolise" acha "Glicólise").
 */
export function normalizeSearchText(str = '') {
  return String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanPageRawText(textContent) {
  const parts = [];
  for (const item of textContent?.items || []) {
    if (item && typeof item.str === 'string' && item.str.trim()) {
      parts.push(item.str);
    }
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function yieldToMainThread() {
  return new Promise((resolve) => window.setTimeout(resolve, 16));
}

/**
 * Retorna mapa `{ [fileId]: { fileId, fileName, totalPages, indexedPages, indexedAt, modifiedTime } }`
 * de todos os documentos já indexados no dispositivo.
 */
export async function listIndexedDocuments() {
  const db = await openIndexDb();
  if (!db) return {};

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_DOCS, 'readonly');
      const req = tx.objectStore(STORE_DOCS).getAll();
      req.onsuccess = () => {
        const map = {};
        for (const docItem of req.result || []) {
          map[docItem.fileId] = docItem;
        }
        resolve(map);
      };
      req.onerror = () => resolve({});
    } catch {
      resolve({});
    }
  });
}

/**
 * Remove todas as páginas indexadas de um documento específico antes de reindexar.
 */
export async function deleteIndexedDocument(fileId) {
  if (!fileId) return;
  const db = await openIndexDb();
  if (!db) return;

  await new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_DOCS, STORE_PAGES], 'readwrite');
      tx.objectStore(STORE_DOCS).delete(fileId);

      const pageIndex = tx.objectStore(STORE_PAGES).index('byFileId');
      const cursorReq = pageIndex.openCursor(IDBKeyRange.only(fileId));
      cursorReq.onsuccess = (ev) => {
        const cursor = ev.target.result;
        if (!cursor) return;
        cursor.delete();
        cursor.continue();
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function writePagesBatch(db, pageRecords) {
  if (!pageRecords.length) return;
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PAGES, 'readwrite');
    const store = tx.objectStore(STORE_PAGES);
    for (const rec of pageRecords) {
      store.put(rec);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Erro ao gravar lote no IndexedDB'));
    tx.onabort = () => reject(tx.error || new Error('Transação abortada no IndexedDB'));
  });
}

async function saveIndexedDocMeta(db, meta) {
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_DOCS, 'readwrite');
    tx.objectStore(STORE_DOCS).put(meta);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Erro ao salvar metadados do índice'));
  });
}

/**
 * Indexa (ou reindexa) um PDF em lotes pequenos no IndexedDB para não travar a memória no celular.
 *
 * @param {{ id: string, name: string, modifiedTime?: string }} fileMeta
 * @param {Uint8Array} uint8Bytes
 * @param {{
 *   signal?: AbortSignal,
 *   onProgress?: (info: { currentPage: number, totalPages: number, percent: number }) => void,
 * }} [options]
 */
export async function indexPdfInBatches(
  fileMeta,
  uint8Bytes,
  { signal, onProgress, captureCover = false, onCoverCaptured } = {}
) {
  const db = await openIndexDb();
  if (!db) {
    throw new Error('IndexedDB não está disponível neste navegador.');
  }

  // Copia o buffer para não destacar o array original do chamador ao transferir para o worker do PDF.js
  const workerBytes = new Uint8Array(uint8Bytes);
  const pdfjsLib = await getPdfJs();
  const loadingTask = pdfjsLib.getDocument({
    data: workerBytes,
    cMapUrl: `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/cmaps/`,
    cMapPacked: true,
    disableFontFace: true,
    useSystemFonts: true,
  });

  let pdfDoc = null;

  try {
    pdfDoc = await loadingTask.promise;
    const totalPages = pdfDoc.numPages;

    if (captureCover && typeof onCoverCaptured === 'function' && !signal?.aborted) {
      try {
        const dataUrl = await extractBestCoverFromPdfDoc(pdfDoc, { maxWidth: 220, maxPagesToScan: 10 });
        if (dataUrl) onCoverCaptured(fileMeta.id, dataUrl);
      } catch {
        // ignora erro de capa para nunca interromper a indexação
      }
    }

    if (signal?.aborted) {
      throw new DOMException('Indexação cancelada pelo usuário.', 'AbortError');
    }

    // Limpa índice antigo do mesmo arquivo antes de gravar o novo
    await deleteIndexedDocument(fileMeta.id);

    let batch = [];
    for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
      if (signal?.aborted) {
        await deleteIndexedDocument(fileMeta.id);
        throw new DOMException('Indexação cancelada pelo usuário.', 'AbortError');
      }

      const page = await pdfDoc.getPage(pageNum);
      let rawText = '';
      try {
        const textContent = await page.getTextContent({ includeMarkedContent: false });
        rawText = cleanPageRawText(textContent);
      } finally {
        try {
          page.cleanup();
        } catch {
          // ignora
        }
      }

      if (rawText.length > 0) {
        batch.push({
          key: `${fileMeta.id}#${pageNum}`,
          fileId: fileMeta.id,
          fileName: fileMeta.name,
          pageNumber: pageNum,
          text: rawText,
          normalizedText: normalizeSearchText(rawText),
        });
      }

      if (batch.length >= BATCH_SIZE || pageNum === totalPages) {
        await writePagesBatch(db, batch);
        batch = [];

        const isFinal = pageNum === totalPages;
        const checkpointMeta = {
          fileId: fileMeta.id,
          fileName: fileMeta.name,
          totalPages,
          indexedPages: pageNum,
          partial: !isFinal,
          modifiedTime: fileMeta.modifiedTime || '',
          indexedAt: Date.now(),
        };
        await saveIndexedDocMeta(db, checkpointMeta);

        const percent = Math.round((pageNum / totalPages) * 100);
        onProgress?.({ currentPage: pageNum, totalPages, percent });

        // Libera a thread principal entre lotes para manter UI fluida no celular
        await yieldToMainThread();
      }
    }

    const docMeta = {
      fileId: fileMeta.id,
      fileName: fileMeta.name,
      totalPages,
      indexedPages: totalPages,
      partial: false,
      modifiedTime: fileMeta.modifiedTime || '',
      indexedAt: Date.now(),
    };
    await saveIndexedDocMeta(db, docMeta);
    return docMeta;
  } finally {
    if (pdfDoc) {
      try {
        await pdfDoc.destroy();
      } catch {
        // ignora
      }
    }
  }
}

/**
 * Constrói um trecho contextual em torno do termo encontrado mantendo a grafia original acentuada.
 */
function buildMatchSnippet(rawText, normalizedText, queryNorm, tokens) {
  if (!rawText) return '';

  // Localiza primeiro a frase inteira; se não houver, o primeiro token encontrado
  let matchIdx = normalizedText.indexOf(queryNorm);
  let matchLen = queryNorm.length;

  if (matchIdx === -1 && tokens.length > 0) {
    for (const token of tokens) {
      const idx = normalizedText.indexOf(token);
      if (idx !== -1) {
        matchIdx = idx;
        matchLen = token.length;
        break;
      }
    }
  }

  if (matchIdx === -1) {
    return rawText.slice(0, 170) + (rawText.length > 170 ? '…' : '');
  }

  // Mapeia índice aproximado para o texto original (mesmo comprimento quase sempre; clamp seguro)
  const ratio = rawText.length / Math.max(1, normalizedText.length);
  const rawCenter = Math.floor(matchIdx * ratio);
  const start = Math.max(0, rawCenter - 68);
  const end = Math.min(rawText.length, rawCenter + Math.ceil(matchLen * ratio) + 105);

  const prefix = start > 0 ? '…' : '';
  const suffix = end < rawText.length ? '…' : '';
  return `${prefix}${rawText.slice(start, end).trim()}${suffix}`;
}

/**
 * Busca rápida em todos os PDFs indexados no IndexedDB (por termo exato ou múltiplos termos).
 *
 * @param {string} rawQuery
 * @param {{ maxTotal?: number, maxPerDoc?: number }} [options]
 * @returns {Promise<Array<{ fileId: string, fileName: string, pageNumber: number, snippet: string, score: number }>>}
 */
export async function searchIndexedContent(rawQuery, { maxTotal = 50, maxPerDoc = 5 } = {}) {
  const queryNorm = normalizeSearchText(rawQuery);
  if (queryNorm.length < 2) return [];

  const tokens = queryNorm.split(' ').filter((t) => t.length >= 2);
  if (tokens.length === 0) return [];

  const db = await openIndexDb();
  if (!db) return [];

  return new Promise((resolve) => {
    const results = [];
    const perDocCounts = new Map();

    try {
      const tx = db.transaction(STORE_PAGES, 'readonly');
      const cursorReq = tx.objectStore(STORE_PAGES).openCursor();

      cursorReq.onsuccess = (ev) => {
        const cursor = ev.target.result;
        if (!cursor) {
          results.sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber);
          resolve(results.slice(0, maxTotal));
          return;
        }

        const rec = cursor.value;
        const docCount = perDocCounts.get(rec.fileId) || 0;

        if (docCount < maxPerDoc && rec.normalizedText) {
          const exactHit = rec.normalizedText.includes(queryNorm);
          const allTokensHit = exactHit || tokens.every((t) => rec.normalizedText.includes(t));

          if (allTokensHit) {
            const snippet = buildMatchSnippet(rec.text, rec.normalizedText, queryNorm, tokens);
            results.push({
              fileId: rec.fileId,
              fileName: rec.fileName,
              pageNumber: rec.pageNumber,
              snippet,
              score: exactHit ? 2 : 1,
            });
            perDocCounts.set(rec.fileId, docCount + 1);
          }
        }

        if (results.length >= maxTotal * 2) {
          results.sort((a, b) => b.score - a.score || a.pageNumber - b.pageNumber);
          resolve(results.slice(0, maxTotal));
          return;
        }

        cursor.continue();
      };

      cursorReq.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

export async function clearSearchIndex() {
  const db = await openIndexDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction([STORE_DOCS, STORE_PAGES], 'readwrite');
      tx.objectStore(STORE_DOCS).clear();
      tx.objectStore(STORE_PAGES).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
