/**
 * Cliente da Biblioteca Privada via Proxy Cloud Run (Opção B).
 *
 * - Autentica 100% usando o Firebase ID Token do usuário logado (zero Google OAuth para convidados).
 * - O servidor valida assinatura criptográfica do token + allowlist ativa em `allowedUsers/{email}`
 *   e entrega somente PDFs da pasta compartilhada `Livros de nutrição`.
 */

import { DRIVE_PROXY_URL } from '../config/appConfig.js';
import { getFirebaseIdToken } from './firebaseService.js';

async function proxyFetch(path, { retryOn401 = true } = {}) {
  const url = `${DRIVE_PROXY_URL}${path}`;
  let token = await getFirebaseIdToken(false);

  let resp = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (resp.status === 401 && retryOn401) {
    token = await getFirebaseIdToken(true);
    resp = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  }

  return resp;
}

async function parseErrorMessage(resp, fallback) {
  try {
    const data = await resp.json();
    if (data?.error) return data.error;
  } catch {
    // ignora
  }
  return `${fallback} (HTTP ${resp.status})`;
}

/**
 * Busca a lista de PDFs da biblioteca compartilhada via Cloud Run Proxy.
 */
export async function fetchProxyCatalog({ refresh = false } = {}) {
  const resp = await proxyFetch(`/api/catalog${refresh ? '?refresh=1' : ''}`);
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, 'Não foi possível carregar os livros da biblioteca'));
  }
  const data = await resp.json();
  return {
    folderId: data.folderId || '',
    folderName: data.folderName || 'Livros de nutrição',
    files: Array.isArray(data.files)
      ? data.files.map((f) => ({
          ...f,
          source: 'proxy',
          inMainFolder: true,
        }))
      : [],
  };
}

/**
 * Busca por texto completo dentro dos livros da biblioteca compartilhada (inclusive não indexados).
 */
export async function searchProxyLibrary(query) {
  const clean = String(query || '').trim();
  if (clean.length < 2) return [];

  const resp = await proxyFetch(`/api/search?q=${encodeURIComponent(clean)}`);
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, 'Erro ao buscar livros na biblioteca'));
  }
  const data = await resp.json();
  return Array.isArray(data.files)
    ? data.files.map((f) => ({
        ...f,
        source: 'proxy',
        inMainFolder: true,
      }))
    : [];
}

/**
 * Baixa os bytes de um PDF via Proxy Cloud Run com progresso em tempo real.
 */
export async function downloadProxyPdfBytes(fileId, { onProgress } = {}) {
  if (!fileId) throw new Error('ID do documento inválido.');

  const resp = await proxyFetch(`/api/files/${encodeURIComponent(fileId)}`);
  if (!resp.ok) {
    throw new Error(await parseErrorMessage(resp, 'Não foi possível baixar este PDF'));
  }

  const total = Number(resp.headers.get('content-length')) || 0;
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    const buf = await resp.arrayBuffer();
    onProgress?.({ loaded: buf.byteLength, total: buf.byteLength, percent: 100 });
    return new Uint8Array(buf);
  }

  const reader = resp.body.getReader();
  const chunks = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      const percent = total > 0 ? Math.min(99, Math.round((loaded / total) * 100)) : null;
      onProgress?.({ loaded, total, percent });
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  onProgress?.({ loaded, total: total || loaded, percent: 100 });
  return merged;
}

/**
 * Baixa a capa (thumbnail) de um PDF autenticado via Firebase e retorna como Data URL (para cache offline no IndexedDB).
 */
export async function fetchProxyThumbnailDataUrl(fileId) {
  if (!fileId) return '';
  try {
    const resp = await proxyFetch(`/api/thumbnail/${encodeURIComponent(fileId)}`);
    if (!resp.ok) return '';
    const blob = await resp.blob();
    if (!blob || blob.size < 100) return '';
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
  } catch {
    return '';
  }
}
