/**
 * Ponto de entrada principal (ES Module) — Micael Alexander Nutricionista
 * Orquestra todas as 3 etapas:
 * - Etapa 1: Firebase Auth (Google), Drive API v3 (GIS em memória), leitor horizontal PDF.js com lazy loading.
 * - Etapa 2: Grifos por cor, notas vinculadas e Cadernos no Firestore, Modo Leitura (Refluxo) horizontal.
 * - Etapa 3: Indexação em lotes no IndexedDB, busca rápida por termos/tópicos e tradução contextual (MyMemory + Google Tradutor).
 */

import {
  loadAppConfig,
  saveAppConfig,
  isFirebaseConfigured,
  isGoogleDriveConfigured,
  ADMIN_EMAIL,
  SHARED_DRIVE_FOLDER_ID,
  SHARED_DRIVE_FOLDER_NAME,
  isAdminEmail,
} from './config/appConfig.js';
import {
  initFirebaseService,
  signInWithGoogle,
  signOutUser,
  loadUserPreferences,
  saveUserPreferences,
  loadUserProfile,
  saveUserProfile,
  checkUserAccess,
  subscribeAllowedUsers,
  upsertAllowedUser,
  toggleAllowedUserActive,
  deleteAllowedUser,
  loadAllDocumentProgress,
  saveDocumentProgress,
  subscribeUserHighlights,
  createHighlight,
  updateHighlight,
  deleteHighlight,
  generateHighlightId,
  subscribeUserNotebooks,
  createNotebook,
  updateNotebook,
  deleteNotebook,
  generateNotebookId,
} from './services/firebaseService.js';
import {
  initGoogleDriveAuth,
  getDriveAccessToken,
  hasValidAccessToken,
  onDriveAuthChange,
  DriveAuthError,
} from './services/googleDriveAuth.js';
import {
  getDriveFolderInfo,
  listStudyLibraryPdfs,
  searchDriveFullText,
  downloadPdfBytes,
} from './services/driveService.js';
import {
  fetchProxyCatalog,
  searchProxyLibrary,
  downloadProxyPdfBytes,
  fetchProxyThumbnailDataUrl,
} from './services/proxyLibraryService.js';
import {
  getCachedPdfBytes,
  saveCachedPdfBytes,
  listCachedPdfIds,
  clearCachedPdfs,
  savePdfCover,
  loadAllPdfCovers,
  loadCachedDriveCatalog,
  saveCachedDriveCatalog,
  clearCachedDriveCatalog,
} from './services/pdfCacheService.js';
import {
  listIndexedDocuments,
  indexPdfInBatches,
  clearSearchIndex,
} from './services/searchIndexService.js';
import { createLibraryView } from './ui/libraryView.js';
import { createReaderView } from './ui/readerView.js';
import { createNotebookView } from './ui/notebookView.js';
import { openSetupModal } from './ui/setupModal.js';
import {
  openHighlightModal,
  openNotebookEditorModal,
  openDocumentTagsModal,
} from './ui/highlightModal.js';
import { openNoteStudioModal } from './ui/noteStudio.js';
import { openAdminUsersModal, openUserProfileModal } from './ui/accessControlModal.js';
import {
  loadRichNote,
  saveRichNote,
  deleteRichNote,
  listRichNoteMeta,
} from './services/richNoteStorage.js';

const LEGACY_PROGRESS_KEY = 'man_local_progress_v1';
const LEGACY_HIGHLIGHTS_KEY = 'man_local_highlights_v1';
const LEGACY_NOTEBOOKS_KEY = 'man_local_notebooks_v1';
const LEGACY_TRASH_KEY = 'man_local_trash_v1';
const THEME_STORAGE_KEY = 'man_theme_v1';
const OFFLINE_SESSION_KEY = 'man_offline_session_v1';

const initialConfig = loadAppConfig();

const state = {
  activeTab: 'library',
  isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
  config: initialConfig,
  firebaseReady: false,
  user: null,
  accessStatus: isFirebaseConfigured(initialConfig) ? 'checking' : 'unauthenticated', // 'checking' | 'unauthenticated' | 'allowed' | 'denied'
  accessReason: '',
  userRole: 'none', // 'none' | 'admin' | 'student' | 'reader'
  isAdmin: false,
  userProfile: null,
  allowedUsers: [],
  driveConnected: false,
  driveExpired: false,
  files: [],
  localSessionFiles: [],
  cachedPdfIds: new Set(),
  coversMap: {},
  richNoteMeta: {},
  indexedDocs: {},
  indexingState: null, // { fileId, currentPage, totalPages, percent, stage }
  batchIndexState: null, // { currentIndex, totalBooks, completed, failed, fileId, fileName, currentPage, totalPages, percent, stage }
  loadingFiles: false,
  filesError: '',
  progressMap: {},
  cloudHighlights: [],
  localHighlights: [],
  cloudNotebooks: [],
  localNotebooks: [],
  localTrash: [],
  pendingOpenAfterReconnect: null, // { file, targetPage }
};

/** @type {Map<string, Uint8Array>} */
const localPdfBytesMap = new Map();

let progressSaveTimer = null;
let unsubscribeHighlights = null;
let unsubscribeNotebooks = null;
let unsubscribeAllowedUsers = null;
let activeIndexAbortController = null;
let rulesWarningShown = false;

// DOM references
const appShell = document.getElementById('app');
const headerAuthSlot = document.getElementById('header-auth-slot');
const reconnectBanner = document.getElementById('drive-reconnect-banner');
const reconnectDetail = document.getElementById('drive-reconnect-detail');
const btnReconnectGlobal = document.getElementById('btn-reconnect-drive-global');
const btnToggleTheme = document.getElementById('btn-toggle-theme');
const offlineStatusPill = document.getElementById('offline-status-pill');
const btnOpenSetup = document.getElementById('btn-open-setup');
const btnOpenAdminUsers = document.getElementById('btn-open-admin-users');
const accessGateEl = document.getElementById('access-gate-overlay');
const desktopNavEl = document.querySelector('.desktop-nav');
const mobileNavEl = document.getElementById('mobile-nav');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');

const panels = {
  library: document.getElementById('panel-library'),
  reader: document.getElementById('panel-reader'),
  notebook: document.getElementById('panel-notebook'),
};

function getScopedStorageKey(prefix, uid = state.user?.uid) {
  return uid ? `${prefix}_u_${uid}` : '';
}

function readScopedJson(prefix, legacyKey, fallback, uid, allowLegacyMigration = false) {
  const key = getScopedStorageKey(prefix, uid);
  if (!key) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) return JSON.parse(raw);
    if (allowLegacyMigration && legacyKey) {
      const legacyRaw = window.localStorage.getItem(legacyKey);
      if (legacyRaw !== null) {
        window.localStorage.setItem(key, legacyRaw);
        return JSON.parse(legacyRaw);
      }
    }
  } catch {
    // ignora
  }
  return fallback;
}

function writeScopedJson(prefix, value, uid = state.user?.uid) {
  const key = getScopedStorageKey(prefix, uid);
  if (!key) return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignora
  }
}

function loadLocalProgressMap(uid = state.user?.uid, migrate = state.isAdmin) {
  const parsed = readScopedJson('man_progress_v2', LEGACY_PROGRESS_KEY, {}, uid, migrate);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function saveLocalProgressMap(map) {
  writeScopedJson('man_progress_v2', map);
}

function loadLocalHighlights(uid = state.user?.uid, migrate = state.isAdmin) {
  const parsed = readScopedJson('man_highlights_v2', LEGACY_HIGHLIGHTS_KEY, [], uid, migrate);
  return Array.isArray(parsed) ? parsed : [];
}

function saveLocalHighlights(items) {
  writeScopedJson('man_highlights_v2', items);
}

function loadLocalNotebooks(uid = state.user?.uid, migrate = state.isAdmin) {
  const parsed = readScopedJson('man_notebooks_v2', LEGACY_NOTEBOOKS_KEY, [], uid, migrate);
  return Array.isArray(parsed) ? parsed : [];
}

function saveLocalNotebooks(items) {
  writeScopedJson('man_notebooks_v2', items);
}

function loadLocalTrash(uid = state.user?.uid, migrate = state.isAdmin) {
  const parsed = readScopedJson('man_trash_v2', LEGACY_TRASH_KEY, [], uid, migrate);
  return Array.isArray(parsed) ? parsed : [];
}

function saveLocalTrash(items) {
  writeScopedJson('man_trash_v2', (items || []).slice(0, 80));
}

function getAllHighlights() {
  const byId = new Map();
  for (const hl of state.cloudHighlights) {
    byId.set(hl.id, hl);
  }
  for (const hl of state.localHighlights) {
    if (!byId.has(hl.id)) {
      byId.set(hl.id, hl);
    }
  }
  return Array.from(byId.values()).sort((a, b) => {
    const msA = typeof a.updatedAt?.toMillis === 'function' ? a.updatedAt.toMillis() : (a.updatedAt?.seconds || 0) * 1000;
    const msB = typeof b.updatedAt?.toMillis === 'function' ? b.updatedAt.toMillis() : (b.updatedAt?.seconds || 0) * 1000;
    return msB - msA;
  });
}

function getAllNotebooks() {
  const byId = new Map();
  for (const nb of state.cloudNotebooks) {
    byId.set(nb.id, nb);
  }
  for (const nb of state.localNotebooks) {
    if (!byId.has(nb.id)) {
      byId.set(nb.id, nb);
    }
  }
  return Array.from(byId.values()).sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
}

function getHighlightsForFile(fileId) {
  if (!fileId) return [];
  return getAllHighlights().filter((h) => h.fileId === fileId);
}

function syncHighlightsToReader() {
  const activeFile = readerView.getState().file;
  if (activeFile?.id) {
    readerView.setHighlightsForCurrentFile(getHighlightsForFile(activeFile.id));
  }
}

function showToast(message, variant = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${variant === 'error' ? 'toast--error' : variant === 'success' ? 'toast--success' : ''}`;
  toast.textContent = message;
  toastRoot.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 4200);
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isPermissionDeniedError(err) {
  return err?.code === 'permission-denied' || String(err?.message || '').includes('Missing or insufficient permissions');
}

function notifyFirestoreRulesUpdateNeeded() {
  if (rulesWarningShown) return;
  rulesWarningShown = true;
  showToast(
    'Publique o firestore.rules atualizado no Firebase Console para sincronizar Cadernos na nuvem (salvo localmente por enquanto).',
    'info'
  );
}

function updateReconnectBanner() {
  const shouldShow = state.isAdmin && state.driveExpired && isGoogleDriveConfigured(state.config);
  reconnectBanner.classList.toggle('is-hidden', !shouldShow);

  if (shouldShow) {
    const readerState = readerView.getState();
    if (readerState.file) {
      reconnectDetail.textContent = `Você estava na pág. ${readerState.currentPage} de "${readerState.file.name}". Reconecte sem perder o ponto de leitura.`;
    } else {
      reconnectDetail.textContent = 'Reconecte sua conta do Google Drive para atualizar suas pastas extras.';
    }
  }
}

function canCurrentUserAnnotate() {
  return state.accessStatus === 'allowed' && (state.userRole === 'admin' || state.userRole === 'student');
}

function getEffectiveDriveFolderId() {
  // Modo A: convidados sempre acessam exclusivamente a pasta compartilhada principal em somente leitura
  if (!state.isAdmin) {
    return SHARED_DRIVE_FOLDER_ID;
  }
  return state.config.driveFolderId || SHARED_DRIVE_FOLDER_ID;
}

function renderAccessGate() {
  if (!accessGateEl) return;

  const isAllowed = state.accessStatus === 'allowed';
  const showGate = !isAllowed;
  accessGateEl.classList.toggle('is-hidden', !showGate);

  // Oculta abas, navegação e botões administrativos quando acesso não está liberado
  const showNotebookTab = isAllowed && canCurrentUserAnnotate();
  btnOpenAdminUsers?.classList.toggle('is-hidden', !(isAllowed && state.isAdmin));
  btnOpenSetup?.classList.toggle('is-hidden', !(isAllowed && state.isAdmin));
  desktopNavEl?.classList.toggle('is-hidden', !isAllowed);
  mobileNavEl?.classList.toggle('is-hidden', !isAllowed);

  document.querySelectorAll('[data-tab="notebook"]').forEach((btn) => {
    btn.classList.toggle('is-hidden', !showNotebookTab);
  });

  if (showGate) {
    appShell?.classList.remove('is-reader-fullscreen');
    for (const el of Object.values(panels)) {
      if (el) {
        el.hidden = true;
        el.classList.remove('is-active');
      }
    }
  } else {
    if (state.activeTab === 'notebook' && !showNotebookTab) {
      state.activeTab = 'library';
    }
    for (const [key, el] of Object.entries(panels)) {
      const active = key === state.activeTab;
      el.hidden = !active;
      el.classList.toggle('is-active', active);
    }
  }

  readerView.setCanAnnotate(showNotebookTab);

  if (!showGate) {
    accessGateEl.innerHTML = '';
    return;
  }

  if (state.accessStatus === 'checking') {
    accessGateEl.innerHTML = `
      <div class="access-gate__card">
        <div class="spinner spinner--dark" style="margin: 0 auto;" aria-hidden="true"></div>
        <h2>Verificando seu acesso...</h2>
        <p>Validando credenciais e permissões exclusivas no Firebase.</p>
      </div>
    `;
    return;
  }

  if (state.accessStatus === 'denied') {
    const isPaused = state.accessReason === 'paused';
    const userEmail = state.user?.email || '';
    accessGateEl.innerHTML = `
      <div class="access-gate__card">
        <div class="access-gate__badge access-gate__badge--denied">🔒 Acesso Exclusivo</div>
        <h2>${isPaused ? 'Seu acesso está temporariamente pausado' : 'Conta ainda não autorizada'}</h2>
        <p>
          Você entrou como <strong>${escapeHtml(userEmail)}</strong>.<br />
          ${
            isPaused
              ? 'O administrador pausou temporariamente esta conta. Fale com <strong>Micael Alexander</strong> para reativar.'
              : 'Este espaço de estudos é exclusivo para usuários cadastrados por <strong>Micael Alexander Nutricionista</strong>.'
          }
        </p>
        <div class="access-gate__actions">
          <button type="button" class="btn btn--primary" id="btn-gate-retry-check">Verificar novamente</button>
          <button type="button" class="btn btn--secondary" id="btn-gate-signout">Sair / Trocar conta</button>
        </div>
      </div>
    `;

    accessGateEl.querySelector('#btn-gate-signout')?.addEventListener('click', handleSignOut);
    accessGateEl.querySelector('#btn-gate-retry-check')?.addEventListener('click', async () => {
      if (state.user) {
        await evaluateAndHydrateUser(state.user);
      }
    });
    return;
  }

  // Estado não autenticado (Login obrigatório para perfil e notas exclusivas)
  accessGateEl.innerHTML = `
    <div class="access-gate__card">
      <img src="./assets/icons/icon.svg" alt="" class="access-gate__logo" width="52" height="52" />
      <div class="access-gate__badge">Micael Alexander · Nutricionista</div>
      <h2>Estudos de Nutrição com Perfil Exclusivo</h2>
      <p>
        Entre com sua conta Google autorizada para acessar os livros de estudo. Cada usuário possui
        <strong>perfil, progresso de leitura, grifos e caderno 100% privados</strong> — ninguém tem acesso às notas de ninguém.
      </p>
      <div class="access-gate__actions">
        <button type="button" id="btn-gate-google-login" class="gsi-material-button">
          <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" class="gsi-icon" aria-hidden="true">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
          </svg>
          <span>Entrar com Google</span>
        </button>
      </div>
      <p class="form-hint" style="margin-top: 6px;">
        Acesso restrito a e-mails autorizados pelo administrador.
      </p>
    </div>
  `;

  accessGateEl.querySelector('#btn-gate-google-login')?.addEventListener('click', handleFirebaseLogin);
}

function renderHeaderAuth() {
  if (!state.firebaseReady) {
    headerAuthSlot.innerHTML = '';
    return;
  }

  if (!state.user) {
    headerAuthSlot.innerHTML = `
      <button type="button" id="btn-header-login" class="gsi-material-button gsi-material-button--compact">
        <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" class="gsi-icon" aria-hidden="true">
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
          <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
        </svg>
        <span>Entrar</span>
      </button>
    `;
    headerAuthSlot.querySelector('#btn-header-login')?.addEventListener('click', handleFirebaseLogin);
    return;
  }

  const displayName = state.userProfile?.displayName || state.user.displayName || state.user.email || 'Estudante';
  const initial = displayName.trim().charAt(0).toUpperCase() || 'M';
  const roleBadge = state.isAdmin ? 'Admin' : state.userRole === 'reader' ? 'Leitor' : '';
  const avatarHtml = state.user.photoURL
    ? `<img src="${escapeHtml(state.user.photoURL)}" alt="" class="user-chip__avatar" referrerpolicy="no-referrer" />`
    : `<span class="user-chip__avatar" aria-hidden="true">${escapeHtml(initial)}</span>`;

  headerAuthSlot.innerHTML = `
    <div class="user-chip" title="${escapeHtml(state.user.email || displayName)}">
      <button type="button" id="btn-header-profile" class="user-chip__profile-btn" title="Abrir Meu Perfil Exclusivo">
        ${avatarHtml}
        <span class="user-chip__name">${escapeHtml(displayName.split(' ')[0])}</span>
        ${roleBadge ? `<span class="user-chip__role">${escapeHtml(roleBadge)}</span>` : ''}
      </button>
      <button type="button" id="btn-header-signout" class="user-chip__signout" title="Sair da conta" aria-label="Sair da conta">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
      </button>
    </div>
  `;

  headerAuthSlot.querySelector('#btn-header-profile')?.addEventListener('click', openProfileModal);
  headerAuthSlot.querySelector('#btn-header-signout')?.addEventListener('click', handleSignOut);
}

function buildViewState() {
  return {
    firebaseReady: state.firebaseReady,
    driveConfigured: isGoogleDriveConfigured(state.config),
    proxyActive: state.accessStatus === 'allowed',
    user: state.user,
    userRole: state.userRole,
    isAdmin: state.isAdmin,
    userProfile: state.userProfile,
    driveConnected: state.driveConnected,
    driveExpired: state.driveExpired,
    folderId: getEffectiveDriveFolderId(),
    folderName: state.isAdmin ? state.config.driveFolderName || SHARED_DRIVE_FOLDER_NAME : SHARED_DRIVE_FOLDER_NAME,
    files: state.files,
    localSessionFiles: state.localSessionFiles,
    cachedPdfIds: state.cachedPdfIds,
    coversMap: state.coversMap,
    indexedDocs: state.indexedDocs,
    indexingState: state.indexingState,
    batchIndexState: state.batchIndexState,
    loadingFiles: state.loadingFiles,
    filesError: state.filesError,
    progressMap: state.progressMap,
    highlights: getAllHighlights(),
    notebooks: getAllNotebooks(),
    trashItems: state.localTrash,
    richNoteMeta: state.richNoteMeta,
  };
}

function renderAllViews() {
  renderAccessGate();
  renderHeaderAuth();
  updateReconnectBanner();
  if (state.accessStatus !== 'allowed') return;
  const viewState = buildViewState();
  libraryView.render(viewState);
  if (canCurrentUserAnnotate()) {
    notebookView.render(viewState);
  }
  syncHighlightsToReader();
}

function switchTab(tabName) {
  if (state.accessStatus !== 'allowed') return;
  if (tabName === 'notebook' && !canCurrentUserAnnotate()) return;
  if (!panels[tabName]) return;
  state.activeTab = tabName;

  // Modo leitor completo tela cheia estilo Kindle ao entrar na aba Leitor
  appShell?.classList.toggle('is-reader-fullscreen', tabName === 'reader');

  for (const [key, el] of Object.entries(panels)) {
    const active = key === tabName;
    el.hidden = !active;
    el.classList.toggle('is-active', active);
  }

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    const active = btn.getAttribute('data-tab') === tabName;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  readerView.setActive(tabName === 'reader');
}

async function handleFirebaseLogin() {
  try {
    await signInWithGoogle();
  } catch (err) {
    if (err?.code === 'auth/popup-closed-by-user') return;
    console.error('[main] Erro login Firebase:', err);
    showToast(err?.message || 'Não foi possível entrar com o Google.', 'error');
  }
}

function clearUserSessionData() {
  if (unsubscribeHighlights) {
    unsubscribeHighlights();
    unsubscribeHighlights = null;
  }
  if (unsubscribeNotebooks) {
    unsubscribeNotebooks();
    unsubscribeNotebooks = null;
  }
  if (unsubscribeAllowedUsers) {
    unsubscribeAllowedUsers();
    unsubscribeAllowedUsers = null;
  }
  state.indexingState = null;
  state.userRole = 'none';
  state.isAdmin = false;
  state.userProfile = null;
  state.allowedUsers = [];
  state.cloudHighlights = [];
  state.localHighlights = [];
  state.cloudNotebooks = [];
  state.localNotebooks = [];
  state.localTrash = [];
  state.progressMap = {};
  state.richNoteMeta = {};
  state.files = [];
  state.driveConnected = false;
  state.driveExpired = false;
  state.pendingOpenAfterReconnect = null;
}

function loadCachedOfflineSession() {
  try {
    const raw = window.localStorage.getItem(OFFLINE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.uid || !parsed?.email) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveCachedOfflineSession(user, access) {
  if (!user?.uid || !user?.email || !access?.allowed) return;
  try {
    window.localStorage.setItem(
      OFFLINE_SESSION_KEY,
      JSON.stringify({
        uid: user.uid,
        email: String(user.email || '').toLowerCase(),
        displayName: user.displayName || '',
        photoURL: user.photoURL || '',
        role: access.role || 'student',
        isAdmin: Boolean(access.isAdmin),
        savedAt: Date.now(),
      })
    );
  } catch {
    // ignora
  }
}

function clearCachedOfflineSession() {
  try {
    window.localStorage.removeItem(OFFLINE_SESSION_KEY);
  } catch {
    // ignora
  }
}

async function handleSignOut() {
  try {
    if (activeIndexAbortController) {
      activeIndexAbortController.abort();
      activeIndexAbortController = null;
    }
    clearCachedOfflineSession();
    clearUserSessionData();
    await signOutUser();
    state.user = null;
    state.accessStatus = 'unauthenticated';
    state.accessReason = '';
    showToast('Você saiu da conta com segurança.', 'info');
    renderAllViews();
  } catch (err) {
    showToast(err?.message || 'Erro ao sair.', 'error');
  }
}

function getDriveHintEmail() {
  return state.user?.email || '';
}

async function handleConnectOrReconnectDrive({ interactive = true, silent = false } = {}) {
  if (state.accessStatus !== 'allowed') return false;
  if (!isGoogleDriveConfigured(state.config)) {
    if (!silent && state.isAdmin) openConfigModal();
    return false;
  }

  try {
    await getDriveAccessToken({
      clientId: state.config.googleClientId,
      interactive,
      prompt: '',
      hint: getDriveHintEmail(),
    });

    state.driveConnected = true;
    state.driveExpired = false;
    updateReconnectBanner();
    if (!silent) showToast('Google Drive conectado.', 'success');

    if (state.pendingOpenAfterReconnect) {
      const pending = state.pendingOpenAfterReconnect;
      state.pendingOpenAfterReconnect = null;
      await openDrivePdf(pending.file, pending.targetPage);
    }

    if (getEffectiveDriveFolderId()) {
      await refreshDriveFiles();
    } else {
      renderAllViews();
    }
    return true;
  } catch (err) {
    if (!silent) {
      if (err instanceof DriveAuthError && err.code === 'POPUP_BLOCKED') {
        showToast('O navegador bloqueou o popup do Google. Permita popups para este site e tente novamente.', 'error');
      } else {
        showToast(err?.message || 'Não foi possível autorizar o Google Drive.', 'error');
      }
    }
    renderAllViews();
    return false;
  }
}

async function refreshDriveFiles({ interactiveOnExpired = false } = {}) {
  const effectiveFolderId = getEffectiveDriveFolderId();
  if (!effectiveFolderId || state.accessStatus !== 'allowed') {
    renderAllViews();
    return;
  }

  state.loadingFiles = true;
  state.filesError = '';
  renderAllViews();

  try {
    const authOpts = {
      clientId: state.config.googleClientId,
      interactive: interactiveOnExpired,
      hint: getDriveHintEmail(),
    };
    const folderInfo = await getDriveFolderInfo(effectiveFolderId, authOpts).catch(() => null);
    const resolvedFolderName =
      folderInfo?.name ||
      (state.isAdmin ? state.config.driveFolderName : SHARED_DRIVE_FOLDER_NAME) ||
      SHARED_DRIVE_FOLDER_NAME;

    // Modo A: convidados veem apenas a pasta compartilhada; Admin também vê suas pastas extras da faculdade
    const files = await listStudyLibraryPdfs(
      effectiveFolderId,
      {
        mainFolderName: resolvedFolderName,
        includeExternalStudyFolders: state.isAdmin,
      },
      authOpts
    );

    if (state.isAdmin && folderInfo?.name && folderInfo.name !== state.config.driveFolderName) {
      state.config = saveAppConfig({ driveFolderName: folderInfo.name });
      if (state.user) {
        saveUserPreferences(state.user.uid, {
          driveFolderId: effectiveFolderId,
          driveFolderName: folderInfo.name,
        }).catch(() => {});
      }
    }

    state.files = files;
    saveCachedDriveCatalog(`${effectiveFolderId}_${state.user?.uid || 'pub'}`, files);
    state.driveConnected = hasValidAccessToken();
    state.driveExpired = false;
  } catch (err) {
    if (err instanceof DriveAuthError && (err.code === 'AUTH_EXPIRED' || err.code === 'NOT_AUTHENTICATED')) {
      state.driveConnected = false;
      state.driveExpired = true;
    } else if (err?.status === 404 || err?.status === 403) {
      state.filesError =
        'Sua conta Google ainda não tem permissão de leitura na pasta "Livros de nutrição". Peça ao administrador para compartilhar a pasta como Leitor.';
    } else {
      state.filesError = err?.message || 'Erro ao consultar arquivos da pasta no Drive.';
    }
  } finally {
    state.loadingFiles = false;
    renderAllViews();
  }
}

async function refreshProxyLibrary({ forceRefresh = false, silent = false } = {}) {
  if (state.accessStatus !== 'allowed' || !state.user) return;

  if (!silent) {
    state.loadingFiles = true;
    state.filesError = '';
    renderAllViews();
  }

  try {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      if (!silent) {
        showToast('Modo offline: exibindo os livros já salvos no dispositivo.', 'info');
      }
      state.filesError = '';
      return;
    }

    const res = await fetchProxyCatalog({ refresh: forceRefresh });
    const proxyFiles = res.files || [];

    // Se o Admin já conectou pastas extras pessoais do Drive nesta sessão, preserva-as junto com os livros do servidor
    const existingExternal = state.isAdmin
      ? (state.files || []).filter((f) => f.source === 'drive' && f.inMainFolder === false)
      : [];

    const byId = new Map();
    for (const pf of proxyFiles) {
      byId.set(pf.id, pf);
    }
    for (const ef of existingExternal) {
      if (!byId.has(ef.id)) {
        byId.set(ef.id, ef);
      }
    }

    state.files = Array.from(byId.values()).sort((a, b) =>
      (a.name || '').localeCompare(b.name || '', 'pt-BR')
    );
    saveCachedDriveCatalog(`${getEffectiveDriveFolderId()}_${state.user.uid}`, state.files);
    state.filesError = '';
  } catch (err) {
    console.warn('[main] Aviso ao carregar catálogo pelo servidor proxy:', err?.message || err);
    if (state.files.length === 0) {
      state.filesError = !navigator.onLine
        ? 'Você está sem internet. Abra um PDF local ou conecte-se uma vez para sincronizar a biblioteca.'
        : err?.message || 'Não foi possível carregar os livros do servidor.';
    } else if (!silent) {
      showToast(
        !navigator.onLine ? 'Sem internet: usando biblioteca salva no dispositivo.' : err?.message || 'Erro ao atualizar lista de livros.',
        !navigator.onLine ? 'info' : 'error'
      );
    }
  } finally {
    state.loadingFiles = false;
    renderAllViews();
  }
}

async function openAnyFile(file, explicitPage = null, { searchQuery = '' } = {}) {
  const cleanSearch = String(searchQuery || '').trim();
  if (file?.source === 'local') {
    const bytes = localPdfBytesMap.get(file.id);
    if (!bytes) {
      showToast('Selecione novamente esse PDF local pelo botão "PDF local".', 'info');
      return;
    }
    const targetPage = explicitPage || state.progressMap[file.id]?.lastPage || 1;
    const currentReaderState = readerView.getState();
    if (currentReaderState.file?.id === file.id && currentReaderState.totalPages > 0) {
      switchTab('reader');
      if (explicitPage) {
        await readerView.jumpToPage(targetPage);
      }
      if (cleanSearch.length >= 2) {
        readerView.searchAndJumpToTerm(cleanSearch, { autoJump: !explicitPage });
      }
      return;
    }
    switchTab('reader');
    readerView.setPendingFile(file, targetPage);
    await readerView.loadBytes(file, new Uint8Array(bytes), targetPage, getHighlightsForFile(file.id));
    if (cleanSearch.length >= 2) {
      readerView.searchAndJumpToTerm(cleanSearch, { autoJump: !explicitPage });
    }
    return;
  }
  await openDrivePdf(file, explicitPage, { searchQuery: cleanSearch });
}

function shouldUseProxyForFile(file) {
  if (!file) return true;
  if (file.source === 'proxy') return true;
  if (!state.isAdmin) return true;
  // Para o Admin: arquivos da pasta compartilhada principal usam o proxy (zero OAuth!);
  // apenas pastas extras externas exigem Drive OAuth se ainda não estiverem em cache.
  return file.inMainFolder !== false;
}

async function openDrivePdf(file, explicitPage = null, { searchQuery = '' } = {}) {
  const cleanSearch = String(searchQuery || '').trim();
  const savedProgress = state.progressMap[file.id];
  const targetPage = explicitPage || (cleanSearch.length >= 2 ? 1 : savedProgress?.lastPage || 1);

  const currentReaderState = readerView.getState();
  if (currentReaderState.file?.id === file.id && currentReaderState.totalPages > 0) {
    switchTab('reader');
    if (explicitPage) {
      await readerView.jumpToPage(targetPage);
    }
    if (cleanSearch.length >= 2) {
      readerView.searchAndJumpToTerm(cleanSearch, { autoJump: !explicitPage });
    }
    return;
  }

  switchTab('reader');
  readerView.setPendingFile(file, targetPage);

  const cachedBytes = await getCachedPdfBytes(file.id, file.modifiedTime || '');
  if (cachedBytes) {
    readerView.showLoading(
      `Abrindo "${file.name}"`,
      cleanSearch.length >= 2
        ? `Carregando do cache e localizando “${cleanSearch}”...`
        : 'Carregando do cache local do dispositivo...',
      75
    );
    state.pendingOpenAfterReconnect = null;
    await readerView.loadBytes(file, cachedBytes, targetPage, getHighlightsForFile(file.id));
    if (cleanSearch.length >= 2) {
      readerView.searchAndJumpToTerm(cleanSearch, { autoJump: !explicitPage });
    }
    return;
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    readerView.showError(
      'Livro ainda não disponível sem internet',
      'Você está offline e este PDF ainda não foi baixado neste dispositivo. Abra livros marcados como "Em cache" ou carregue um PDF local.'
    );
    return;
  }

  const useProxy = shouldUseProxyForFile(file);
  readerView.showLoading(
    `Baixando "${file.name}"`,
    cleanSearch.length >= 2
      ? `Baixando livro para ir direto à página de “${cleanSearch}”...`
      : useProxy
        ? 'Baixando pelo servidor seguro (Firebase)...'
        : 'Conectando ao Google Drive...',
    10
  );

  try {
    const progressCb = ({ loaded, total, percent }) => {
      const mbLoaded = (loaded / (1024 * 1024)).toFixed(1);
      const subtitle = total
        ? `${mbLoaded} MB de ${(total / (1024 * 1024)).toFixed(1)} MB (${percent}%)`
        : `${mbLoaded} MB baixados...`;
      readerView.showLoading(`Baixando "${file.name}"`, subtitle, percent ?? 45);
    };

    const bytes = useProxy
      ? await downloadProxyPdfBytes(file.id, { onProgress: progressCb })
      : await downloadPdfBytes(file.id, {
          clientId: state.config.googleClientId,
          interactive: !hasValidAccessToken(),
          hint: getDriveHintEmail(),
          onProgress: progressCb,
        });

    saveCachedPdfBytes(file, bytes)
      .then(() => listCachedPdfIds())
      .then((ids) => {
        state.cachedPdfIds = ids;
        renderAllViews();
      })
      .catch(() => {});

    if (!useProxy) {
      state.driveConnected = hasValidAccessToken();
      state.driveExpired = false;
    }
    state.pendingOpenAfterReconnect = null;
    await readerView.loadBytes(file, bytes, targetPage, getHighlightsForFile(file.id));
    if (cleanSearch.length >= 2) {
      readerView.searchAndJumpToTerm(cleanSearch, { autoJump: !explicitPage });
    }
  } catch (err) {
    if (
      !useProxy &&
      err instanceof DriveAuthError &&
      (err.code === 'AUTH_EXPIRED' || err.code === 'NOT_AUTHENTICATED' || err.code === 'POPUP_BLOCKED')
    ) {
      state.driveConnected = false;
      state.driveExpired = true;
      state.pendingOpenAfterReconnect = { file, targetPage };
      updateReconnectBanner();

      readerView.showError(
        'Conecte o Google Drive para baixar este PDF',
        `Clique em "Reconectar Drive" para baixar "${file.name}" na página ${targetPage}. Depois disso ele ficará salvo em cache local neste dispositivo.`,
        { showReconnect: true }
      );
      return;
    }

    readerView.showError(
      'Erro ao baixar o PDF',
      err?.message || 'Verifique sua conexão e tente novamente.',
      { onRetry: () => openDrivePdf(file, targetPage, { searchQuery: cleanSearch }) }
    );
  }
}

async function openLocalPdf(fileObject) {
  const fileMeta = {
    id: `local_${fileObject.name}_${fileObject.size}`,
    name: fileObject.name,
    size: fileObject.size,
    source: 'local',
  };

  const savedPage = state.progressMap[fileMeta.id]?.lastPage || 1;
  switchTab('reader');
  readerView.setPendingFile(fileMeta, savedPage);
  readerView.showLoading(`Abrindo "${fileObject.name}"`, 'Lendo arquivo local...', 40);

  try {
    const buffer = await fileObject.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    localPdfBytesMap.set(fileMeta.id, bytes);

    // Mantém o PDF local visível na Biblioteca durante a sessão (permite indexar e testar busca!)
    if (!state.localSessionFiles.some((f) => f.id === fileMeta.id)) {
      state.localSessionFiles = [fileMeta, ...state.localSessionFiles];
    }

    await readerView.loadBytes(fileMeta, new Uint8Array(bytes), savedPage, getHighlightsForFile(fileMeta.id));
    showToast(`Documento "${fileObject.name}" aberto.`, 'success');
  } catch (err) {
    readerView.showError('Erro ao abrir PDF local', err?.message || 'Arquivo PDF inválido.');
  }
}

function handlePageChanged({ file, page, totalPages }) {
  if (!file?.id) return;

  const existingTags = state.progressMap[file.id]?.tags;
  state.progressMap[file.id] = {
    ...(state.progressMap[file.id] || {}),
    fileId: file.id,
    fileName: file.name,
    lastPage: page,
    totalPages,
    updatedAt: { seconds: Math.floor(Date.now() / 1000) },
  };
  saveLocalProgressMap(state.progressMap);
  updateReconnectBanner();

  if (state.user && (file.source === 'drive' || file.source === 'proxy')) {
    window.clearTimeout(progressSaveTimer);
    progressSaveTimer = window.setTimeout(() => {
      saveDocumentProgress(state.user.uid, {
        fileId: file.id,
        fileName: file.name,
        lastPage: page,
        totalPages,
        ...(Array.isArray(existingTags) ? { tags: existingTags } : {}),
      }).catch((err) => {
        console.warn('[main] Não foi possível sincronizar última página no Firestore:', err?.message || err);
      });
    }, 800);
  }
}

// ============================================================================
// Etapa 3: Indexação em Lotes (IndexedDB), Busca Rápida e Tópicos/Tags
// ============================================================================

async function handleIndexPdf(file) {
  if (!file?.id || state.indexingState) return;

  activeIndexAbortController = new AbortController();
  const signal = activeIndexAbortController.signal;

  state.indexingState = {
    fileId: file.id,
    currentPage: 0,
    totalPages: 0,
    percent: 4,
    stage: 'Preparando PDF...',
  };
  libraryView.refreshDynamic(buildViewState());

  try {
    let bytes = null;
    if (file.source === 'local') {
      bytes = localPdfBytesMap.get(file.id) || null;
      if (!bytes) {
        throw new Error('Reabra este PDF local para indexar.');
      }
    } else {
      bytes = await getCachedPdfBytes(file.id, file.modifiedTime || '');
      if (!bytes) {
        const useProxy = shouldUseProxyForFile(file);
        state.indexingState.stage = useProxy ? 'Baixando do servidor...' : 'Baixando do Drive...';
        libraryView.refreshDynamic(buildViewState());

        const onProgress = ({ percent }) => {
          if (!state.indexingState) return;
          state.indexingState.stage = useProxy ? 'Baixando do servidor...' : 'Baixando do Drive...';
          state.indexingState.percent = Math.min(25, Math.round((percent || 20) * 0.25));
          libraryView.refreshDynamic(buildViewState());
        };

        bytes = useProxy
          ? await downloadProxyPdfBytes(file.id, { onProgress })
          : await downloadPdfBytes(file.id, {
              clientId: state.config.googleClientId,
              interactive: !hasValidAccessToken(),
              hint: getDriveHintEmail(),
              onProgress,
            });

        await saveCachedPdfBytes(file, bytes);
        state.cachedPdfIds = await listCachedPdfIds();
        if (!useProxy) {
          state.driveConnected = hasValidAccessToken();
          state.driveExpired = false;
        }
      }
    }

    const meta = await indexPdfInBatches(file, bytes, {
      signal,
      captureCover: !state.coversMap[file.id],
      onCoverCaptured: (fileId, dataUrl) => {
        if (!fileId || !dataUrl) return;
        state.coversMap[fileId] = dataUrl;
        savePdfCover(fileId, dataUrl).catch(() => {});
      },
      onProgress: ({ currentPage, totalPages, percent }) => {
        state.indexingState = {
          fileId: file.id,
          currentPage,
          totalPages,
          percent,
          stage: 'Indexando páginas em lotes...',
        };
        libraryView.refreshDynamic(buildViewState());
      },
    });

    state.indexedDocs[file.id] = meta;
    showToast(`"${file.name}" indexado (${meta.totalPages} páginas prontas para busca).`, 'success');
  } catch (err) {
    if (err?.name === 'AbortError') {
      showToast('Indexação cancelada.', 'info');
    } else if (err instanceof DriveAuthError) {
      state.driveConnected = false;
      state.driveExpired = true;
      updateReconnectBanner();
      showToast('Conecte o Google Drive para baixar e indexar este PDF.', 'error');
    } else {
      console.error('[main] Erro ao indexar PDF:', err);
      showToast(err?.message || 'Não foi possível indexar este PDF.', 'error');
    }
  } finally {
    activeIndexAbortController = null;
    state.indexingState = null;
    renderAllViews();
  }
}

function handleCancelIndexing() {
  if (activeIndexAbortController) {
    activeIndexAbortController.abort();
  }
}

async function handleIndexAllPdfs() {
  if (state.indexingState || state.batchIndexState) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    showToast('Conecte-se à internet para baixar e indexar os livros pendentes.', 'info');
    return;
  }

  const combined = [...(state.localSessionFiles || []), ...(state.files || [])];
  const queue = combined.filter((file) => {
    if (!file?.id) return false;
    if (file.source === 'local' && !localPdfBytesMap.get(file.id)) return false;
    const meta = state.indexedDocs?.[file.id];
    return !meta || meta.partial === true;
  });

  if (queue.length === 0) {
    showToast('Todos os livros da biblioteca já estão indexados!', 'success');
    return;
  }

  activeIndexAbortController = new AbortController();
  const signal = activeIndexAbortController.signal;
  let completed = 0;
  let failed = 0;

  try {
    for (let i = 0; i < queue.length; i += 1) {
      if (signal.aborted) break;
      const file = queue[i];
      const currentIndex = i + 1;

      const updateBatchUi = ({ stage, currentPage = 0, totalPages = 0, percent = 0 }) => {
        state.indexingState = {
          fileId: file.id,
          currentPage,
          totalPages,
          percent,
          stage,
        };
        state.batchIndexState = {
          currentIndex,
          totalBooks: queue.length,
          completed,
          failed,
          fileId: file.id,
          fileName: file.name,
          currentPage,
          totalPages,
          percent,
          stage,
        };
        libraryView.refreshDynamic(buildViewState());
      };

      updateBatchUi({ stage: 'Preparando livro...', percent: 2 });

      try {
        let bytes = null;
        if (file.source === 'local') {
          bytes = localPdfBytesMap.get(file.id) || null;
        } else {
          bytes = await getCachedPdfBytes(file.id, file.modifiedTime || '');
          if (!bytes) {
            const useProxy = shouldUseProxyForFile(file);
            updateBatchUi({ stage: useProxy ? 'Baixando do servidor...' : 'Baixando do Drive...', percent: 6 });

            const onProgress = ({ percent }) => {
              if (signal.aborted) return;
              updateBatchUi({
                stage: useProxy ? 'Baixando do servidor...' : 'Baixando do Drive...',
                percent: Math.min(20, Math.round((percent || 15) * 0.2)),
              });
            };

            bytes = useProxy
              ? await downloadProxyPdfBytes(file.id, { onProgress })
              : await downloadPdfBytes(file.id, {
                  clientId: state.config.googleClientId,
                  interactive: !hasValidAccessToken(),
                  hint: getDriveHintEmail(),
                  onProgress,
                });
          }
        }

        if (signal.aborted) break;
        if (!bytes) {
          failed += 1;
          continue;
        }

        const meta = await indexPdfInBatches(file, bytes, {
          signal,
          captureCover: !state.coversMap[file.id],
          onCoverCaptured: (fileId, dataUrl) => {
            if (!fileId || !dataUrl) return;
            state.coversMap[fileId] = dataUrl;
            savePdfCover(fileId, dataUrl).catch(() => {});
          },
          onProgress: ({ currentPage, totalPages, percent }) => {
            updateBatchUi({
              stage: 'Extraindo texto...',
              currentPage,
              totalPages,
              percent: Math.max(20, Math.min(100, Math.round(20 + percent * 0.8))),
            });
          },
        });

        bytes = null;
        state.indexedDocs[file.id] = meta;
        completed += 1;

        // Pausa curta entre livros para o navegador liberar RAM no celular
        await new Promise((r) => window.setTimeout(r, 60));
      } catch (err) {
        if (err?.name === 'AbortError' || signal.aborted) {
          break;
        }
        console.warn(`[main] Livro ignorado na indexação em lote (${file.name}):`, err?.message || err);
        failed += 1;
      }
    }

    if (signal.aborted) {
      showToast(
        completed > 0
          ? `Indexação pausada: ${completed} ${completed === 1 ? 'livro salvo' : 'livros salvos'}. Clique novamente em "Indexar todos" para continuar.`
          : 'Indexação em lote cancelada.',
        'info'
      );
    } else if (failed > 0) {
      showToast(
        `Indexação concluída: ${completed} ${completed === 1 ? 'livro indexado' : 'livros indexados'} (${failed} ignorado(s)).`,
        'success'
      );
    } else {
      showToast(
        `Todos os ${completed} livros foram indexados e estão prontos para busca instantânea!`,
        'success'
      );
    }
  } finally {
    activeIndexAbortController = null;
    state.indexingState = null;
    state.batchIndexState = null;
    renderAllViews();
  }
}

async function handleOpenSearchHit(hit) {
  if (!hit?.fileId) return;
  const combined = [...state.localSessionFiles, ...state.files];
  const matched = combined.find((f) => f.id === hit.fileId);
  const searchOpt = hit.searchQuery ? { searchQuery: hit.searchQuery } : {};

  if (matched) {
    await openAnyFile(matched, hit.pageNumber, searchOpt);
    return;
  }

  if (String(hit.fileId).startsWith('local_')) {
    showToast('Abra novamente esse PDF local para visualizar a página encontrada.', 'info');
    return;
  }

  await openDrivePdf(
    { id: hit.fileId, name: hit.fileName || 'Documento.pdf', source: 'proxy', inMainFolder: true },
    hit.pageNumber,
    searchOpt
  );
}

function handleEditDocumentTags(file) {
  const existing = state.progressMap[file.id] || {};
  const currentTags = Array.isArray(existing.tags) ? existing.tags : [];

  openDocumentTagsModal(modalRoot, {
    file,
    currentTags,
    onSave: async (nextTags) => {
      const lastPage = Math.max(1, Number(existing.lastPage) || 1);
      const totalPages = Math.max(lastPage, Number(existing.totalPages) || lastPage);

      state.progressMap[file.id] = {
        ...existing,
        fileId: file.id,
        fileName: file.name,
        lastPage,
        totalPages,
        tags: nextTags,
        updatedAt: { seconds: Math.floor(Date.now() / 1000) },
      };
      saveLocalProgressMap(state.progressMap);

      if (state.user && (file.source === 'drive' || file.source === 'proxy')) {
        await saveDocumentProgress(state.user.uid, {
          fileId: file.id,
          fileName: file.name,
          lastPage,
          totalPages,
          tags: nextTags,
        });
        showToast('Tópicos sincronizados no Firestore.', 'success');
      } else {
        showToast('Tópicos salvos.', 'success');
      }
      renderAllViews();
    },
  });
}

// ============================================================================
// Grifos, Notas Livres e Cadernos Personalizados (Firestore + fallback local)
// ============================================================================

async function persistNewHighlight(draft, { color, note = '', notebookId = '', selectedText, entryType = 'highlight' }) {
  const effectiveFileId = entryType === 'manual' ? '__manual__' : draft.fileId;
  const effectiveText = selectedText !== undefined ? selectedText : draft.selectedText;
  const isLocalFile = String(effectiveFileId || '').startsWith('local_');
  const nowSec = Math.floor(Date.now() / 1000);
  const id = generateHighlightId();

  const itemRecord = {
    id,
    fileId: effectiveFileId,
    pageNumber: entryType === 'manual' ? 1 : draft.pageNumber || 1,
    selectedText: effectiveText,
    contextBefore: draft.contextBefore || '',
    contextAfter: draft.contextAfter || '',
    color: color || 'yellow',
    note: String(note || '').trim(),
    notebookId: String(notebookId || '').trim(),
    entryType,
    createdAt: { seconds: nowSec },
    updatedAt: { seconds: nowSec },
  };

  if (state.user && !isLocalFile) {
    try {
      await createHighlight(state.user.uid, {
        id,
        fileId: effectiveFileId,
        pageNumber: itemRecord.pageNumber,
        selectedText: effectiveText,
        contextBefore: itemRecord.contextBefore,
        contextAfter: itemRecord.contextAfter,
        color: itemRecord.color,
        note: itemRecord.note,
        notebookId: itemRecord.notebookId,
        entryType,
      });
      // Atualização otimista imediata para marcar o PDF no mesmo instante sem esperar round-trip do snapshot
      if (!state.cloudHighlights.some((h) => h.id === id)) {
        state.cloudHighlights = [itemRecord, ...state.cloudHighlights];
      }
      renderAllViews();
      showToast(
        entryType === 'manual'
          ? 'Nota adicionada ao caderno no Firestore.'
          : note?.trim()
            ? 'Grifo e nota salvos no Firestore.'
            : 'Grifo sincronizado no Firestore.',
        'success'
      );
      return id;
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      notifyFirestoreRulesUpdateNeeded();
    }
  }

  state.localHighlights = [itemRecord, ...state.localHighlights];
  saveLocalHighlights(state.localHighlights);
  renderAllViews();
  showToast(entryType === 'manual' ? 'Nota salva no caderno.' : 'Grifo salvo localmente.', 'success');
  return id;
}

async function persistUpdateHighlight(highlight, { color, note, notebookId, selectedText }) {
  const isLocal = state.localHighlights.some((h) => h.id === highlight.id);
  const nowSec = Math.floor(Date.now() / 1000);
  const updated = {
    ...highlight,
    ...(color !== undefined ? { color } : {}),
    ...(note !== undefined ? { note: String(note || '').trim() } : {}),
    ...(notebookId !== undefined ? { notebookId: String(notebookId || '').trim() } : {}),
    ...(selectedText !== undefined && selectedText.trim() ? { selectedText: selectedText.trim() } : {}),
    updatedAt: { seconds: nowSec },
  };

  if (state.user && !isLocal) {
    try {
      await updateHighlight(state.user.uid, highlight.id, { color, note, notebookId, selectedText });
      state.cloudHighlights = state.cloudHighlights.map((h) => (h.id === highlight.id ? updated : h));
      renderAllViews();
      showToast('Alterações salvas no Firestore.', 'success');
      return highlight.id;
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      notifyFirestoreRulesUpdateNeeded();
    }
  }

  const existsLocal = state.localHighlights.some((h) => h.id === highlight.id);
  if (existsLocal) {
    state.localHighlights = state.localHighlights.map((h) => (h.id === highlight.id ? updated : h));
  } else {
    state.localHighlights = [updated, ...state.localHighlights];
  }
  saveLocalHighlights(state.localHighlights);
  renderAllViews();
  showToast('Item atualizado.', 'success');
  return highlight.id;
}

async function persistDeleteHighlight(highlightId) {
  const existing = getAllHighlights().find((h) => h.id === highlightId) || null;
  const isLocal = state.localHighlights.some((h) => h.id === highlightId);
  const isCloud = state.cloudHighlights.some((h) => h.id === highlightId);

  if (existing) {
    const trashEntry = {
      ...existing,
      deletedAt: Date.now(),
    };
    state.localTrash = [trashEntry, ...state.localTrash.filter((t) => t.id !== highlightId)];
    saveLocalTrash(state.localTrash);
  }

  if (state.user && isCloud) {
    await deleteHighlight(state.user.uid, highlightId);
    state.cloudHighlights = state.cloudHighlights.filter((h) => h.id !== highlightId);
  }
  if (isLocal) {
    state.localHighlights = state.localHighlights.filter((h) => h.id !== highlightId);
    saveLocalHighlights(state.localHighlights);
  }
  renderAllViews();
  showToast('Item movido para a Lixeira do Caderno.', 'info');
}

async function handleRestoreFromTrash(trashItem) {
  if (!trashItem) return;
  const isManual = trashItem.entryType === 'manual' || trashItem.fileId === '__manual__';
  const newId = await persistNewHighlight(
    {
      fileId: trashItem.fileId || '__manual__',
      pageNumber: trashItem.pageNumber || 1,
      selectedText: trashItem.selectedText || '',
      contextBefore: trashItem.contextBefore || '',
      contextAfter: trashItem.contextAfter || '',
    },
    {
      color: trashItem.color || 'yellow',
      note: trashItem.note || '',
      notebookId: trashItem.notebookId || '',
      selectedText: trashItem.selectedText || '',
      entryType: isManual ? 'manual' : 'highlight',
    }
  );

  // Preserva conteúdo rico/S-Pen se a nota restaurada tinha dados no IndexedDB
  if (isManual && newId && trashItem.id && trashItem.id !== newId) {
    const uid = state.user?.uid || '';
    const oldRich = await loadRichNote(trashItem.id, uid, state.isAdmin);
    if (oldRich) {
      await saveRichNote(newId, oldRich, uid);
      state.richNoteMeta = await listRichNoteMeta(uid, state.isAdmin);
    }
  }

  state.localTrash = state.localTrash.filter((t) => t.id !== trashItem.id);
  saveLocalTrash(state.localTrash);
  renderAllViews();
  showToast('Item restaurado da Lixeira.', 'success');
}

function handlePermanentDeleteTrash(trashId) {
  const uid = state.user?.uid || '';
  state.localTrash = state.localTrash.filter((t) => t.id !== trashId);
  saveLocalTrash(state.localTrash);
  deleteRichNote(trashId)
    .then(() => listRichNoteMeta(uid, state.isAdmin))
    .then((meta) => {
      state.richNoteMeta = meta || {};
      renderAllViews();
    })
    .catch(() => renderAllViews());
  showToast('Item excluído permanentemente.', 'info');
}

function handleEmptyTrash() {
  const uid = state.user?.uid || '';
  const idsToDelete = state.localTrash.map((t) => t.id);
  state.localTrash = [];
  saveLocalTrash([]);
  Promise.all(idsToDelete.map((id) => deleteRichNote(id)))
    .then(() => listRichNoteMeta(uid, state.isAdmin))
    .then((meta) => {
      state.richNoteMeta = meta || {};
      renderAllViews();
    })
    .catch(() => renderAllViews());
  showToast('Lixeira esvaziada.', 'info');
}

async function persistCreateNotebook(
  { name, description = '', color = 'green', parentId = '' },
  { selectInNotebookView = true } = {}
) {
  if (!canCurrentUserAnnotate()) {
    throw new Error('Seu perfil é Somente Leitor.');
  }
  const id = generateNotebookId();
  const cleanParentId = String(parentId || '').trim();
  const nowSec = Math.floor(Date.now() / 1000);
  const createdNb = {
    id,
    name,
    description: description || '',
    color: color || 'green',
    ...(cleanParentId ? { parentId: cleanParentId } : {}),
    createdAt: { seconds: nowSec },
    updatedAt: { seconds: nowSec },
  };
  const labelKind = cleanParentId ? 'Subpasta' : 'Pasta';

  if (state.user) {
    try {
      await createNotebook(state.user.uid, { id, name, description, color, parentId: cleanParentId });
      if (!state.cloudNotebooks.some((n) => n.id === id)) {
        state.cloudNotebooks = [createdNb, ...state.cloudNotebooks];
      }
      if (selectInNotebookView) notebookView.selectNotebook(id);
      renderAllViews();
      showToast(`${labelKind} "${name}" criada${state.isOffline ? ' (offline — será sincronizada)' : ' no Firestore'}.`, 'success');
      return createdNb;
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      notifyFirestoreRulesUpdateNeeded();
    }
  }

  state.localNotebooks = [createdNb, ...state.localNotebooks];
  saveLocalNotebooks(state.localNotebooks);
  if (selectInNotebookView) notebookView.selectNotebook(id);
  renderAllViews();
  showToast(`${labelKind} "${name}" criada.`, 'success');
  return createdNb;
}

async function persistUpdateNotebook(notebook, { name, description, color, parentId }) {
  if (!canCurrentUserAnnotate()) return;
  const cleanParentId = parentId !== undefined ? String(parentId || '').trim() : (notebook.parentId || '');
  const isCloud = state.cloudNotebooks.some((n) => n.id === notebook.id);
  if (state.user && isCloud) {
    try {
      await updateNotebook(state.user.uid, notebook.id, { name, description, color, parentId: cleanParentId });
      state.cloudNotebooks = state.cloudNotebooks.map((n) =>
        n.id === notebook.id
          ? { ...n, name, description, color, parentId: cleanParentId }
          : n
      );
      renderAllViews();
      showToast(`Pasta "${name}" atualizada.`, 'success');
      return;
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      notifyFirestoreRulesUpdateNeeded();
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  state.localNotebooks = state.localNotebooks.map((n) =>
    n.id === notebook.id
      ? { ...n, name, description, color, parentId: cleanParentId, updatedAt: { seconds: nowSec } }
      : n
  );
  saveLocalNotebooks(state.localNotebooks);
  renderAllViews();
  showToast(`Pasta "${name}" atualizada.`, 'success');
}

async function persistDeleteNotebook(notebookId) {
  if (!canCurrentUserAnnotate()) return;

  // Se a pasta excluída tiver subpastas, promove-as para pastas raiz para não perder nenhuma organização
  const childFolders = getAllNotebooks().filter((n) => n.parentId === notebookId);
  for (const child of childFolders) {
    const isChildCloud = state.cloudNotebooks.some((n) => n.id === child.id);
    if (state.user && isChildCloud) {
      updateNotebook(state.user.uid, child.id, { parentId: '' }).catch(() => {});
    }
  }
  state.cloudNotebooks = state.cloudNotebooks
    .filter((n) => n.id !== notebookId)
    .map((n) => (n.parentId === notebookId ? { ...n, parentId: '' } : n));

  const isCloud = state.cloudNotebooks.some((n) => n.id === notebookId) || Boolean(state.user);
  if (state.user && isCloud) {
    await deleteNotebook(state.user.uid, notebookId).catch(() => {});
  }
  state.localNotebooks = state.localNotebooks
    .filter((n) => n.id !== notebookId)
    .map((n) => (n.parentId === notebookId ? { ...n, parentId: '' } : n));
  saveLocalNotebooks(state.localNotebooks);

  state.localHighlights = state.localHighlights.map((h) =>
    h.notebookId === notebookId ? { ...h, notebookId: '' } : h
  );
  saveLocalHighlights(state.localHighlights);

  notebookView.selectNotebook('all');
  renderAllViews();
  showToast('Pasta excluída (as notas foram mantidas em "Sem pasta").', 'info');
}

function handleOpenCreateHighlightModal(draft) {
  if (!canCurrentUserAnnotate()) return;
  openHighlightModal(modalRoot, {
    mode: 'create',
    draft,
    notebooks: getAllNotebooks(),
    onCreateNotebook: (payload) => persistCreateNotebook(payload, { selectInNotebookView: false }),
    onSave: async ({ color, note, notebookId }) => {
      await persistNewHighlight(draft, { color, note, notebookId, entryType: 'highlight' });
    },
  });
}

function handleOpenCreateManualNoteModal(defaultNotebookId = '') {
  if (!canCurrentUserAnnotate()) return;
  const uid = state.user?.uid || '';
  openNoteStudioModal(modalRoot, {
    mode: 'create',
    defaultNotebookId,
    notebooks: getAllNotebooks(),
    onCreateNotebook: (payload) => persistCreateNotebook(payload, { selectInNotebookView: false }),
    onSave: async ({
      title,
      plainText,
      htmlContent,
      color,
      notebookId,
      inkStrokes,
      inkDataUrl,
      paperStyle,
      canvasWidth,
      canvasHeight,
    }) => {
      const noteId = await persistNewHighlight(
        { fileId: '__manual__', pageNumber: 1 },
        { color, note: plainText, notebookId, selectedText: title, entryType: 'manual' }
      );
      if (noteId) {
        await saveRichNote(
          noteId,
          {
            htmlContent,
            inkStrokes,
            inkDataUrl,
            paperStyle,
            canvasWidth,
            canvasHeight,
          },
          uid
        );
        state.richNoteMeta = await listRichNoteMeta(uid, state.isAdmin);
        renderAllViews();
      }
    },
  });
}

async function handleOpenEditManualNote(note) {
  if (!canCurrentUserAnnotate() || !note?.id) return;
  const uid = state.user?.uid || '';
  const richData = await loadRichNote(note.id, uid, state.isAdmin);
  openNoteStudioModal(modalRoot, {
    mode: 'edit',
    note,
    richData,
    notebooks: getAllNotebooks(),
    onCreateNotebook: (payload) => persistCreateNotebook(payload, { selectInNotebookView: false }),
    onSave: async ({
      title,
      plainText,
      htmlContent,
      color,
      notebookId,
      inkStrokes,
      inkDataUrl,
      paperStyle,
      canvasWidth,
      canvasHeight,
    }) => {
      await persistUpdateHighlight(note, {
        color,
        note: plainText,
        notebookId,
        selectedText: title,
      });
      await saveRichNote(
        note.id,
        {
          htmlContent,
          inkStrokes,
          inkDataUrl,
          paperStyle,
          canvasWidth,
          canvasHeight,
        },
        uid
      );
      state.richNoteMeta = await listRichNoteMeta(uid, state.isAdmin);
      renderAllViews();
    },
    onDelete: async (hlId) => {
      await persistDeleteHighlight(hlId);
    },
  });
}

function handleOpenEditHighlightModal(highlight, fileMeta) {
  if (!canCurrentUserAnnotate()) return;
  const isManual = highlight?.entryType === 'manual' || highlight?.fileId === '__manual__';
  if (isManual) {
    handleOpenEditManualNote(highlight);
    return;
  }

  openHighlightModal(modalRoot, {
    mode: 'edit',
    highlight,
    draft: { fileName: fileMeta?.name || '' },
    notebooks: getAllNotebooks(),
    onCreateNotebook: (payload) => persistCreateNotebook(payload, { selectInNotebookView: false }),
    onSave: async ({ color, note, notebookId, selectedText }) => {
      await persistUpdateHighlight(highlight, { color, note, notebookId, selectedText });
    },
    onDelete: async (hlId) => {
      await persistDeleteHighlight(hlId);
    },
  });
}

function handleOpenCreateNotebookModal(defaultParentId = '') {
  if (!canCurrentUserAnnotate()) return;
  openNotebookEditorModal(modalRoot, {
    mode: 'create',
    notebooks: getAllNotebooks(),
    defaultParentId: typeof defaultParentId === 'string' ? defaultParentId : '',
    onSave: async (payload) => {
      await persistCreateNotebook(payload);
    },
  });
}

function handleOpenEditNotebookModal(notebook) {
  if (!canCurrentUserAnnotate()) return;
  openNotebookEditorModal(modalRoot, {
    mode: 'edit',
    notebook,
    notebooks: getAllNotebooks(),
    onSave: async (payload) => {
      await persistUpdateNotebook(notebook, payload);
    },
    onDelete: async (nbId) => {
      await persistDeleteNotebook(nbId);
    },
  });
}

async function handleJumpToHighlight(highlight, resolvedFileName) {
  const currentReader = readerView.getState();

  if (currentReader.file?.id === highlight.fileId && currentReader.totalPages > 0) {
    switchTab('reader');
    await readerView.jumpToPage(highlight.pageNumber);
    return;
  }

  if (String(highlight.fileId || '').startsWith('local_')) {
    const localFile = state.localSessionFiles.find((f) => f.id === highlight.fileId);
    if (localFile) {
      await openAnyFile(localFile, highlight.pageNumber);
      return;
    }
    showToast('Abra novamente esse PDF local pelo botão "PDF local" para voltar à página.', 'info');
    switchTab('reader');
    return;
  }

  const matchedDriveFile = state.files.find((f) => f.id === highlight.fileId) || {
    id: highlight.fileId,
    name: resolvedFileName || 'Documento.pdf',
    source: 'drive',
  };

  await openDrivePdf(matchedDriveFile, highlight.pageNumber);
}

function openConfigModal() {
  if (!state.isAdmin) {
    showToast('Apenas o administrador pode alterar as configurações do app.', 'info');
    return;
  }
  openSetupModal(modalRoot, state.config, {
    onToast: showToast,
    onSave: async (nextConfig) => {
      const folderChanged = nextConfig.driveFolderId && nextConfig.driveFolderId !== state.config.driveFolderId;
      state.config = saveAppConfig(nextConfig);
      if (folderChanged) {
        state.files = loadCachedDriveCatalog(`${getEffectiveDriveFolderId()}_${state.user?.uid || 'pub'}`);
      }

      if (state.user && state.config.driveFolderId) {
        saveUserPreferences(state.user.uid, {
          driveFolderId: state.config.driveFolderId,
          driveFolderName: state.config.driveFolderName,
        }).catch(() => {});
      }

      if (isGoogleDriveConfigured(state.config)) {
        initGoogleDriveAuth(state.config.googleClientId);
      }

      await bootstrapFirebase();
      showToast('Configurações salvas.', 'success');

      if (state.driveConnected && getEffectiveDriveFolderId()) {
        await refreshDriveFiles();
      } else {
        renderAllViews();
      }
    },
  });
}

function openAdminUsersPanel() {
  if (!state.isAdmin) {
    showToast('Apenas o administrador tem acesso à gestão de usuários.', 'error');
    return;
  }

  openAdminUsersModal(modalRoot, {
    users: state.allowedUsers,
    sharedFolderId: getEffectiveDriveFolderId(),
    onSaveUser: async (payload) => {
      await upsertAllowedUser(payload);
      showToast(
        payload.isEdit ? `Usuário ${payload.email} atualizado.` : `Usuário ${payload.email} autorizado!`,
        'success'
      );
    },
    onToggleActive: async (email, nextActive) => {
      await toggleAllowedUserActive(email, nextActive);
      showToast(nextActive ? `Acesso de ${email} reativado.` : `Acesso de ${email} pausado.`, 'info');
    },
    onDeleteUser: async (email) => {
      await deleteAllowedUser(email);
      showToast(`Usuário ${email} removido da lista de acesso.`, 'info');
    },
  });
}

function openProfileModal() {
  if (!state.user) return;
  openUserProfileModal(modalRoot, {
    user: state.user,
    role: state.userRole,
    profile: state.userProfile,
    stats: {
      docsRead: Object.keys(state.progressMap || {}).length,
      highlights: getAllHighlights().length,
      notebooks: getAllNotebooks().length,
    },
    onSaveProfile: async (payload) => {
      await saveUserProfile(state.user.uid, payload);
      state.userProfile = { ...(state.userProfile || {}), ...payload };
      renderAllViews();
      showToast('Perfil exclusivo atualizado.', 'success');
    },
    onSignOut: handleSignOut,
  });
}

async function syncUserCloudData(user) {
  if (!user || state.accessStatus !== 'allowed') return;

  const canAnnotate = canCurrentUserAnnotate();

  if (unsubscribeHighlights) {
    unsubscribeHighlights();
    unsubscribeHighlights = null;
  }
  if (canAnnotate) {
    unsubscribeHighlights = subscribeUserHighlights(
      user.uid,
      (items) => {
        state.cloudHighlights = items;
        renderAllViews();
      },
      (err) => {
        console.warn('[main] Aviso no listener de grifos:', err?.message || err);
      }
    );
  }

  if (unsubscribeNotebooks) {
    unsubscribeNotebooks();
    unsubscribeNotebooks = null;
  }
  if (canAnnotate) {
    unsubscribeNotebooks = subscribeUserNotebooks(
      user.uid,
      (items) => {
        state.cloudNotebooks = items;
        renderAllViews();
      },
      (err) => {
        if (isPermissionDeniedError(err)) {
          console.info('[main] Aguardando publicação das regras de notebooks no Firestore.');
        } else {
          console.warn('[main] Aviso no listener de cadernos:', err?.message || err);
        }
      }
    );
  }

  if (unsubscribeAllowedUsers) {
    unsubscribeAllowedUsers();
    unsubscribeAllowedUsers = null;
  }
  if (state.isAdmin) {
    unsubscribeAllowedUsers = subscribeAllowedUsers(
      (items) => {
        state.allowedUsers = items;
      },
      (err) => {
        if (isPermissionDeniedError(err)) {
          console.info('[main] Publique o firestore.rules atualizado para gerenciar allowedUsers.');
        }
      }
    );
  }

  try {
    const [prefs, cloudProgress, profile, richMeta] = await Promise.all([
      loadUserPreferences(user.uid).catch(() => null),
      loadAllDocumentProgress(user.uid).catch(() => ({})),
      loadUserProfile(user.uid).catch(() => null),
      listRichNoteMeta(user.uid, state.isAdmin).catch(() => ({})),
    ]);

    state.userProfile = profile || null;
    state.richNoteMeta = richMeta || {};

    if (state.isAdmin) {
      if (prefs?.driveFolderId && !state.config.driveFolderId) {
        state.config = saveAppConfig({
          driveFolderId: prefs.driveFolderId,
          driveFolderName: prefs.driveFolderName || '',
        });
      } else if (!prefs?.driveFolderId && state.config.driveFolderId) {
        saveUserPreferences(user.uid, {
          driveFolderId: state.config.driveFolderId,
          driveFolderName: state.config.driveFolderName || '',
        }).catch(() => {});
      }
    }

    if (cloudProgress && Object.keys(cloudProgress).length > 0) {
      state.progressMap = {
        ...state.progressMap,
        ...cloudProgress,
      };
      saveLocalProgressMap(state.progressMap);
    }

    renderAllViews();
  } catch (err) {
    console.warn('[main] Aviso ao sincronizar Firestore:', err?.message || err);
    showToast('Conectado ao Firebase. Verifique se o Firestore e as Security Rules já foram publicados.', 'info');
  }
}

async function hydrateOfflineCachedSession(cached) {
  if (!cached?.uid || !cached?.email) return false;
  state.user = {
    uid: cached.uid,
    email: cached.email,
    displayName: cached.displayName || '',
    photoURL: cached.photoURL || '',
    isOfflineFallback: true,
  };
  state.accessStatus = 'allowed';
  state.accessReason = 'offline_cache';
  state.userRole = cached.role || 'student';
  state.isAdmin = Boolean(cached.isAdmin);

  const migrateLegacy = state.isAdmin;
  state.progressMap = loadLocalProgressMap(cached.uid, migrateLegacy);
  state.localHighlights = canCurrentUserAnnotate() ? loadLocalHighlights(cached.uid, migrateLegacy) : [];
  state.localNotebooks = canCurrentUserAnnotate() ? loadLocalNotebooks(cached.uid, migrateLegacy) : [];
  state.localTrash = canCurrentUserAnnotate() ? loadLocalTrash(cached.uid, migrateLegacy) : [];

  const effectiveFolder = getEffectiveDriveFolderId();
  const scopedCatalog = loadCachedDriveCatalog(`${effectiveFolder}_${cached.uid}`);
  state.files = scopedCatalog.length > 0 ? scopedCatalog : state.isAdmin ? loadCachedDriveCatalog(effectiveFolder) : [];
  state.richNoteMeta = await listRichNoteMeta(cached.uid, state.isAdmin).catch(() => ({}));
  renderAllViews();
  return true;
}

async function evaluateAndHydrateUser(user) {
  if (!user) {
    // Se estamos offline e havia uma sessão já autorizada neste aparelho, mantém acesso offline
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const cached = loadCachedOfflineSession();
      if (cached) {
        await hydrateOfflineCachedSession(cached);
        return;
      }
    }
    clearUserSessionData();
    state.user = null;
    state.accessStatus = 'unauthenticated';
    state.accessReason = '';
    renderAllViews();
    return;
  }

  state.user = user;
  state.accessStatus = 'checking';
  state.accessReason = '';
  renderAllViews();

  let access = await checkUserAccess(user);
  // Evita corrida se o usuário deslogou enquanto verificava
  if (!state.user || state.user.uid !== user.uid) return;

  // Fallback offline seguro: se a verificação na rede falhou por falta de internet, usa a sessão autorizada salva neste dispositivo
  if (!access.allowed && (access.reason === 'error' || (typeof navigator !== 'undefined' && !navigator.onLine))) {
    const cached = loadCachedOfflineSession();
    const userEmail = String(user.email || '').toLowerCase();
    if (cached && cached.uid === user.uid && cached.email === userEmail) {
      access = {
        allowed: true,
        role: cached.role || 'student',
        isAdmin: Boolean(cached.isAdmin),
        reason: 'offline_cache',
      };
    }
  }

  if (!access.allowed) {
    clearUserSessionData();
    state.user = user;
    state.accessStatus = 'denied';
    state.accessReason = access.reason || 'not_invited';
    renderAllViews();
    return;
  }

  saveCachedOfflineSession(user, access);

  state.accessStatus = 'allowed';
  state.accessReason = access.reason;
  state.userRole = access.role;
  state.isAdmin = Boolean(access.isAdmin);

  // Carrega dados locais estritamente isolados para o UID autenticado
  const migrateLegacy = state.isAdmin;
  state.progressMap = loadLocalProgressMap(user.uid, migrateLegacy);
  state.localHighlights = canCurrentUserAnnotate() ? loadLocalHighlights(user.uid, migrateLegacy) : [];
  state.localNotebooks = canCurrentUserAnnotate() ? loadLocalNotebooks(user.uid, migrateLegacy) : [];
  state.localTrash = canCurrentUserAnnotate() ? loadLocalTrash(user.uid, migrateLegacy) : [];

  const effectiveFolder = getEffectiveDriveFolderId();
  const scopedCatalog = loadCachedDriveCatalog(`${effectiveFolder}_${user.uid}`);
  state.files = scopedCatalog.length > 0 ? scopedCatalog : state.isAdmin ? loadCachedDriveCatalog(effectiveFolder) : [];

  renderAllViews();
  await Promise.all([
    syncUserCloudData(user),
    refreshProxyLibrary({ forceRefresh: false, silent: state.files.length > 0 || state.isOffline }),
  ]);
}

async function bootstrapFirebase() {
  if (!isFirebaseConfigured(state.config)) {
    state.firebaseReady = false;
    state.user = null;
    state.accessStatus = 'unauthenticated';
    renderAllViews();
    return;
  }

  // Se o app foi aberto sem internet, carrega imediatamente a sessão offline já validada enquanto o SDK inicializa
  let offlineBootTimer = null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cached = loadCachedOfflineSession();
    if (cached) {
      offlineBootTimer = window.setTimeout(() => {
        if (state.accessStatus === 'checking') {
          hydrateOfflineCachedSession(cached);
        }
      }, 1400);
    }
  }

  try {
    const res = await initFirebaseService(state.config.firebaseConfig, async (user) => {
      if (offlineBootTimer) {
        window.clearTimeout(offlineBootTimer);
        offlineBootTimer = null;
      }
      state.firebaseReady = true;
      await evaluateAndHydrateUser(user);
    });
    state.firebaseReady = res.ready;
    renderAllViews();
  } catch (err) {
    if (offlineBootTimer) {
      window.clearTimeout(offlineBootTimer);
      offlineBootTimer = null;
    }
    console.error('[main] Erro ao inicializar Firebase:', err);
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const cached = loadCachedOfflineSession();
      if (cached && (await hydrateOfflineCachedSession(cached))) {
        showToast('Modo offline ativo: livros em cache e notas disponíveis.', 'info');
        return;
      }
    }
    state.firebaseReady = false;
    state.accessStatus = 'unauthenticated';
    showToast('Erro na configuração do Firebase. Verifique o JSON em Configurações.', 'error');
    renderAllViews();
  }
}

// Instantiate Views
const libraryView = createLibraryView(panels.library, {
  onOpenSetup: openConfigModal,
  onFirebaseLogin: handleFirebaseLogin,
  onRefreshProxy: () => refreshProxyLibrary({ forceRefresh: true, silent: false }),
  onConnectDrive: () => handleConnectOrReconnectDrive({ interactive: true }),
  onRefreshDrive: () => refreshProxyLibrary({ forceRefresh: true, silent: false }),
  onOpenFile: (file, opts) => openAnyFile(file, null, opts),
  onOpenLocalFile: openLocalPdf,
  onIndexFile: handleIndexPdf,
  onIndexAllFiles: handleIndexAllPdfs,
  onCancelIndexing: handleCancelIndexing,
  onOpenSearchHit: handleOpenSearchHit,
  onEditDocumentTags: handleEditDocumentTags,
  onRequestProxyCover: async (fileId) => {
    if (!fileId) return '';
    if (state.coversMap[fileId]) return state.coversMap[fileId];
    if (typeof navigator !== 'undefined' && !navigator.onLine) return '';
    const dataUrl = await fetchProxyThumbnailDataUrl(fileId);
    if (dataUrl) {
      state.coversMap[fileId] = dataUrl;
      savePdfCover(fileId, dataUrl).catch(() => {});
    }
    return dataUrl;
  },
  onSearchDriveFullText: async (query, { interactive = false, scope = 'all' } = {}) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('Busca online indisponível sem internet. Os livros indexados localmente continuam pesquisáveis.');
    }
    // Opção B: busca pelo servidor seguro autenticado via Firebase (zero Google OAuth!)
    if (!state.isAdmin || !hasValidAccessToken()) {
      return searchProxyLibrary(query);
    }
    const effectiveFolderId = getEffectiveDriveFolderId();
    const results = await searchDriveFullText(effectiveFolderId, query, {
      scope,
      clientId: state.config.googleClientId,
      interactive,
      hint: getDriveHintEmail(),
    });
    state.driveConnected = hasValidAccessToken();
    state.driveExpired = false;
    return results;
  },
});

const readerView = createReaderView(panels.reader, {
  onBackToLibrary: () => {
    switchTab('library');
    renderAllViews();
  },
  onGoToNotebook: () => {
    if (!canCurrentUserAnnotate()) return;
    switchTab('notebook');
    renderAllViews();
  },
  onCoverCaptured: (fileId, dataUrl) => {
    if (!fileId || !dataUrl) return;
    state.coversMap[fileId] = dataUrl;
    savePdfCover(fileId, dataUrl).catch(() => {});
  },
  onPageChanged: handlePageChanged,
  onReconnectDrive: () => handleConnectOrReconnectDrive({ interactive: true }),
  onOpenLocalFile: openLocalPdf,
  onQuickHighlight: async (draft) => {
    if (!canCurrentUserAnnotate()) return;
    try {
      await persistNewHighlight(draft, { color: draft.color, note: '', entryType: 'highlight' });
    } catch (err) {
      showToast(err?.message || 'Erro ao salvar grifo.', 'error');
    }
  },
  onOpenHighlightNoteModal: handleOpenCreateHighlightModal,
  onEditHighlight: handleOpenEditHighlightModal,
  onToast: showToast,
});

const notebookView = createNotebookView(panels.notebook, {
  onGoToLibrary: () => switchTab('library'),
  onOpenSetup: openConfigModal,
  onCreateNotebook: (parentId = '') => handleOpenCreateNotebookModal(parentId),
  onEditNotebook: handleOpenEditNotebookModal,
  onDeleteNotebook: async (nbId) => {
    try {
      await persistDeleteNotebook(nbId);
    } catch (err) {
      showToast(err?.message || 'Erro ao excluir pasta.', 'error');
    }
  },
  onCreateManualNote: handleOpenCreateManualNoteModal,
  onEditManualNote: handleOpenEditManualNote,
  onAssignHighlightToNotebook: async (hl, nextNotebookId) => {
    try {
      await persistUpdateHighlight(hl, { notebookId: nextNotebookId });
    } catch (err) {
      showToast(err?.message || 'Erro ao mover item para a pasta.', 'error');
    }
  },
  onDeleteHighlight: async (hlId) => {
    try {
      await persistDeleteHighlight(hlId);
    } catch (err) {
      showToast(err?.message || 'Erro ao excluir item.', 'error');
    }
  },
  onRestoreFromTrash: async (item) => {
    try {
      await handleRestoreFromTrash(item);
    } catch (err) {
      showToast(err?.message || 'Erro ao restaurar item.', 'error');
    }
  },
  onPermanentDeleteTrash: handlePermanentDeleteTrash,
  onEmptyTrash: handleEmptyTrash,
  onEditHighlight: handleOpenEditHighlightModal,
  onJumpToHighlight: handleJumpToHighlight,
});

// ============================================================================
// Tema Global (Claro / Escuro) + Estado Offline + Service Worker PWA
// ============================================================================

function applyAppTheme(theme, { persist = true } = {}) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = normalized;
  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // ignora
    }
  }
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', normalized === 'dark' ? '#151e1a' : '#1E5644');
  }
  if (btnToggleTheme) {
    const isDark = normalized === 'dark';
    btnToggleTheme.setAttribute('aria-pressed', String(isDark));
    btnToggleTheme.title = isDark ? 'Ativar modo claro' : 'Ativar modo escuro';
    btnToggleTheme.setAttribute('aria-label', isDark ? 'Ativar modo claro' : 'Ativar modo escuro');
  }
}

function initThemeToggle() {
  const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  applyAppTheme(current, { persist: false });
  btnToggleTheme?.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyAppTheme(next, { persist: true });
    showToast(next === 'dark' ? 'Modo escuro ativado.' : 'Modo claro ativado.', 'info');
  });
}

function syncOfflineStatusUi({ notify = false } = {}) {
  const offline = typeof navigator !== 'undefined' ? !navigator.onLine : false;
  state.isOffline = offline;
  offlineStatusPill?.classList.toggle('is-hidden', !offline);
  if (notify) {
    if (offline) {
      showToast('Você está sem internet. Livros em cache, busca local e Caderno continuam funcionando.', 'info');
    } else {
      showToast('Conexão restabelecida! Sincronizando dados...', 'success');
      if (state.accessStatus === 'allowed' && state.user && !state.user.isOfflineFallback) {
        refreshProxyLibrary({ forceRefresh: false, silent: true }).catch(() => {});
      } else if (state.user?.isOfflineFallback) {
        bootstrapFirebase();
      }
    }
  }
}

function registerOfflineServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const isSecureContext =
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';
  if (!isSecureContext) return;

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch((err) => {
        console.warn('[PWA] Aviso ao registrar Service Worker:', err?.message || err);
      });
  });
}

// Wire Global Listeners
document.querySelectorAll('[data-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.getAttribute('data-tab');
    switchTab(tab);
    if (tab !== 'reader') {
      renderAllViews();
    }
  });
});

btnOpenSetup?.addEventListener('click', openConfigModal);
btnOpenAdminUsers?.addEventListener('click', openAdminUsersPanel);
btnReconnectGlobal?.addEventListener('click', () => handleConnectOrReconnectDrive({ interactive: true }));

window.addEventListener('online', () => syncOfflineStatusUi({ notify: true }));
window.addEventListener('offline', () => syncOfflineStatusUi({ notify: true }));

initThemeToggle();
syncOfflineStatusUi({ notify: false });
registerOfflineServiceWorker();

onDriveAuthChange(({ connected, expired }) => {
  state.driveConnected = connected;
  state.driveExpired = expired;
  updateReconnectBanner();
  renderAllViews();
});

const tryInitGis = () => {
  if (isGoogleDriveConfigured(state.config)) {
    initGoogleDriveAuth(state.config.googleClientId);
  }
};
if (document.readyState === 'complete') {
  tryInitGis();
} else {
  window.addEventListener('load', tryInitGis);
}

// Solicita armazenamento persistente para que o celular não limpe os livros indexados no IndexedDB
if (navigator.storage && typeof navigator.storage.persist === 'function') {
  navigator.storage.persist().catch(() => {});
}

// Carrega cache offline, capas renderizadas e índice de busca IndexedDB na inicialização
Promise.all([listCachedPdfIds(), loadAllPdfCovers(), listIndexedDocuments()])
  .then(([cachedIds, coversMap, indexedDocs]) => {
    state.cachedPdfIds = cachedIds;
    state.coversMap = coversMap || {};
    state.indexedDocs = indexedDocs || {};
    renderAllViews();
  })
  .catch(() => {});

// Garante reidratação do índice ao voltar para a aba (ex.: app em segundo plano no celular)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.accessStatus === 'allowed') {
    listIndexedDocuments()
      .then((indexedDocs) => {
        if (indexedDocs && Object.keys(indexedDocs).length > 0) {
          state.indexedDocs = indexedDocs;
          libraryView.refreshDynamic(buildViewState());
        }
      })
      .catch(() => {});
  }
});

// Boot inicial
renderAllViews();
bootstrapFirebase();
