/**
 * Configuração pública do aplicativo (sem segredos hardcoded no repositório).
 *
 * Como funciona no GitHub Pages:
 * 1. Você pode configurar diretamente pela tela "Configurações" do app (salvo no navegador), OU
 * 2. Preencher os identificadores públicos abaixo (Firebase Web Config + OAuth Web Client ID).
 *    Nota: NUNCA adicione client_secret, chaves privadas ou tokens OAuth neste arquivo.
 */

export const STORAGE_CONFIG_KEY = 'man_public_config_v1';

export const DEFAULT_PUBLIC_CONFIG = {
  firebaseConfig: {
    apiKey: '',
    authDomain: '',
    projectId: '',
    storageBucket: '',
    messagingSenderId: '',
    appId: '',
  },
  googleClientId: '',
  driveFolderId: '',
  driveFolderName: '',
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

  const mergedFirebase = {
    ...DEFAULT_PUBLIC_CONFIG.firebaseConfig,
    ...(saved.firebaseConfig || {}),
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
