/**
 * Configuração pública do aplicativo (sem segredos hardcoded no repositório).
 *
 * Como funciona no GitHub Pages:
 * 1. Você pode configurar diretamente pela tela "Configurações" do app (salvo no navegador), OU
 * 2. Preencher os identificadores públicos abaixo (Firebase Web Config + OAuth Web Client ID).
 *    Nota: NUNCA adicione client_secret, chaves privadas ou tokens OAuth neste arquivo.
 */

export const STORAGE_CONFIG_KEY = 'man_public_config_v1';

export const ADMIN_EMAIL = 'micaelalexander00@gmail.com';
export const SHARED_DRIVE_FOLDER_ID = '10M1Sp70Kd6CYWg-wPu1oIbbHVbeXJlYr';
export const SHARED_DRIVE_FOLDER_NAME = 'Livros de nutrição';
export const DRIVE_PROXY_URL = 'https://man-drive-proxy-n72ukc5r7a-wl.a.run.app';

export function normalizeEmail(email = '') {
  return String(email || '').trim().toLowerCase();
}

export function isAdminEmail(email = '') {
  return normalizeEmail(email) === ADMIN_EMAIL;
}

export const DEFAULT_PUBLIC_CONFIG = {
  firebaseConfig: {
    apiKey: 'AIzaSyD175tOARmz4zT3Q0DczBQqtDp0eWbNUUk',
    authDomain: 'micael-alexander-nutricionist.firebaseapp.com',
    projectId: 'micael-alexander-nutricionist',
    storageBucket: 'micael-alexander-nutricionist.firebasestorage.app',
    messagingSenderId: '597704263607',
    appId: '1:597704263607:web:d50704f8d6a6b170584a32',
  },
  googleClientId: '597704263607-94ms6ejplbbb64u991a00ofca05r5qm0.apps.googleusercontent.com',
  driveFolderId: SHARED_DRIVE_FOLDER_ID,
  driveFolderName: SHARED_DRIVE_FOLDER_NAME,
};

/**
 * Extrai o Folder ID mesmo se o usuário colar a URL completa da pasta do Google Drive.
 * Exemplo: https://drive.google.com/drive/folders/1aBcDeFgHiJkLmNoPqRsTuVwXyZ?usp=sharing
 */
export function extractDriveFolderId(rawInput = '') {
  const trimmed = String(rawInput).trim();
  if (!trimmed) return '';

  const folderUrlMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderUrlMatch) return folderUrlMatch[1];

  const queryIdMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (queryIdMatch) return queryIdMatch[1];

  // Se já for um ID puro (letras, números, hífen, underscore)
  const cleanId = trimmed.replace(/[^a-zA-Z0-9_-]/g, '');
  return cleanId;
}

export function loadAppConfig() {
  let saved = {};
  try {
    const raw = window.localStorage.getItem(STORAGE_CONFIG_KEY);
    if (raw) {
      saved = JSON.parse(raw);
    }
  } catch {
    saved = {};
  }

  const savedFb = saved.firebaseConfig || {};
  const mergedFirebase = {
    apiKey: (savedFb.apiKey || DEFAULT_PUBLIC_CONFIG.firebaseConfig.apiKey || '').trim(),
    authDomain: (savedFb.authDomain || DEFAULT_PUBLIC_CONFIG.firebaseConfig.authDomain || '').trim(),
    projectId: (savedFb.projectId || DEFAULT_PUBLIC_CONFIG.firebaseConfig.projectId || '').trim(),
    storageBucket: (savedFb.storageBucket || DEFAULT_PUBLIC_CONFIG.firebaseConfig.storageBucket || '').trim(),
    messagingSenderId: (savedFb.messagingSenderId || DEFAULT_PUBLIC_CONFIG.firebaseConfig.messagingSenderId || '').trim(),
    appId: (savedFb.appId || DEFAULT_PUBLIC_CONFIG.firebaseConfig.appId || '').trim(),
  };

  return {
    firebaseConfig: mergedFirebase,
    googleClientId: (saved.googleClientId || DEFAULT_PUBLIC_CONFIG.googleClientId || '').trim(),
    driveFolderId: extractDriveFolderId(saved.driveFolderId || DEFAULT_PUBLIC_CONFIG.driveFolderId || ''),
    driveFolderName: (saved.driveFolderName || DEFAULT_PUBLIC_CONFIG.driveFolderName || '').trim(),
  };
}

export function saveAppConfig(nextConfig) {
  const current = loadAppConfig();
  const merged = {
    firebaseConfig: {
      ...current.firebaseConfig,
      ...(nextConfig.firebaseConfig || {}),
    },
    googleClientId:
      nextConfig.googleClientId !== undefined
        ? String(nextConfig.googleClientId).trim()
        : current.googleClientId,
    driveFolderId:
      nextConfig.driveFolderId !== undefined
        ? extractDriveFolderId(nextConfig.driveFolderId)
        : current.driveFolderId,
    driveFolderName:
      nextConfig.driveFolderName !== undefined
        ? String(nextConfig.driveFolderName).trim()
        : current.driveFolderName,
  };

  // Salva apenas identificadores públicos (nunca tokens OAuth)
  window.localStorage.setItem(STORAGE_CONFIG_KEY, JSON.stringify(merged));
  return merged;
}

export function isFirebaseConfigured(config) {
  const fb = config?.firebaseConfig;
  return Boolean(fb && fb.apiKey && fb.authDomain && fb.projectId && fb.appId);
}

export function isGoogleDriveConfigured(config) {
  return Boolean(config?.googleClientId && config.googleClientId.includes('.apps.googleusercontent.com'));
}
