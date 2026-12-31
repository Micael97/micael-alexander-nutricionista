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
} from './config/appConfig.js';
import {
  initFirebaseService,
  signInWithGoogle,
  signOutUser,
  loadUserPreferences,
  saveUserPreferences,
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
import {
  loadRichNote,
  saveRichNote,
  deleteRichNote,
  listRichNoteMeta,
} from './services/richNoteStorage.js';

const LOCAL_PROGRESS_KEY = 'man_local_progress_v1';
const LOCAL_HIGHLIGHTS_KEY = 'man_local_highlights_v1';
const LOCAL_NOTEBOOKS_KEY = 'man_local_notebooks_v1';
const LOCAL_TRASH_KEY = 'man_local_trash_v1';

const initialConfig = loadAppConfig();

const state = {
  activeTab: 'library',
  config: initialConfig,
  firebaseReady: false,
  user: null,
  driveConnected: false,
  driveExpired: false,
  files: loadCachedDriveCatalog(initialConfig.driveFolderId),
  localSessionFiles: [],
  cachedPdfIds: new Set(),
  coversMap: {},
  richNoteMeta: {},
  indexedDocs: {},
  indexingState: null, // { fileId, currentPage, totalPages, percent, stage }
  loadingFiles: false,
  filesError: '',
  progressMap: loadLocalProgressMap(),
  cloudHighlights: [],
  localHighlights: loadLocalHighlights(),
  cloudNotebooks: [],
  localNotebooks: loadLocalNotebooks(),
  localTrash: loadLocalTrash(),
  pendingOpenAfterReconnect: null, // { file, targetPage }
};

/** @type {Map<string, Uint8Array>} */
const localPdfBytesMap = new Map();

let progressSaveTimer = null;
let unsubscribeHighlights = null;
let unsubscribeNotebooks = null;
let activeIndexAbortController = null;
let rulesWarningShown = false;

// DOM references
const appShell = document.getElementById('app');
const headerAuthSlot = document.getElementById('header-auth-slot');
const reconnectBanner = document.getElementById('drive-reconnect-banner');
const reconnectDetail = document.getElementById('drive-reconnect-detail');
const btnReconnectGlobal = document.getElementById('btn-reconnect-drive-global');
const btnOpenSetup = document.getElementById('btn-open-setup');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');

const panels = {
  library: document.getElementById('panel-library'),
  reader: document.getElementById('panel-reader'),
  notebook: document.getElementById('panel-notebook'),
};

function loadLocalProgressMap() {
  try {
    const raw = window.localStorage.getItem(LOCAL_PROGRESS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLocalProgressMap(map) {
  try {
    window.localStorage.setItem(LOCAL_PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // ignora
  }
}

function loadLocalHighlights() {
  try {
    const raw = window.localStorage.getItem(LOCAL_HIGHLIGHTS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalHighlights(items) {
  try {
    window.localStorage.setItem(LOCAL_HIGHLIGHTS_KEY, JSON.stringify(items));
  } catch {
    // ignora
  }
}

function loadLocalNotebooks() {
  try {
    const raw = window.localStorage.getItem(LOCAL_NOTEBOOKS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalNotebooks(items) {
  try {
    window.localStorage.setItem(LOCAL_NOTEBOOKS_KEY, JSON.stringify(items));
  } catch {
    // ignora
  }
}

function loadLocalTrash() {
  try {
    const raw = window.localStorage.getItem(LOCAL_TRASH_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalTrash(items) {
  try {
    window.localStorage.setItem(LOCAL_TRASH_KEY, JSON.stringify(items.slice(0, 80)));
  } catch {
    // ignora
  }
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
  const shouldShow = state.driveExpired && isGoogleDriveConfigured(state.config);
  reconnectBanner.classList.toggle('is-hidden', !shouldShow);

  if (shouldShow) {
    const readerState = readerView.getState();
    if (readerState.file) {
      reconnectDetail.textContent = `Você estava na pág. ${readerState.currentPage} de "${readerState.file.name}". Reconecte sem perder o ponto de leitura.`;
    } else {
      reconnectDetail.textContent = 'Reconecte sua conta do Google Drive para atualizar ou baixar novos PDFs.';
    }
  }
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

  const displayName = state.user.displayName || state.user.email || 'Estudante';
  const initial = displayName.trim().charAt(0).toUpperCase() || 'M';
  const avatarHtml = state.user.photoURL
    ? `<img src="${escapeHtml(state.user.photoURL)}" alt="" class="user-chip__avatar" referrerpolicy="no-referrer" />`
    : `<span class="user-chip__avatar" aria-hidden="true">${escapeHtml(initial)}</span>`;

  headerAuthSlot.innerHTML = `
    <div class="user-chip" title="${escapeHtml(state.user.email || displayName)}">
      ${avatarHtml}
      <span class="user-chip__name">${escapeHtml(displayName.split(' ')[0])}</span>
      <button type="button" id="btn-header-signout" class="user-chip__signout" title="Sair da conta" aria-label="Sair da conta">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
      </button>
    </div>
  `;

  headerAuthSlot.querySelector('#btn-header-signout')?.addEventListener('click', handleSignOut);
}

function buildViewState() {
  return {
    firebaseReady: state.firebaseReady,
    driveConfigured: isGoogleDriveConfigured(state.config),
    user: state.user,
    driveConnected: state.driveConnected,
    driveExpired: state.driveExpired,
    folderId: state.config.driveFolderId,
    folderName: state.config.driveFolderName,
    files: state.files,
    localSessionFiles: state.localSessionFiles,
    cachedPdfIds: state.cachedPdfIds,
    coversMap: state.coversMap,
    indexedDocs: state.indexedDocs,
    indexingState: state.indexingState,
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
  const viewState = buildViewState();
  renderHeaderAuth();
  updateReconnectBanner();
  libraryView.render(viewState);
  notebookView.render(viewState);
  syncHighlightsToReader();
}

function switchTab(tabName) {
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
    showToast('Login realizado com sucesso.', 'success');
  } catch (err) {
    if (err?.code === 'auth/popup-closed-by-user') return;
    console.error('[main] Erro login Firebase:', err);
    showToast(err?.message || 'Não foi possível entrar com o Google.', 'error');
  }
}

async function handleSignOut() {
  try {
    if (activeIndexAbortController) {
      activeIndexAbortController.abort();
      activeIndexAbortController = null;
    }
    if (unsubscribeHighlights) {
      unsubscribeHighlights();
      unsubscribeHighlights = null;
    }
    if (unsubscribeNotebooks) {
      unsubscribeNotebooks();
      unsubscribeNotebooks = null;
    }
    await signOutUser();
    state.indexingState = null;
    state.cloudHighlights = [];
    state.cloudNotebooks = [];
    state.driveConnected = false;
    state.driveExpired = false;
    showToast('Você saiu da conta. Seus livros indexados e capas continuam salvos neste dispositivo.', 'info');
    renderAllViews();
  } catch (err) {
    showToast(err?.message || 'Erro ao sair.', 'error');
  }
}

function getDriveHintEmail() {
  return state.user?.email || '';
}

async function handleConnectOrReconnectDrive({ interactive = true, silent = false } = {}) {
  if (!isGoogleDriveConfigured(state.config)) {
    if (!silent) openConfigModal();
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

    if (state.config.driveFolderId) {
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
  if (!state.config.driveFolderId) {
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
    const folderInfo = await getDriveFolderInfo(state.config.driveFolderId, authOpts).catch(() => null);
    const resolvedFolderName = folderInfo?.name || state.config.driveFolderName || '';

    const files = await listStudyLibraryPdfs(
      state.config.driveFolderId,
      {
        mainFolderName: resolvedFolderName,
        includeExternalStudyFolders: true,
      },
      authOpts
    );

    if (folderInfo?.name && folderInfo.name !== state.config.driveFolderName) {
      state.config = saveAppConfig({ driveFolderName: folderInfo.name });
      if (state.user) {
        saveUserPreferences(state.user.uid, {
          driveFolderId: state.config.driveFolderId,
          driveFolderName: folderInfo.name,
        }).catch(() => {});
      }
    }

    state.files = files;
    saveCachedDriveCatalog(state.config.driveFolderId, files);
    state.driveConnected = hasValidAccessToken();
    state.driveExpired = false;
  } catch (err) {
    if (err instanceof DriveAuthError && (err.code === 'AUTH_EXPIRED' || err.code === 'NOT_AUTHENTICATED')) {
      state.driveConnected = false;
      state.driveExpired = true;
    } else {
      state.filesError = err?.message || 'Erro ao consultar arquivos da pasta no Drive.';
    }
  } finally {
    state.loadingFiles = false;
    renderAllViews();
  }
}

async function openAnyFile(file, explicitPage = null) {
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
      await readerView.jumpToPage(targetPage);
      return;
    }
    switchTab('reader');
    readerView.setPendingFile(file, targetPage);
    await readerView.loadBytes(file, new Uint8Array(bytes), targetPage, getHighlightsForFile(file.id));
    return;
  }
  await openDrivePdf(file, explicitPage);
}

async function openDrivePdf(file, explicitPage = null) {
  const savedProgress = state.progressMap[file.id];
  const targetPage = explicitPage || savedProgress?.lastPage || 1;

  const currentReaderState = readerView.getState();
  if (currentReaderState.file?.id === file.id && currentReaderState.totalPages > 0) {
    switchTab('reader');
    await readerView.jumpToPage(targetPage);
    return;
  }

  switchTab('reader');
  readerView.setPendingFile(file, targetPage);

  const cachedBytes = await getCachedPdfBytes(file.id, file.modifiedTime || '');
  if (cachedBytes) {
    readerView.showLoading(`Abrindo "${file.name}"`, 'Carregando do cache local do dispositivo...', 75);
    state.pendingOpenAfterReconnect = null;
    await readerView.loadBytes(file, cachedBytes, targetPage, getHighlightsForFile(file.id));
    return;
  }

  readerView.showLoading(`Baixando "${file.name}"`, 'Conectando ao Google Drive...', 10);

  try {
    const bytes = await downloadPdfBytes(file.id, {
      clientId: state.config.googleClientId,
      interactive: !hasValidAccessToken(),
      hint: getDriveHintEmail(),
      onProgress: ({ loaded, total, percent }) => {
        const mbLoaded = (loaded / (1024 * 1024)).toFixed(1);
        const subtitle = total
          ? `${mbLoaded} MB de ${(total / (1024 * 1024)).toFixed(1)} MB (${percent}%)`
          : `${mbLoaded} MB baixados...`;
        readerView.showLoading(`Baixando "${file.name}"`, subtitle, percent ?? 45);
      },
    });

    saveCachedPdfBytes(file, bytes)
      .then(() => listCachedPdfIds())
      .then((ids) => {
        state.cachedPdfIds = ids;
        renderAllViews();
      })
      .catch(() => {});

    state.driveConnected = hasValidAccessToken();
    state.driveExpired = false;
    state.pendingOpenAfterReconnect = null;
    await readerView.loadBytes(file, bytes, targetPage, getHighlightsForFile(file.id));
  } catch (err) {
    if (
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
      'Erro ao baixar do Google Drive',
      err?.message || 'Verifique sua conexão e permissões da pasta.',
      { onRetry: () => openDrivePdf(file, targetPage) }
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

  if (state.user && file.source === 'drive') {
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
        state.indexingState.stage = 'Baixando do Drive...';
        libraryView.refreshDynamic(buildViewState());

        bytes = await downloadPdfBytes(file.id, {
          clientId: state.config.googleClientId,
          interactive: !hasValidAccessToken(),
          hint: getDriveHintEmail(),
          onProgress: ({ percent }) => {
            if (!state.indexingState) return;
            state.indexingState.stage = 'Baixando do Drive...';
            state.indexingState.percent = Math.min(25, Math.round((percent || 20) * 0.25));
            libraryView.refreshDynamic(buildViewState());
          },
        });

        await saveCachedPdfBytes(file, bytes);
        state.cachedPdfIds = await listCachedPdfIds();
        state.driveConnected = hasValidAccessToken();
        state.driveExpired = false;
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

async function handleOpenSearchHit(hit) {
  if (!hit?.fileId) return;
  const combined = [...state.localSessionFiles, ...state.files];
  const matched = combined.find((f) => f.id === hit.fileId);

  if (matched) {
    await openAnyFile(matched, hit.pageNumber);
    return;
  }

  if (String(hit.fileId).startsWith('local_')) {
    showToast('Abra novamente esse PDF local para visualizar a página encontrada.', 'info');
    return;
  }

  await openDrivePdf(
    { id: hit.fileId, name: hit.fileName || 'Documento.pdf', source: 'drive' },
    hit.pageNumber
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

      if (state.user && file.source === 'drive') {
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
    const oldRich = await loadRichNote(trashItem.id);
    if (oldRich) {
      await saveRichNote(newId, oldRich);
      state.richNoteMeta = await listRichNoteMeta();
    }
  }

  state.localTrash = state.localTrash.filter((t) => t.id !== trashItem.id);
  saveLocalTrash(state.localTrash);
  renderAllViews();
  showToast('Item restaurado da Lixeira.', 'success');
}

function handlePermanentDeleteTrash(trashId) {
  state.localTrash = state.localTrash.filter((t) => t.id !== trashId);
  saveLocalTrash(state.localTrash);
  deleteRichNote(trashId)
    .then(() => listRichNoteMeta())
    .then((meta) => {
      state.richNoteMeta = meta || {};
      renderAllViews();
    })
    .catch(() => renderAllViews());
  showToast('Item excluído permanentemente.', 'info');
}

function handleEmptyTrash() {
  const idsToDelete = state.localTrash.map((t) => t.id);
  state.localTrash = [];
  saveLocalTrash([]);
  Promise.all(idsToDelete.map((id) => deleteRichNote(id)))
    .then(() => listRichNoteMeta())
    .then((meta) => {
      state.richNoteMeta = meta || {};
      renderAllViews();
    })
    .catch(() => renderAllViews());
  showToast('Lixeira esvaziada.', 'info');
}

async function persistCreateNotebook({ name, description = '', color = 'green' }, { selectInNotebookView = true } = {}) {
  const id = generateNotebookId();
  const nowSec = Math.floor(Date.now() / 1000);
  const createdNb = {
    id,
    name,
    description: description || '',
    color: color || 'green',
    createdAt: { seconds: nowSec },
    updatedAt: { seconds: nowSec },
  };

  if (state.user) {
    try {
      await createNotebook(state.user.uid, { id, name, description, color });
      if (!state.cloudNotebooks.some((n) => n.id === id)) {
        state.cloudNotebooks = [createdNb, ...state.cloudNotebooks];
      }
      if (selectInNotebookView) notebookView.selectNotebook(id);
      renderAllViews();
      showToast(`Pasta/caderno "${name}" criado no Firestore.`, 'success');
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
  showToast(`Pasta/caderno "${name}" criado.`, 'success');
  return createdNb;
}

async function persistUpdateNotebook(notebook, { name, description, color }) {
  const isCloud = state.cloudNotebooks.some((n) => n.id === notebook.id);
  if (state.user && isCloud) {
    try {
      await updateNotebook(state.user.uid, notebook.id, { name, description, color });
      showToast(`Pasta/caderno "${name}" atualizado.`, 'success');
      return;
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      notifyFirestoreRulesUpdateNeeded();
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  state.localNotebooks = state.localNotebooks.map((n) =>
    n.id === notebook.id ? { ...n, name, description, color, updatedAt: { seconds: nowSec } } : n
  );
  saveLocalNotebooks(state.localNotebooks);
  renderAllViews();
  showToast(`Pasta/caderno "${name}" atualizado.`, 'success');
}

async function persistDeleteNotebook(notebookId) {
  const isCloud = state.cloudNotebooks.some((n) => n.id === notebookId);
  if (state.user && isCloud) {
    await deleteNotebook(state.user.uid, notebookId);
  }
  state.localNotebooks = state.localNotebooks.filter((n) => n.id !== notebookId);
  saveLocalNotebooks(state.localNotebooks);

  state.localHighlights = state.localHighlights.map((h) =>
    h.notebookId === notebookId ? { ...h, notebookId: '' } : h
  );
  saveLocalHighlights(state.localHighlights);

  notebookView.selectNotebook('all');
  renderAllViews();
  showToast('Pasta/caderno excluído (as notas foram mantidas em "Sem pasta").', 'info');
}

function handleOpenCreateHighlightModal(draft) {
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
        await saveRichNote(noteId, {
          htmlContent,
          inkStrokes,
          inkDataUrl,
          paperStyle,
          canvasWidth,
          canvasHeight,
        });
        state.richNoteMeta = await listRichNoteMeta();
        renderAllViews();
      }
    },
  });
}

async function handleOpenEditManualNote(note) {
  if (!note?.id) return;
  const richData = await loadRichNote(note.id);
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
      await saveRichNote(note.id, {
        htmlContent,
        inkStrokes,
        inkDataUrl,
        paperStyle,
        canvasWidth,
        canvasHeight,
      });
      state.richNoteMeta = await listRichNoteMeta();
      renderAllViews();
    },
    onDelete: async (hlId) => {
      await persistDeleteHighlight(hlId);
    },
  });
}

function handleOpenEditHighlightModal(highlight, fileMeta) {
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

function handleOpenCreateNotebookModal() {
  openNotebookEditorModal(modalRoot, {
    mode: 'create',
    onSave: async (payload) => {
      await persistCreateNotebook(payload);
    },
  });
}

function handleOpenEditNotebookModal(notebook) {
  openNotebookEditorModal(modalRoot, {
    mode: 'edit',
    notebook,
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
  openSetupModal(modalRoot, state.config, {
    onToast: showToast,
    onSave: async (nextConfig) => {
      const folderChanged = nextConfig.driveFolderId && nextConfig.driveFolderId !== state.config.driveFolderId;
      state.config = saveAppConfig(nextConfig);
      if (folderChanged) {
        state.files = loadCachedDriveCatalog(state.config.driveFolderId);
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

      if (state.driveConnected && state.config.driveFolderId) {
        await refreshDriveFiles();
      } else {
        renderAllViews();
      }
    },
  });
}

async function syncUserCloudData(user) {
  if (!user) return;

  if (unsubscribeHighlights) {
    unsubscribeHighlights();
    unsubscribeHighlights = null;
  }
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

  if (unsubscribeNotebooks) {
    unsubscribeNotebooks();
    unsubscribeNotebooks = null;
  }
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

  try {
    const [prefs, cloudProgress] = await Promise.all([
      loadUserPreferences(user.uid),
      loadAllDocumentProgress(user.uid),
    ]);

    if (prefs?.driveFolderId && !state.config.driveFolderId) {
      state.config = saveAppConfig({
        driveFolderId: prefs.driveFolderId,
        driveFolderName: prefs.driveFolderName || '',
      });
      if (state.files.length === 0) {
        state.files = loadCachedDriveCatalog(state.config.driveFolderId);
      }
    } else if (!prefs?.driveFolderId && state.config.driveFolderId) {
      saveUserPreferences(user.uid, {
        driveFolderId: state.config.driveFolderId,
        driveFolderName: state.config.driveFolderName || '',
      }).catch(() => {});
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

async function bootstrapFirebase() {
  if (!isFirebaseConfigured(state.config)) {
    state.firebaseReady = false;
    state.user = null;
    renderAllViews();
    return;
  }

  try {
    const res = await initFirebaseService(state.config.firebaseConfig, async (user) => {
      state.user = user;
      state.firebaseReady = true;
      if (!user) {
        if (unsubscribeHighlights) {
          unsubscribeHighlights();
          unsubscribeHighlights = null;
        }
        if (unsubscribeNotebooks) {
          unsubscribeNotebooks();
          unsubscribeNotebooks = null;
        }
        state.cloudHighlights = [];
        state.cloudNotebooks = [];
      }
      renderAllViews();
      if (user) {
        await syncUserCloudData(user);
      }
    });
    state.firebaseReady = res.ready;
    renderAllViews();
  } catch (err) {
    console.error('[main] Erro ao inicializar Firebase:', err);
    state.firebaseReady = false;
    showToast('Erro na configuração do Firebase. Verifique o JSON em Configurações.', 'error');
    renderAllViews();
  }
}

// Instantiate Views
const libraryView = createLibraryView(panels.library, {
  onOpenSetup: openConfigModal,
  onFirebaseLogin: handleFirebaseLogin,
  onConnectDrive: () => handleConnectOrReconnectDrive({ interactive: true }),
  onRefreshDrive: () => refreshDriveFiles({ interactiveOnExpired: true }),
  onOpenFile: (file) => openAnyFile(file),
  onOpenLocalFile: openLocalPdf,
  onIndexFile: handleIndexPdf,
  onCancelIndexing: handleCancelIndexing,
  onOpenSearchHit: handleOpenSearchHit,
  onEditDocumentTags: handleEditDocumentTags,
  onSearchDriveFullText: async (query, { interactive = false, scope = 'all' } = {}) => {
    if (scope === 'folder' && !state.config.driveFolderId) return [];
    const results = await searchDriveFullText(state.config.driveFolderId, query, {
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
  onCreateNotebook: handleOpenCreateNotebookModal,
  onEditNotebook: handleOpenEditNotebookModal,
  onDeleteNotebook: async (nbId) => {
    try {
      await persistDeleteNotebook(nbId);
    } catch (err) {
      showToast(err?.message || 'Erro ao excluir aba/caderno.', 'error');
    }
  },
  onCreateManualNote: handleOpenCreateManualNoteModal,
  onEditManualNote: handleOpenEditManualNote,
  onAssignHighlightToNotebook: async (hl, nextNotebookId) => {
    try {
      await persistUpdateHighlight(hl, { notebookId: nextNotebookId });
    } catch (err) {
      showToast(err?.message || 'Erro ao mover item para a aba.', 'error');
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
btnReconnectGlobal?.addEventListener('click', () => handleConnectOrReconnectDrive({ interactive: true }));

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

// Carrega cache offline, capas renderizadas, índice de busca e notas ricas/S-Pen na inicialização
Promise.all([listCachedPdfIds(), loadAllPdfCovers(), listIndexedDocuments(), listRichNoteMeta()])
  .then(([cachedIds, coversMap, indexedDocs, richNoteMeta]) => {
    state.cachedPdfIds = cachedIds;
    state.coversMap = coversMap || {};
    state.indexedDocs = indexedDocs || {};
    state.richNoteMeta = richNoteMeta || {};
    renderAllViews();
  })
  .catch(() => {});

// Garante reidratação do índice ao voltar para a aba (ex.: app em segundo plano no celular)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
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
