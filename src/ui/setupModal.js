/**
 * Modal de Configurações Públicas (Firebase Web Config + OAuth Web Client ID + Pasta Drive).
 *
 * Permite configurar diretamente no navegador (PC ou celular) sem commitar dados no GitHub.
 * NUNCA armazena client_secret ou tokens OAuth.
 */

import { extractDriveFolderId } from '../config/appConfig.js';

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Aceita tanto JSON válido quanto o objeto JS copiado direto do Firebase Console (`const firebaseConfig = { ... };`).
 */
function parseFirebaseConfigInput(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return {
      apiKey: '',
      authDomain: '',
      projectId: '',
      storageBucket: '',
      messagingSenderId: '',
      appId: '',
    };
  }

  // Se o usuário clicou no botão copiar do bloco inteiro do Firebase Console (com `import { initializeApp }`),
  // extrai especificamente o objeto atribuído a `firebaseConfig = { ... }` antes de tentar o fallback geral.
  const configAssignMatch = trimmed.match(/firebaseConfig\s*=\s*(\{[\s\S]*?\})/);
  let candidate = '';
  if (configAssignMatch) {
    candidate = configAssignMatch[1];
  } else {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    candidate = start !== -1 && end > start ? trimmed.slice(start, end + 1) : trimmed;
  }

  try {
    return JSON.parse(candidate);
  } catch {
    // Normaliza chaves sem aspas e aspas simples vindas do snippet JS do Firebase Console
    const jsonLike = candidate
      .replace(/\/\/.*$/gm, '')
      .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":')
      .replace(/'([^']*)'/g, '"$1"')
      .replace(/,\s*}/g, '}');
    return JSON.parse(jsonLike);
  }
}

export function openSetupModal(modalRoot, currentConfig, { onSave, onToast }) {
  const prettyFb = currentConfig?.firebaseConfig?.projectId
    ? JSON.stringify(currentConfig.firebaseConfig, null, 2)
    : '';

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="setup-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="setup-modal-title">
      <div class="modal-card">
        <div class="modal-header">
          <h2 id="setup-modal-title">Configurações do App</h2>
          <button type="button" class="icon-btn" id="btn-close-setup" aria-label="Fechar configurações">
            <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <form id="form-app-setup" class="modal-body">
          <div class="alert-box alert-box--info">
            Estes campos são <strong>identificadores públicos de cliente web</strong>. Nunca cole <code>client_secret</code> ou chaves privadas aqui. Os tokens OAuth do Drive ficam somente em memória.
          </div>

          <div id="setup-error-box" class="alert-box alert-box--danger is-hidden" role="alert"></div>

          <div class="form-group">
            <label for="input-firebase-json">1. Firebase Web Config (JSON ou snippet do Console)</label>
            <textarea
              id="input-firebase-json"
              class="form-control"
              placeholder='{&#10;  "apiKey": "AIzaSy...",&#10;  "authDomain": "seu-projeto.firebaseapp.com",&#10;  "projectId": "seu-projeto",&#10;  "storageBucket": "seu-projeto.firebasestorage.app",&#10;  "messagingSenderId": "123456789",&#10;  "appId": "1:123456789:web:abcdef"&#10;}'
            >${escapeHtml(prettyFb)}</textarea>
            <p class="form-hint">Firebase Console → Configurações do projeto → Seus apps → App da Web.</p>
          </div>

          <div class="form-group">
            <label for="input-google-client-id">2. Google OAuth 2.0 Web Client ID (Google Drive)</label>
            <input
              type="text"
              id="input-google-client-id"
              class="form-control"
              placeholder="123456789012-xxxxxxxx.apps.googleusercontent.com"
              value="${escapeHtml(currentConfig?.googleClientId || '')}"
              autocomplete="off"
            />
            <p class="form-hint">Google Cloud Console → APIs e serviços → Credenciais → ID do cliente OAuth (Aplicativo da Web).</p>
          </div>

          <div class="form-group">
            <label for="input-drive-folder">3. Pasta de PDFs no Google Drive (Link completo ou ID)</label>
            <input
              type="text"
              id="input-drive-folder"
              class="form-control"
              placeholder="Cole o link https://drive.google.com/drive/folders/... ou apenas o ID"
              value="${escapeHtml(currentConfig?.driveFolderId || '')}"
              autocomplete="off"
            />
            <p class="form-hint">Ao colar a URL da pasta, o ID é extraído automaticamente e sincronizado no Firestore quando você estiver logado.</p>
          </div>
        </form>

        <div class="modal-footer">
          <button type="button" class="btn btn--ghost btn--sm" id="btn-copy-setup-json">Copiar config (PC → Celular)</button>
          <button type="button" class="btn btn--secondary" id="btn-cancel-setup">Cancelar</button>
          <button type="submit" form="form-app-setup" class="btn btn--primary">Salvar configurações</button>
        </div>
      </div>
    </div>
  `;

  const close = () => {
    modalRoot.innerHTML = '';
    window.removeEventListener('keydown', onEsc);
  };

  const onEsc = (e) => {
    if (e.key === 'Escape') close();
  };
  window.addEventListener('keydown', onEsc);

  modalRoot.querySelector('#btn-close-setup')?.addEventListener('click', close);
  modalRoot.querySelector('#btn-cancel-setup')?.addEventListener('click', close);
  modalRoot.querySelector('#setup-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'setup-modal-backdrop') close();
  });

  const errorBox = modalRoot.querySelector('#setup-error-box');
  const fbInput = modalRoot.querySelector('#input-firebase-json');
  const clientInput = modalRoot.querySelector('#input-google-client-id');
  const folderInput = modalRoot.querySelector('#input-drive-folder');

  function showError(msg) {
    errorBox.textContent = msg;
    errorBox.classList.remove('is-hidden');
  }

  modalRoot.querySelector('#btn-copy-setup-json')?.addEventListener('click', async () => {
    try {
      const parsedFb = parseFirebaseConfigInput(fbInput.value);
      const bundle = {
        firebaseConfig: parsedFb,
        googleClientId: clientInput.value.trim(),
        driveFolderId: extractDriveFolderId(folderInput.value),
      };
      await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
      onToast?.('Configuração pública copiada para a área de transferência.', 'success');
    } catch {
      onToast?.('Não foi possível copiar. Verifique se o JSON do Firebase está válido.', 'error');
    }
  });

  modalRoot.querySelector('#form-app-setup')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.classList.add('is-hidden');

    let parsedFirebase;
    try {
      parsedFirebase = parseFirebaseConfigInput(fbInput.value);
      // Suporta colar o bundle completo exportado por "Copiar config"
      if (parsedFirebase && parsedFirebase.firebaseConfig) {
        if (!clientInput.value.trim() && parsedFirebase.googleClientId) {
          clientInput.value = parsedFirebase.googleClientId;
        }
        if (!folderInput.value.trim() && parsedFirebase.driveFolderId) {
          folderInput.value = parsedFirebase.driveFolderId;
        }
        parsedFirebase = parsedFirebase.firebaseConfig;
      }
    } catch {
      showError('JSON do Firebase inválido. Copie o objeto firebaseConfig diretamente do Firebase Console.');
      return;
    }

    const googleClientId = clientInput.value.trim();
    if (googleClientId && !googleClientId.includes('.apps.googleusercontent.com')) {
      showError('O Google OAuth Client ID deve terminar com ".apps.googleusercontent.com".');
      return;
    }

    const driveFolderId = extractDriveFolderId(folderInput.value);

    await onSave?.({
      firebaseConfig: {
        apiKey: parsedFirebase.apiKey || '',
        authDomain: parsedFirebase.authDomain || '',
        projectId: parsedFirebase.projectId || '',
        storageBucket: parsedFirebase.storageBucket || '',
        messagingSenderId: parsedFirebase.messagingSenderId || '',
        appId: parsedFirebase.appId || '',
      },
      googleClientId,
      driveFolderId,
    });

    close();
  });
}
