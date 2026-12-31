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

const EXCLUDED_FOLDER_KEYWORDS = [
  'documentos pessoais',
  'trabalho',
  'amazonet',
  'ticket',
  'hq ',
  'invencivel',
  'paraapagar',
  'para apagar',
  'financeiro',
  'curriculo',
  'catalogo',
  'moda',
  'calca',
  'tenis',
  'fifa',
  'dragon ball',
  'batalha dos deuses',
  'fotos',
  'gemini',
  'appsheet',
  'hitman',
  'google ai',
  'google earth',
  'treino',
  'outros',
  'cartas/textos',
  'afiliado',
  'my designs',
  'moletom',
  'jogger',
  'esporte fino',
  'destroyed',
  'personagens',
  'videos',
  'palavras cruzadas',
];

const STUDY_FOLDER_KEYWORDS = [
  'nutri',
  'faculdade',
  'patologia',
  'farmacologia',
  'higiene',
  'vigilancia',
  'servicos de alimentacao',
  'anatomia',
  'bioquim',
  'biofis',
  'fisiologia',
  'histologia',
  'embriologia',
  'genetica',
  'biosseguranca',
  'saude',
  'materias anteriores',
  'livros',
  'dietoterapia',
  'habilidades medicas',
  'hidratacao',
  'lipideos',
  'minerais',
  'piramide',
  'guias alimentares',
  'seguranca do paciente',
  'rdc anvisa',
  'estudo',
];

function normalizeFolderName(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanFolderDisplayName(str = '') {
  return String(str || '').replace(/\s+/g, ' ').trim();
}

function isFolderExcluded(folder, folderById) {
  let cur = folder;
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const norm = normalizeFolderName(cur.name);
    if (EXCLUDED_FOLDER_KEYWORDS.some((kw) => norm.includes(kw))) {
      return true;
    }
    const parentId = Array.isArray(cur.parents) ? cur.parents[0] : '';
    cur = parentId ? folderById.get(parentId) : null;
  }
  return false;
}

function isStudyFolder(folder, mainFolderId, folderById) {
  if (!folder?.id) return false;
  if (folder.id === mainFolderId) return true;
  if (isFolderExcluded(folder, folderById)) return false;

  let cur = folder;
  const seen = new Set();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const norm = normalizeFolderName(cur.name);
    if (STUDY_FOLDER_KEYWORDS.some((kw) => norm.includes(kw))) {
      return true;
    }
    const parentId = Array.isArray(cur.parents) ? cur.parents[0] : '';
    cur = parentId ? folderById.get(parentId) : null;
  }
  return false;
}

async function fetchPaginatedDriveFiles(query, fields, authOptions = {}, { orderBy = '', pageSize = 200 } = {}) {
  const results = [];
  let pageToken = '';

  do {
    const params = new URLSearchParams({
      q: query,
      fields: `nextPageToken,files(${fields})`,
      pageSize: String(pageSize),
      includeItemsFromAllDrives: 'true',
      supportsAllDrives: 'true',
    });
    if (orderBy) params.set('orderBy', orderBy);
    if (pageToken) params.set('pageToken', pageToken);

    const res = await fetchDriveApi(`${DRIVE_API_BASE}/files?${params.toString()}`, { method: 'GET' }, authOptions);
    const data = await res.json();
    if (Array.isArray(data.files)) {
      results.push(...data.files);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return results;
}

/**
 * Lista todos os arquivos PDF dentro da pasta configurada (com suporte a paginação).
 */
export async function listPdfsInFolder(folderId, authOptions = {}) {
  const safeId = assertSafeDriveId(folderId, 'ID da pasta');
  const query = `'${safeId}' in parents and mimeType = 'application/pdf' and trashed = false`;
  const rawFiles = await fetchPaginatedDriveFiles(
    query,
    'id,name,size,modifiedTime,webViewLink,thumbnailLink,parents',
    authOptions,
    { orderBy: 'name_natural', pageSize: 100 }
  );

  return rawFiles.map((item) => ({
    id: item.id,
    name: item.name,
    size: Number(item.size || 0),
    modifiedTime: item.modifiedTime || '',
    webViewLink: item.webViewLink || '',
    thumbnailLink: item.thumbnailLink || '',
    folderId: safeId,
    folderName: '',
    inMainFolder: true,
    source: 'drive',
  }));
}

/**
 * Lista os PDFs da pasta principal E reconhece automaticamente PDFs de outras pastas
 * de estudo/nutrição/faculdade no Google Drive (mantendo os arquivos onde estão,
 * sem misturar documentos pessoais ou de trabalho, e preservando capa + nome da pasta).
 */
export async function listStudyLibraryPdfs(
  mainFolderId,
  { mainFolderName = '', includeExternalStudyFolders = true } = {},
  authOptions = {}
) {
  const safeMainId = assertSafeDriveId(mainFolderId, 'ID da pasta');
  const mainLabel = cleanFolderDisplayName(mainFolderName) || 'Pasta Principal';

  if (!includeExternalStudyFolders) {
    const onlyMain = await listPdfsInFolder(safeMainId, authOptions);
    return onlyMain.map((f) => ({ ...f, folderName: mainLabel, inMainFolder: true }));
  }

  // 1. Lista pastas acessíveis no Drive para descobrir pastas de estudo/nutrição (sem mover nada)
  const allFolders = await fetchPaginatedDriveFiles(
    "mimeType = 'application/vnd.google-apps.folder' and trashed = false",
    'id,name,parents',
    authOptions,
    { pageSize: 200 }
  );

  const folderById = new Map();
  for (const f of allFolders) {
    folderById.set(f.id, {
      id: f.id,
      name: cleanFolderDisplayName(f.name) || 'Pasta',
      parents: Array.isArray(f.parents) ? f.parents : [],
    });
  }
  if (!folderById.has(safeMainId)) {
    folderById.set(safeMainId, { id: safeMainId, name: mainLabel, parents: [] });
  } else if (mainFolderName) {
    folderById.get(safeMainId).name = mainLabel;
  }

  const recognizedIds = new Set([safeMainId]);
  for (const folder of folderById.values()) {
    if (isStudyFolder(folder, safeMainId, folderById)) {
      recognizedIds.add(folder.id);
    }
  }

  // 2. Expande 1 nível de subpastas dentro das pastas reconhecidas (ex.: subpastas de "Livros" compartilhado)
  const seedIds = Array.from(recognizedIds);
  const CHUNK_SIZE = 15;
  for (let i = 0; i < seedIds.length; i += CHUNK_SIZE) {
    const chunk = seedIds.slice(i, i + CHUNK_SIZE);
    const parentExpr = chunk.map((id) => `'${id}' in parents`).join(' or ');
    try {
      const subFolders = await fetchPaginatedDriveFiles(
        `(${parentExpr}) and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
        'id,name,parents',
        authOptions,
        { pageSize: 200 }
      );
      for (const sf of subFolders) {
        const cleaned = {
          id: sf.id,
          name: cleanFolderDisplayName(sf.name) || 'Subpasta',
          parents: Array.isArray(sf.parents) ? sf.parents : [],
        };
        if (!folderById.has(sf.id)) {
          folderById.set(sf.id, cleaned);
        }
        if (!isFolderExcluded(cleaned, folderById)) {
          recognizedIds.add(sf.id);
        }
      }
    } catch {
      // ignora falha parcial em subpastas compartilhadas
    }
  }

  // 3. Busca todos os PDFs em todas as pastas de estudo reconhecidas (em lotes rápidos)
  const targetFolderIds = Array.from(recognizedIds);
  const pdfById = new Map();

  for (let i = 0; i < targetFolderIds.length; i += CHUNK_SIZE) {
    const chunk = targetFolderIds.slice(i, i + CHUNK_SIZE);
    const parentExpr = chunk.map((id) => `'${id}' in parents`).join(' or ');
    const query = `(${parentExpr}) and mimeType = 'application/pdf' and trashed = false`;

    const batchFiles = await fetchPaginatedDriveFiles(
      query,
      'id,name,size,modifiedTime,webViewLink,thumbnailLink,parents',
      authOptions,
      { pageSize: 200 }
    );

    for (const item of batchFiles) {
      const parents = Array.isArray(item.parents) ? item.parents : [];
      const inMainFolder = parents.includes(safeMainId);
      const matchedParentId = inMainFolder
        ? safeMainId
        : parents.find((pid) => recognizedIds.has(pid)) || parents[0] || '';
      const folderMeta = matchedParentId ? folderById.get(matchedParentId) : null;
      const folderName = inMainFolder ? mainLabel : folderMeta?.name || 'Outra pasta';

      const existing = pdfById.get(item.id);
      if (existing && existing.inMainFolder) continue;

      pdfById.set(item.id, {
        id: item.id,
        name: item.name,
        size: Number(item.size || 0),
        modifiedTime: item.modifiedTime || '',
        webViewLink: item.webViewLink || '',
        thumbnailLink: item.thumbnailLink || '',
        folderId: matchedParentId,
        folderName,
        inMainFolder,
        source: 'drive',
      });
    }
  }

  const deduped = deduplicateExactSizePdfs(Array.from(pdfById.values()));
  return deduped.sort((a, b) =>
    (a.name || '').localeCompare(b.name || '', 'pt-BR', { numeric: true, sensitivity: 'base' })
  );
}

function scorePreferredDuplicate(file) {
  const name = String(file?.name || '');
  let score = 0;
  if (file.inMainFolder !== false) score += 50;
  if (!/\(\d+\)\.pdf$/i.test(name)) score += 40;
  if (!/\.pdf\.pdf$/i.test(name)) score += 30;
  if (!/[A-Z]{7,}/.test(name)) score += 15;
  if (/[áéíóúâêôãõçÁÉÍÓÚÂÊÔÃÕÇ]/.test(name)) score += 10;
  if (file.thumbnailLink) score += 8;
  score += Math.min(name.length, 80) * 0.1;
  return score;
}

function deduplicateExactSizePdfs(files) {
  const byExactSize = new Map();
  const kept = [];

  for (const file of files) {
    const sz = Number(file.size || 0);
    if (sz <= 10000) {
      kept.push(file);
      continue;
    }
    const group = byExactSize.get(sz);
    if (!group) {
      byExactSize.set(sz, [file]);
    } else {
      group.push(file);
    }
  }

  for (const group of byExactSize.values()) {
    if (group.length === 1) {
      kept.push(group[0]);
      continue;
    }
    group.sort((a, b) => scorePreferredDuplicate(b) - scorePreferredDuplicate(a));
    kept.push(group[0]);
  }

  return kept;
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
