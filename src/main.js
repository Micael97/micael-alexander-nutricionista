/**
 * Ponto de entrada principal (ES Module) — Micael Alexander Nutricionista
 * Orquestra:
 * - Navegação entre abas (Biblioteca, Leitor, Caderno)
 * - Autenticação Firebase (Google Sign-In) + sync de progresso e pasta no Firestore
 * - Autenticação Google Drive (GIS em memória) + recuperação de expiração sem perder página
 * - Leitor PDF.js horizontal com lazy loading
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
} from './services/firebaseService.js';
import {
  initGoogleDriveAuth,
  getDriveAccessToken,
  hasValidAccessToken,
  onDriveAuthChange,
  DriveAuthError,
} from './services/googleDriveAuth.js';
import { getDriveFolderInfo, listPdfsInFolder, downloadPdfBytes } from './services/driveService.js';
import { createLibraryView } from './ui/libraryView.js';
import { createReaderView } from './ui/readerView.js';
import { createNotebookView } from './ui/notebookView.js';
import { openSetupModal } from './ui/setupModal.js';

const LOCAL_PROGRESS_KEY = 'man_local_progress_v1';

const state = {
  activeTab: 'library',
  config: loadAppConfig(),
  firebaseReady: false,
  user: null,
  driveConnected: false,
  driveExpired: false,
  files: [],
  loadingFiles: false,
  filesError: '',
  progressMap: loadLocalProgressMap(),
  pendingOpenAfterReconnect: null, // { file, targetPage }
};

let progressSaveTimer = null;

// DOM references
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
    // ignora erro de quota
  }
}

function showToast(message, variant = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${variant === 'error' ? 'toast--error' : variant === 'success' ? 'toast--success' : ''}`;
  toast.textContent = message;
  toastRoot.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 3800);
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function updateReconnectBanner() {
  const shouldShow = state.driveExpired && isGoogleDriveConfigured(state.config);
  reconnectBanner.classList.toggle('is-hidden', !shouldShow);

  if (shouldShow) {
    const readerState = readerView.getState();
    if (readerState.file) {
      reconnectDetail.textContent = `Você estava na pág. ${readerState.currentPage} de "${readerState.file.name}". Reconecte sem perder o ponto de leitura.`;
    } else {
      reconnectDetail.textContent = 'Reconecte sua conta do Google Drive para listar e abrir seus PDFs.';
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

function renderAllViews() {
  const viewState = {
    firebaseReady: state.firebaseReady,
    driveConfigured: isGoogleDriveConfigured(state.config),
    user: state.user,
    driveConnected: state.driveConnected,
    driveExpired: state.driveExpired,
    folderId: state.config.driveFolderId,
    folderName: state.config.driveFolderName,
    files: state.files,
    loadingFiles: state.loadingFiles,
    filesError: state.filesError,
    progressMap: state.progressMap,
  };

  renderHeaderAuth();
  updateReconnectBanner();
  libraryView.render(viewState);
  notebookView.render(viewState);
}

function switchTab(tabName) {
  if (!panels[tabName]) return;
  state.activeTab = tabName;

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
    await signOutUser();
    state.files = [];
    state.driveConnected = false;
    state.driveExpired = false;
    showToast('Você saiu da sua conta.', 'info');
    renderAllViews();
  } catch (err) {
    showToast(err?.message || 'Erro ao sair.', 'error');
  }
}

/**
 * Conecta ou reconecta o Google Drive (GIS OAuth) preservando exatamente o documento e página atual.
 */
async function handleConnectOrReconnectDrive({ interactive = true } = {}) {
  if (!isGoogleDriveConfigured(state.config)) {
    openConfigModal();
    return;
  }

  try {
    await getDriveAccessToken({
      clientId: state.config.googleClientId,
      interactive,
    });

    state.driveConnected = true;
    state.driveExpired = false;
    updateReconnectBanner();
    showToast('Google Drive conectado.', 'success');

    // Se havia um PDF pendente de abertura antes da expiração, retoma na mesma página!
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
  } catch (err) {
    if (err instanceof DriveAuthError && err.code === 'POPUP_BLOCKED') {
      showToast('O navegador bloqueou o popup do Google. Permita popups para este site e tente novamente.', 'error');
    } else {
      showToast(err?.message || 'Não foi possível autorizar o Google Drive.', 'error');
    }
    renderAllViews();
  }
}

async function refreshDriveFiles() {
  if (!state.config.driveFolderId) {
    renderAllViews();
    return;
  }

  state.loadingFiles = true;
  state.filesError = '';
  renderAllViews();

  try {
    const authOpts = { clientId: state.config.googleClientId, interactive: false };
    const [folderInfo, files] = await Promise.all([
      getDriveFolderInfo(state.config.driveFolderId, authOpts).catch(() => null),
      listPdfsInFolder(state.config.driveFolderId, authOpts),
    ]);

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

async function openDrivePdf(file, explicitPage = null) {
  const savedProgress = state.progressMap[file.id];
  const targetPage = explicitPage || savedProgress?.lastPage || 1;

  switchTab('reader');
  readerView.setPendingFile(file, targetPage);
  readerView.showLoading(`Baixando "${file.name}"`, 'Conectando ao Google Drive...', 10);

  try {
    const bytes = await downloadPdfBytes(file.id, {
      clientId: state.config.googleClientId,
      interactive: false,
      onProgress: ({ loaded, total, percent }) => {
        const mbLoaded = (loaded / (1024 * 1024)).toFixed(1);
        const subtitle = total
          ? `${mbLoaded} MB de ${(total / (1024 * 1024)).toFixed(1)} MB (${percent}%)`
          : `${mbLoaded} MB baixados...`;
        readerView.showLoading(`Baixando "${file.name}"`, subtitle, percent ?? 45);
      },
    });

    state.pendingOpenAfterReconnect = null;
    await readerView.loadBytes(file, bytes, targetPage);
  } catch (err) {
    if (err instanceof DriveAuthError && (err.code === 'AUTH_EXPIRED' || err.code === 'NOT_AUTHENTICATED')) {
      state.driveConnected = false;
      state.driveExpired = true;
      state.pendingOpenAfterReconnect = { file, targetPage };
      updateReconnectBanner();

      readerView.showError(
        'Sessão do Google Drive expirada',
        `Reconecte o Google Drive para abrir "${file.name}" diretamente na página ${targetPage}.`,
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
    await readerView.loadBytes(fileMeta, new Uint8Array(buffer), savedPage);
    showToast(`Documento "${fileObject.name}" aberto em modo horizontal.`, 'success');
  } catch (err) {
    readerView.showError('Erro ao abrir PDF local', err?.message || 'Arquivo PDF inválido.');
  }
}

function handlePageChanged({ file, page, totalPages }) {
  if (!file?.id) return;

  // Atualiza cache local imediatamente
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

  // Persiste no Firestore (apenas para PDFs do Drive e usuário logado) com debounce
  if (state.user && file.source === 'drive') {
    window.clearTimeout(progressSaveTimer);
    progressSaveTimer = window.setTimeout(() => {
      saveDocumentProgress(state.user.uid, {
        fileId: file.id,
        fileName: file.name,
        lastPage: page,
        totalPages,
      }).catch((err) => {
        console.warn('[main] Não foi possível sincronizar última página no Firestore:', err?.message || err);
      });
    }, 800);
  }
}

function openConfigModal() {
  openSetupModal(modalRoot, state.config, {
    onToast: showToast,
    onSave: async (nextConfig) => {
      state.config = saveAppConfig(nextConfig);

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
    } else if (!prefs?.driveFolderId && state.config.driveFolderId) {
      // Garante que a pasta salva anteriormente no PC suba para o Firestore para o celular receber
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
  onRefreshDrive: refreshDriveFiles,
  onOpenDriveFile: (file) => openDrivePdf(file),
  onOpenLocalFile: openLocalPdf,
});

const readerView = createReaderView(panels.reader, {
  onBackToLibrary: () => {
    switchTab('library');
    renderAllViews();
  },
  onPageChanged: handlePageChanged,
  onReconnectDrive: () => handleConnectOrReconnectDrive({ interactive: true }),
  onOpenLocalFile: openLocalPdf,
  onToast: showToast,
});

const notebookView = createNotebookView(panels.notebook, {
  onGoToLibrary: () => switchTab('library'),
  onOpenDriveFile: (file) => openDrivePdf(file),
  onResumeMissingFile: () => {
    switchTab('library');
    showToast('Conecte o Google Drive na Biblioteca para abrir este documento.', 'info');
  },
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

// Inicializa GIS assim que o script externo estiver disponível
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

// Boot inicial
renderAllViews();
bootstrapFirebase();
