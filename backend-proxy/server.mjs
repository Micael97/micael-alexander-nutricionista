/**
 * Proxy Privado de PDFs (Google Cloud Run — Node.js 22 sem dependências externas)
 *
 * Fluxo de segurança (Opção B):
 * 1. Recebe `Authorization: Bearer <Firebase ID Token>` do site no GitHub Pages.
 * 2. Verifica assinatura criptográfica RS256 do token usando os certificados X.509 oficiais
 *    do Firebase Auth (`securetoken@system.gserviceaccount.com`), conferindo `aud`, `iss`,
 *    `exp`, `sub` e `email_verified === true`.
 * 3. Confirma autorização em tempo real:
 *    - Se `email === micaelalexander00@gmail.com` -> Admin autorizado.
 *    - Caso contrário -> consulta `allowedUsers/{email}` no Firestore (usando o próprio token
 *      do usuário) e exige `active === true`.
 * 4. Usa a Service Account do Cloud Run (Metadata Server, escopo `drive.readonly`) para
 *    listar, pesquisar e transmitir PDFs EXCLUSIVAMENTE da pasta autorizada `Livros de nutrição`.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';

const PORT = Number(process.env.PORT) || 8080;
const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'micael-alexander-nutricionist';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'micaelalexander00@gmail.com').trim().toLowerCase();
const SHARED_FOLDER_ID = process.env.SHARED_FOLDER_ID || '10M1Sp70Kd6CYWg-wPu1oIbbHVbeXJlYr';
const SHARED_FOLDER_NAME = process.env.SHARED_FOLDER_NAME || 'Livros de nutrição';

const ALLOWED_ORIGINS = new Set([
  'https://micael97.github.io',
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://localhost:8098',
  'http://127.0.0.1:8098',
  'http://localhost:5500',
  'http://127.0.0.1:5500',
]);

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const METADATA_TOKEN_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token?scopes=https://www.googleapis.com/auth/drive.readonly';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

// Caches em memória
let cachedCerts = null;
let cachedCertsExpiresAt = 0;

let cachedDriveToken = '';
let cachedDriveTokenExpiresAt = 0;

let cachedCatalog = null;
let cachedCatalogExpiresAt = 0;
let allowedFileMap = new Map(); // fileId -> file metadata

// ============================================================================
// CORS & Helpers HTTP
// ============================================================================

function getCorsHeaders(req) {
  const origin = req.headers.origin || '';
  const headers = {
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
  };
  if (ALLOWED_ORIGINS.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function sendJson(req, res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    ...getCorsHeaders(req),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

// ============================================================================
// Verificação Criptográfica do Firebase ID Token (RS256 + X.509 oficiais)
// ============================================================================

function base64UrlToBuffer(str) {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  return Buffer.from(b64, 'base64');
}

async function getFirebasePublicCerts(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && now < cachedCertsExpiresAt) {
    return cachedCerts;
  }

  const resp = await fetch(FIREBASE_CERTS_URL);
  if (!resp.ok) {
    throw new Error(`Falha ao obter certificados públicos do Firebase (HTTP ${resp.status}).`);
  }

  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) : 3600;

  cachedCerts = await resp.json();
  cachedCertsExpiresAt = now + maxAgeSec * 1000;
  return cachedCerts;
}

async function verifyFirebaseIdToken(idToken) {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Token Firebase ausente.');
  }

  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Formato de token JWT inválido.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(base64UrlToBuffer(headerB64).toString('utf8'));
    payload = JSON.parse(base64UrlToBuffer(payloadB64).toString('utf8'));
  } catch {
    throw new Error('Não foi possível decodificar o token Firebase.');
  }

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Algoritmo ou chave (kid) do token inválido.');
  }

  let certs = await getFirebasePublicCerts(false);
  let pemCert = certs[header.kid];
  if (!pemCert) {
    certs = await getFirebasePublicCerts(true);
    pemCert = certs[header.kid];
  }
  if (!pemCert) {
    throw new Error('Certificado público correspondente ao token não encontrado.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signatureBuf = base64UrlToBuffer(signatureB64);
  const isValidSig = verifier.verify(pemCert, signatureBuf);

  if (!isValidSig) {
    throw new Error('Assinatura do token Firebase inválida.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Token pertence a outro projeto Firebase.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Emissor (iss) do token Firebase inválido.');
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new Error('UID (sub) ausente no token.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Token Firebase expirado.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Timestamp (iat) do token inválido.');
  }
  if (payload.email_verified !== true || typeof payload.email !== 'string' || !payload.email.trim()) {
    throw new Error('Conta Google sem e-mail verificado.');
  }

  return {
    uid: payload.sub,
    email: payload.email.trim().toLowerCase(),
  };
}

// ============================================================================
// Autorização em Tempo Real (Admin ou allowedUsers/{email} ativo no Firestore)
// ============================================================================

async function authorizeRequest(req) {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { ok: false, status: 401, error: 'Faça login no Firebase para acessar os livros.' };
  }

  const rawToken = match[1].trim();
  let verified;
  try {
    verified = await verifyFirebaseIdToken(rawToken);
  } catch (err) {
    return { ok: false, status: 401, error: err?.message || 'Token de autenticação inválido.' };
  }

  if (verified.email === ADMIN_EMAIL) {
    return { ok: true, user: verified, role: 'admin', isAdmin: true };
  }

  // Valida em tempo real no Firestore se o usuário está na lista allowedUsers com active == true
  const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    FIREBASE_PROJECT_ID
  )}/databases/(default)/documents/allowedUsers/${encodeURIComponent(verified.email)}`;

  const fsResp = await fetch(docUrl, {
    headers: {
      Authorization: `Bearer ${rawToken}`,
    },
  });

  if (fsResp.status === 404 || fsResp.status === 403) {
    return { ok: false, status: 403, error: 'Conta não autorizada pelo administrador.' };
  }
  if (!fsResp.ok) {
    return { ok: false, status: 502, error: 'Não foi possível validar sua autorização no Firestore.' };
  }

  const fsDoc = await fsResp.json();
  const isActive = fsDoc?.fields?.active?.booleanValue === true;
  if (!isActive) {
    return { ok: false, status: 403, error: 'Seu acesso está temporariamente pausado pelo administrador.' };
  }

  const role = fsDoc?.fields?.role?.stringValue === 'reader' ? 'reader' : 'student';
  return { ok: true, user: verified, role, isAdmin: false };
}

// ============================================================================
// Token de Serviço do Google Drive (Metadata Server do Cloud Run — Zero Segredos)
// ============================================================================

async function getDriveServiceAccessToken() {
  const now = Date.now();
  if (cachedDriveToken && now < cachedDriveTokenExpiresAt) {
    return cachedDriveToken;
  }

  const resp = await fetch(METADATA_TOKEN_URL, {
    headers: { 'Metadata-Flavor': 'Google' },
  });

  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`Falha ao obter token do Metadata Server (HTTP ${resp.status}): ${txt.slice(0, 180)}`);
  }

  const data = await resp.json();
  if (!data?.access_token) {
    throw new Error('Metadata Server não retornou access_token.');
  }

  const expiresInSec = Math.max(120, Number(data.expires_in) || 3600);
  cachedDriveToken = data.access_token;
  cachedDriveTokenExpiresAt = now + (expiresInSec - 90) * 1000;
  return cachedDriveToken;
}

async function driveJsonFetch(url) {
  const token = await getDriveServiceAccessToken();
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const err = new Error(`Drive API HTTP ${resp.status}: ${errText.slice(0, 220)}`);
    err.status = resp.status;
    throw err;
  }
  return resp.json();
}

// ============================================================================
// Catálogo da Pasta Compartilhada (com deduplicação e trava de segurança por folder)
// ============================================================================

function normalizeCompareName(name = '') {
  return String(name)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\.pdf$/i, '')
    .replace(/\(\d+\)\s*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function deduplicateExactSizePdfs(files) {
  const bySize = new Map();
  const passthrough = [];

  for (const file of files) {
    const sizeNum = Number(file.size || 0);
    if (!sizeNum) {
      passthrough.push(file);
      continue;
    }
    if (!bySize.has(sizeNum)) bySize.set(sizeNum, []);
    bySize.get(sizeNum).push(file);
  }

  const kept = [...passthrough];
  for (const group of bySize.values()) {
    if (group.length === 1) {
      kept.push(group[0]);
      continue;
    }
    group.sort((a, b) => {
      const aNorm = normalizeCompareName(a.name);
      const bNorm = normalizeCompareName(b.name);
      const aHasParen = /\(\d+\)\.pdf$/i.test(a.name || '');
      const bHasParen = /\(\d+\)\.pdf$/i.test(b.name || '');
      if (aHasParen !== bHasParen) return aHasParen ? 1 : -1;
      if (aNorm.length !== bNorm.length) return bNorm.length - aNorm.length;
      return String(b.modifiedTime || '').localeCompare(String(a.modifiedTime || ''));
    });
    kept.push(group[0]);
  }

  kept.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
  return kept;
}

async function listFolderTreePdfs(rootFolderId) {
  const folderQueue = [{ id: rootFolderId, label: SHARED_FOLDER_NAME }];
  const visitedFolders = new Set([rootFolderId]);
  const allPdfs = [];

  // Consulta nome real da pasta raiz
  try {
    const rootInfo = await driveJsonFetch(
      `${DRIVE_API_BASE}/files/${encodeURIComponent(rootFolderId)}?fields=id,name&supportsAllDrives=true`
    );
    if (rootInfo?.name) {
      folderQueue[0].label = rootInfo.name;
    }
  } catch (err) {
    if (err.status === 404 || err.status === 403) {
      throw new Error(
        'A pasta "Livros de nutrição" ainda não foi compartilhada como Leitor com a conta de serviço do servidor Cloud Run.'
      );
    }
    throw err;
  }

  let depthOps = 0;
  while (folderQueue.length > 0 && depthOps < 30) {
    depthOps += 1;
    const current = folderQueue.shift();
    let pageToken = '';

    do {
      const q = `'${current.id}' in parents and trashed = false and (mimeType = 'application/pdf' or mimeType = 'application/vnd.google-apps.folder')`;
      const params = new URLSearchParams({
        q,
        pageSize: '200',
        fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,thumbnailLink,parents)',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
        orderBy: 'name',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const data = await driveJsonFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
      for (const f of data.files || []) {
        if (f.mimeType === 'application/vnd.google-apps.folder') {
          if (!visitedFolders.has(f.id)) {
            visitedFolders.add(f.id);
            folderQueue.push({ id: f.id, label: f.name || current.label });
          }
        } else if (f.mimeType === 'application/pdf') {
          allPdfs.push({
            id: f.id,
            name: f.name,
            size: Number(f.size || 0),
            modifiedTime: f.modifiedTime || '',
            hasThumbnail: Boolean(f.thumbnailLink),
            thumbnailLink: f.thumbnailLink || '',
            folderId: current.id,
            folderName: current.label,
            isExternalFolder: false,
            source: 'proxy',
          });
        }
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken);
  }

  const deduped = deduplicateExactSizePdfs(allPdfs);
  const nextMap = new Map();
  for (const item of allPdfs) {
    nextMap.set(item.id, item);
  }

  return {
    folderId: rootFolderId,
    folderName: folderQueue[0]?.label || SHARED_FOLDER_NAME,
    files: deduped.map(({ thumbnailLink, ...pub }) => pub),
    fullMap: nextMap,
    cachedAt: Date.now(),
  };
}

async function getCatalog(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedCatalog && now < cachedCatalogExpiresAt) {
    return cachedCatalog;
  }

  const fresh = await listFolderTreePdfs(SHARED_FOLDER_ID);
  allowedFileMap = fresh.fullMap;
  cachedCatalog = {
    folderId: fresh.folderId,
    folderName: fresh.folderName,
    files: fresh.files,
    cachedAt: fresh.cachedAt,
  };
  cachedCatalogExpiresAt = now + 3 * 60 * 1000; // 3 minutos
  return cachedCatalog;
}

function stripAccentsLower(str = '') {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

async function queryDriveSearch(q) {
  const params = new URLSearchParams({
    q,
    pageSize: '100',
    corpora: 'allDrives',
    fields: 'files(id,name,size,modifiedTime)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const data = await driveJsonFetch(`${DRIVE_API_BASE}/files?${params.toString()}`);
  return Array.isArray(data.files) ? data.files : [];
}

async function searchSharedLibrary(rawQuery) {
  const clean = String(rawQuery || '').trim();
  if (clean.length < 2) return [];

  const catalog = await getCatalog(false);
  const byId = new Map();

  const addAllowed = (id) => {
    const allowed = allowedFileMap.get(id);
    if (!allowed || byId.has(allowed.id)) return;
    byId.set(allowed.id, {
      id: allowed.id,
      name: allowed.name,
      size: allowed.size,
      modifiedTime: allowed.modifiedTime,
      folderId: allowed.folderId,
      folderName: allowed.folderName,
      hasThumbnail: allowed.hasThumbnail,
      source: 'proxy',
    });
  };

  // 1. Garante correspondência imediata por título/pasta (insensível a acentos) no catálogo autorizado
  const normQuery = stripAccentsLower(clean);
  const tokens = normQuery.split(' ').filter((t) => t.length >= 2);
  for (const item of catalog.files || []) {
    const titleNorm = stripAccentsLower(`${item.name} ${item.folderName || ''}`);
    if (titleNorm.includes(normQuery) || (tokens.length > 1 && tokens.every((t) => titleNorm.includes(t)))) {
      addAllowed(item.id);
    }
  }

  // 2. Busca por conteúdo completo (fullText) no Google Drive API v3
  const escapeDrive = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const exactEsc = escapeDrive(clean);
  const exactFiles = await queryDriveSearch(
    `mimeType = 'application/pdf' and trashed = false and (fullText contains '${exactEsc}' or name contains '${exactEsc}')`
  ).catch(() => []);
  for (const f of exactFiles) addAllowed(f.id);

  // 3. Fallback sem acento / multi-palavras (resolve termos como "Ácido úrico" que no OCR do PDF podem variar)
  const asciiClean = stripAccentsLower(clean);
  if (byId.size < 15 && (asciiClean !== clean.toLowerCase() || tokens.length > 1)) {
    const tokenClause =
      tokens.length > 1
        ? tokens.slice(0, 4).map((t) => `fullText contains '${escapeDrive(t)}'`).join(' and ')
        : `fullText contains '${escapeDrive(asciiClean)}'`;
    const fallbackFiles = await queryDriveSearch(
      `mimeType = 'application/pdf' and trashed = false and (${tokenClause})`
    ).catch(() => []);
    for (const f of fallbackFiles) addAllowed(f.id);
  }

  const results = Array.from(byId.values()).sort((a, b) =>
    (a.name || '').localeCompare(b.name || '', 'pt-BR')
  );
  console.log(`[man-drive-proxy] search q="${clean}" exactDrive=${exactFiles.length} matchedAllowed=${results.length}`);
  return results;
}

// ============================================================================
// HTTP Server
// ============================================================================

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, getCorsHeaders(req));
    res.end();
    return;
  }

  if (req.method !== 'GET') {
    sendJson(req, res, 405, { error: 'Método não permitido.' });
    return;
  }

  // Health check público (sem dados sensíveis)
  if (url.pathname === '/health' || url.pathname === '/') {
    sendJson(req, res, 200, {
      ok: true,
      service: 'man-drive-proxy',
      firebaseProject: FIREBASE_PROJECT_ID,
    });
    return;
  }

  // Todos os endpoints /api/* exigem Firebase Auth válido + autorização no Firestore
  const auth = await authorizeRequest(req);
  if (!auth.ok) {
    sendJson(req, res, auth.status, { error: auth.error });
    return;
  }

  try {
    if (url.pathname === '/api/catalog') {
      const refresh = url.searchParams.get('refresh') === '1';
      const catalog = await getCatalog(refresh);
      sendJson(req, res, 200, {
        ...catalog,
        role: auth.role,
      });
      return;
    }

    if (url.pathname === '/api/search') {
      const q = url.searchParams.get('q') || '';
      const files = await searchSharedLibrary(q);
      sendJson(req, res, 200, { files });
      return;
    }

    const fileMatch = url.pathname.match(/^\/api\/files\/([a-zA-Z0-9_-]{8,128})$/);
    if (fileMatch) {
      const fileId = fileMatch[1];
      if (!allowedFileMap.has(fileId)) {
        await getCatalog(true);
      }
      const allowedFile = allowedFileMap.get(fileId);
      if (!allowedFile) {
        sendJson(req, res, 404, { error: 'Arquivo não encontrado na biblioteca autorizada.' });
        return;
      }

      const token = await getDriveServiceAccessToken();
      const driveResp = await fetch(
        `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
        {
          headers: { Authorization: `Bearer ${token}` },
        }
      );

      if (!driveResp.ok || !driveResp.body) {
        sendJson(req, res, driveResp.status || 502, {
          error: `Erro ao baixar PDF do Google Drive (HTTP ${driveResp.status}).`,
        });
        return;
      }

      const headers = {
        ...getCorsHeaders(req),
        'Content-Type': 'application/pdf',
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
      };
      const contentLen = driveResp.headers.get('content-length');
      if (contentLen) headers['Content-Length'] = contentLen;

      res.writeHead(200, headers);
      Readable.fromWeb(driveResp.body).pipe(res);
      return;
    }

    const thumbMatch = url.pathname.match(/^\/api\/thumbnail\/([a-zA-Z0-9_-]{8,128})$/);
    if (thumbMatch) {
      const fileId = thumbMatch[1];
      if (!allowedFileMap.has(fileId)) {
        await getCatalog(false);
      }
      const allowedFile = allowedFileMap.get(fileId);
      if (!allowedFile) {
        sendJson(req, res, 404, { error: 'Arquivo não encontrado.' });
        return;
      }

      const fetchThumbImage = async (thumbUrl) => {
        if (!thumbUrl) return null;
        // Google Drive thumbnailLink (lh3.googleusercontent.com) funciona sem header Authorization;
        // se falhar com 401/403 (ex.: docs.google.com), tenta com Bearer token.
        const hiResUrl = thumbUrl.replace(/=s\d+$/, '=s320');
        let resp = await fetch(hiResUrl).catch(() => null);
        if (resp && resp.ok && resp.body) return resp;

        const token = await getDriveServiceAccessToken();
        resp = await fetch(thumbUrl, {
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => null);
        if (resp && resp.ok && resp.body) return resp;
        return null;
      };

      let imgResp = await fetchThumbImage(allowedFile.thumbnailLink);

      // Se o link da miniatura expirou ou não veio no cache, consulta fresco na Drive API
      if (!imgResp) {
        try {
          const freshMeta = await driveJsonFetch(
            `${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=thumbnailLink&supportsAllDrives=true`
          );
          if (freshMeta?.thumbnailLink) {
            allowedFile.thumbnailLink = freshMeta.thumbnailLink;
            allowedFile.hasThumbnail = true;
            imgResp = await fetchThumbImage(freshMeta.thumbnailLink);
          }
        } catch {
          // ignora
        }
      }

      if (!imgResp || !imgResp.ok || !imgResp.body) {
        res.writeHead(404, getCorsHeaders(req));
        res.end();
        return;
      }

      res.writeHead(200, {
        ...getCorsHeaders(req),
        'Content-Type': imgResp.headers.get('content-type') || 'image/jpeg',
        'Cache-Control': 'private, max-age=86400',
      });
      Readable.fromWeb(imgResp.body).pipe(res);
      return;
    }

    sendJson(req, res, 404, { error: 'Rota não encontrada.' });
  } catch (err) {
    console.error('[man-drive-proxy] Erro na requisição:', err?.message || err);
    sendJson(req, res, err?.status === 403 || err?.status === 404 ? err.status : 500, {
      error: err?.message || 'Erro interno no servidor de livros.',
    });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[man-drive-proxy] Listening on port ${PORT} (Firebase=${FIREBASE_PROJECT_ID})`);
});
