/**
 * Cliente Google Drive API v3 (100% browser-side, leitura de pasta privada).
 * Escopo utilizado: https://www.googleapis.com/auth/drive.readonly
 */

import { fetchDriveApi } from './googleDriveAuth.js';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

function assertSafeDriveId(id, label = 'ID') {
  const clean = String(id || '').trim();
  if (!clean || !/^[a-zA-Z0-9_-]{4,128}$/.test(clean)) {
    throw new Error(`${label} do Google Drive inválido.`);
  }
  return clean;
}

/**
 * Busca os metadados básicos da pasta configurada (nome e validação de tipo).
 */
export async function getDriveFolderInfo(folderId, authOptions = {}) {
  const safeId = assertSafeDriveId(folderId, 'ID da pasta');
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?fields=id,name,mimeType&supportsAllDrives=true`;
  const res = await fetchDriveApi(url, { method: 'GET' }, authOptions);
  const data = await res.json();

  if (data.mimeType !== 'application/vnd.google-apps.folder') {
    throw new Error('O ID informado não corresponde a uma pasta do Google Drive.');
  }

  return {
    id: data.id,
    name: data.name || 'Pasta de Estudos',
  };
}

/**
 * Lista todos os arquivos PDF dentro da pasta configurada (com suporte a paginação).
 */
export async function listPdfsInFolder(folderId, authOptions = {}) {
  const safeId = assertSafeDriveId(folderId, 'ID da pasta');
  const query = `'${safeId}' in parents and mimeType = 'application/pdf' and trashed = false`;
  const files = [];
  let pageToken = '';

  do {
    const params = new URLSearchParams({
      q: query,
      fields: 'nextPageToken,files(id,name,size,modifiedTime,webViewLink,thumbnailLink)',
      orderBy: 'name_natural',
      pageSize: '100',
      includeItemsFromAllDrives: 'true',
      supportsAllDrives: 'true',
    });

    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const res = await fetchDriveApi(`${DRIVE_API_BASE}/files?${params.toString()}`, { method: 'GET' }, authOptions);
    const data = await res.json();

    if (Array.isArray(data.files)) {
      for (const item of data.files) {
        files.push({
          id: item.id,
          name: item.name,
          size: Number(item.size || 0),
          modifiedTime: item.modifiedTime || '',
          webViewLink: item.webViewLink || '',
          thumbnailLink: item.thumbnailLink || '',
          source: 'drive',
        });
      }
    }

    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return files;
}

/**
 * Busca full-text e por nome diretamente nos servidores do Google Drive.
 * Encontra termos até em livros que ainda NÃO foram indexados localmente no IndexedDB,
 * podendo buscar só na pasta principal (`scope: 'folder'`) ou em TODO o Google Drive (`scope: 'all'`).
 */
export async function searchDriveFullText(folderId, rawQuery, { scope = 'all', ...authOptions } = {}) {
  const cleanTerm = String(rawQuery || '')
    .trim()
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .slice(0, 120);

  if (cleanTerm.length < 2) return [];

  const safeFolderId = folderId ? assertSafeDriveId(folderId, 'ID da pasta') : '';
  const scopeClause = scope === 'folder' && safeFolderId ? `'${safeFolderId}' in parents and ` : '';
  const query = `${scopeClause}mimeType = 'application/pdf' and trashed = false and (fullText contains '${cleanTerm}' or name contains '${cleanTerm}')`;

  const params = new URLSearchParams({
    q: query,
    fields: 'files(id,name,size,modifiedTime,webViewLink,thumbnailLink,parents)',
    pageSize: '40',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetchDriveApi(`${DRIVE_API_BASE}/files?${params.toString()}`, { method: 'GET' }, authOptions);
  const data = await res.json();

  return (data.files || []).map((item) => {
    const parents = Array.isArray(item.parents) ? item.parents : [];
    const inMainFolder = Boolean(safeFolderId && parents.includes(safeFolderId));
    return {
      id: item.id,
      name: item.name,
      size: Number(item.size || 0),
      modifiedTime: item.modifiedTime || '',
      webViewLink: item.webViewLink || '',
      thumbnailLink: item.thumbnailLink || '',
      inMainFolder,
      source: 'drive',
    };
  });
}

/**
 * Baixa o binário de um PDF do Google Drive como Uint8Array com progresso de download.
 */
export async function downloadPdfBytes(fileId, { onProgress, clientId, interactive = false, hint = '' } = {}) {
  const safeId = assertSafeDriveId(fileId, 'ID do arquivo');
  const url = `${DRIVE_API_BASE}/files/${encodeURIComponent(safeId)}?alt=media&supportsAllDrives=true`;

  const res = await fetchDriveApi(url, { method: 'GET' }, { clientId, interactive, hint });
  const contentLengthHeader = res.headers.get('content-length');
  const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : 0;

  if (!res.body || typeof res.body.getReader !== 'function') {
    const buffer = await res.arrayBuffer();
    onProgress?.({ loaded: buffer.byteLength, total: buffer.byteLength, percent: 100 });
    return new Uint8Array(buffer);
  }

  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    const percent = totalBytes > 0 ? Math.min(100, Math.round((loaded / totalBytes) * 100)) : null;
    onProgress?.({ loaded, total: totalBytes, percent });
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  onProgress?.({ loaded, total: loaded, percent: 100 });
  return merged;
}

export function formatFileSize(bytes) {
  const num = Number(bytes || 0);
  if (!num || num < 0) return '—';
  if (num < 1024) return `${num} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatShortDate(isoDate) {
  if (!isoDate) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(new Date(isoDate));
  } catch {
    return '';
  }
}
