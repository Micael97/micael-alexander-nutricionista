/**
 * Gerenciador de Token OAuth 2.0 (Google Identity Services — GIS) para Google Drive API v3.
 *
 * Regras de segurança:
 * - Cache ESTRITAMENTE em memória (nunca localStorage, sessionStorage ou IndexedDB).
 * - Margem de segurança de 5 minutos antes da expiração real do token.
 * - Escopo mínimo obrigatório para leitura da pasta privada: drive.readonly.
 * - Emite evento de expiração para exibir o botão "Reconectar Drive" sem perder a página atual.
 */

export const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.readonly'];

const DEFAULT_EXPIRY_S = 3599;
const EXPIRY_BUFFER_S = 300;
const AUTH_TIMEOUT_MS = 60_000;

export class DriveAuthError extends Error {
  /**
   * @param {string} message
   * @param {'NOT_AUTHENTICATED' | 'AUTH_EXPIRED' | 'NOT_CONFIGURED' | 'POPUP_BLOCKED' | 'GSI_UNAVAILABLE' | 'OAUTH_ERROR'} code
   */
  constructor(message, code = 'OAUTH_ERROR') {
    super(message);
    this.name = 'DriveAuthError';
    this.code = code;
  }
}

let tokenClient = null;
let configuredClientId = '';
let inFlightRequest = null;

// Cache EXCLUSIVAMENTE em memória
let cachedAccessToken = null;
let tokenExpiryTime = null;

let pendingResolve = null;
let pendingReject = null;

const authStateListeners = new Set();

function notifyAuthState(state) {
  for (const listener of authStateListeners) {
    try {
      listener(state);
    } catch (err) {
      console.error('[googleDriveAuth] Listener error:', err);
    }
  }
}

/**
 * Inscreve ouvintes para mudanças de estado do token do Drive (conectado, expirado, desconectado).
 */
export function onDriveAuthChange(listener) {
  authStateListeners.add(listener);
  return () => authStateListeners.delete(listener);
}

export function setAccessToken(token, expiresInSeconds = DEFAULT_EXPIRY_S) {
  if (!token) return;
  cachedAccessToken = token;
  tokenExpiryTime = Date.now() + Math.max(60, expiresInSeconds - EXPIRY_BUFFER_S) * 1000;
  notifyAuthState({ connected: true, expired: false });
}

export function hasValidAccessToken() {
  return Boolean(cachedAccessToken && tokenExpiryTime && Date.now() < tokenExpiryTime);
}

export function clearAccessToken({ expired = false } = {}) {
  const hadToken = Boolean(cachedAccessToken);
  cachedAccessToken = null;
  tokenExpiryTime = null;
  const reject = pendingReject;
  pendingResolve = null;
  pendingReject = null;
  inFlightRequest = null;
  if (reject) {
    reject(new DriveAuthError('Sessão do Google Drive limpa.', expired ? 'AUTH_EXPIRED' : 'NOT_AUTHENTICATED'));
  }
  notifyAuthState({ connected: false, expired: expired || hadToken });
}

export function revokeAccessToken() {
  const token = cachedAccessToken;
  clearAccessToken({ expired: false });
  if (token && typeof window !== 'undefined' && window.google?.accounts?.oauth2) {
    window.google.accounts.oauth2.revoke(token, () => {});
  }
}

/**
 * Inicializa (ou reinicializa se o Client ID mudar) o TokenClient do Google Identity Services.
 */
export function initGoogleDriveAuth(clientId) {
  const cleanId = String(clientId || '').trim();
  if (!cleanId) {
    tokenClient = null;
    configuredClientId = '';
    return false;
  }

  if (typeof window === 'undefined' || !window.google?.accounts?.oauth2) {
    return false;
  }

  if (tokenClient && configuredClientId === cleanId) {
    return true;
  }

  configuredClientId = cleanId;
  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: cleanId,
    scope: DRIVE_SCOPES.join(' '),
    callback: (res) => {
      const resolve = pendingResolve;
      const reject = pendingReject;
      pendingResolve = null;
      pendingReject = null;

      if (res.error) {
        const message = res.error_description || res.error;
        reject?.(new DriveAuthError(`Autorização Google Drive falhou: ${message}`, 'OAUTH_ERROR'));
        return;
      }

      if (!res.access_token) {
        reject?.(new DriveAuthError('O Google não retornou um access_token válido.', 'OAUTH_ERROR'));
        return;
      }

      setAccessToken(res.access_token, Number(res.expires_in) || DEFAULT_EXPIRY_S);
      resolve?.(res.access_token);
    },
    error_callback: (err) => {
      const reject = pendingReject;
      pendingResolve = null;
      pendingReject = null;
      const code = err?.type === 'popup_failed_to_open' ? 'POPUP_BLOCKED' : 'OAUTH_ERROR';
      reject?.(
        new DriveAuthError(
          err?.message || 'Popup de autorização fechado ou bloqueado pelo navegador.',
          code
        )
      );
    },
  });

  return true;
}

/**
 * Obtém token válido em memória ou abre o fluxo OAuth GIS quando `interactive: true`.
 * Passar `hint` (e-mail Google logado no Firebase) + `prompt: ''` evita a tela de escolha de conta
 * e torna a renovação quase instantânea quando o usuário já concedeu acesso anteriormente.
 */
export async function getDriveAccessToken({ clientId, interactive = false, prompt = '', hint = '' } = {}) {
  if (hasValidAccessToken() && cachedAccessToken) {
    return cachedAccessToken;
  }

  // Se havia token e venceu pelo tempo, sinaliza expiração
  if (cachedAccessToken && tokenExpiryTime && Date.now() >= tokenExpiryTime) {
    clearAccessToken({ expired: true });
  }

  if (!interactive) {
    throw new DriveAuthError(
      'Sessão do Google Drive não conectada ou expirada.',
      'AUTH_EXPIRED'
    );
  }

  const effectiveId = String(clientId || configuredClientId || '').trim();
  if (!effectiveId) {
    throw new DriveAuthError(
      'Configure o Google OAuth Web Client ID em Configurações antes de conectar o Drive.',
      'NOT_CONFIGURED'
    );
  }

  if (!initGoogleDriveAuth(effectiveId) || !tokenClient) {
    throw new DriveAuthError(
      'Biblioteca Google Identity Services ainda está carregando. Tente novamente em alguns segundos.',
      'GSI_UNAVAILABLE'
    );
  }

  if (inFlightRequest) {
    return inFlightRequest;
  }

  const client = tokenClient;
  inFlightRequest = new Promise((resolve, reject) => {
    const timeoutId = window.setTimeout(() => {
      if (!pendingReject) return;
      pendingResolve = null;
      pendingReject = null;
      inFlightRequest = null;
      reject(new DriveAuthError('Tempo limite excedido na janela de autorização do Google.', 'OAUTH_ERROR'));
    }, AUTH_TIMEOUT_MS);

    pendingResolve = (token) => {
      window.clearTimeout(timeoutId);
      inFlightRequest = null;
      resolve(token);
    };

    pendingReject = (error) => {
      window.clearTimeout(timeoutId);
      inFlightRequest = null;
      reject(error);
    };

    try {
      const reqConfig = {};
      if (prompt !== undefined) {
        reqConfig.prompt = prompt;
      }
      if (hint) {
        reqConfig.hint = String(hint).trim();
      }
      client.requestAccessToken(reqConfig);
    } catch (err) {
      window.clearTimeout(timeoutId);
      pendingResolve = null;
      pendingReject = null;
      inFlightRequest = null;
      reject(new DriveAuthError(err?.message || String(err), 'OAUTH_ERROR'));
    }
  });

  return inFlightRequest;
}

/**
 * Wrapper seguro para chamadas REST do Google Drive com interceptação automática de HTTP 401.
 */
export async function fetchDriveApi(url, init = {}, { clientId, interactive = false, hint = '' } = {}) {
  const token = await getDriveAccessToken({ clientId, interactive, hint });
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);

  const response = await fetch(url, { ...init, headers });

  if (response.status === 401) {
    clearAccessToken({ expired: true });
    throw new DriveAuthError(
      'Token do Google Drive expirou (401). Clique em "Reconectar Drive" para continuar na mesma página.',
      'AUTH_EXPIRED'
    );
  }

  if (!response.ok) {
    let details = response.statusText;
    try {
      const errJson = await response.json();
      details = errJson?.error?.message || details;
    } catch {
      // ignora erro ao ler corpo
    }
    throw new Error(`Google Drive API (${response.status}): ${details}`);
  }

  return response;
}
