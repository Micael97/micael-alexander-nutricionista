/**
 * Aba 1 — Biblioteca e Busca Rápida
 *
 * Etapa 1:
 * - Login via Firebase Auth (Google Sign-In).
 * - Conexão OAuth GIS com Google Drive API v3 (drive.readonly) para listar PDFs da pasta configurada.
 * - Exibição da última página lida sincronizada via Firestore por documento.
 * - Filtro instantâneo por título (busca full-text em IndexedDB entra na Etapa 3).
 * - Opção de abrir PDF local para testar o leitor horizontal imediatamente.
 */

import { formatFileSize, formatShortDate } from '../services/driveService.js';

const GOOGLE_G_SVG = `
  <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" class="gsi-icon" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
  </svg>
`;

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createLibraryView(container, callbacks) {
  let searchQuery = '';

  function render(state) {
    const {
      firebaseReady,
      driveConfigured,
      user,
      driveConnected,
      driveExpired,
      folderId,
      folderName,
      files,
      loadingFiles,
      filesError,
      progressMap,
      cachedPdfIds,
    } = state;

    const normalizedQuery = searchQuery.trim().toLowerCase();
    const filteredFiles = (files || []).filter((file) =>
      file.name.toLowerCase().includes(normalizedQuery)
    );

    const firebaseStatusClass = user
      ? 'status-pill--ok'
      : firebaseReady
        ? 'status-pill--warn'
        : '';
    const firebaseStatusLabel = user
      ? 'Firebase sincronizado'
      : firebaseReady
        ? 'Login pendente'
        : 'Firebase não configurado';

    const driveStatusClass = driveConnected
      ? 'status-pill--ok'
      : files.length > 0
        ? 'status-pill--ok'
        : driveExpired
          ? 'status-pill--warn'
          : '';
    const driveStatusLabel = driveConnected
      ? `Drive ativo${folderName ? ` · ${folderName}` : ''}`
      : files.length > 0
        ? `Catálogo salvo${folderName ? ` · ${folderName}` : ''}`
        : driveExpired
          ? 'Token do Drive expirado'
          : driveConfigured
            ? 'Drive pronto para conectar'
            : 'Drive não configurado';

    let bodyMarkup = '';

    if (!firebaseReady && !driveConfigured) {
      bodyMarkup = `
        <div class="state-surface">
          <div class="state-surface__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          </div>
          <h2>Configure sua biblioteca pessoal</h2>
          <p>Insira as credenciais públicas do seu projeto Firebase, o OAuth Web Client ID do Google Cloud e o ID da sua pasta de PDFs no Google Drive.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-lib-open-setup">Abrir Configurações</button>
          </div>
          <div class="divider-label">ou teste o leitor agora mesmo</div>
          <div class="state-surface__actions">
            <label class="btn btn--secondary" for="input-local-pdf-lib">
              Abrir PDF local (teste)
              <input type="file" id="input-local-pdf-lib" accept="application/pdf" class="sr-only" />
            </label>
          </div>
        </div>
      `;
    } else if (firebaseReady && !user) {
      bodyMarkup = `
        <div class="state-surface">
          <div class="state-surface__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
          </div>
          <h2>Entre com sua conta Google</h2>
          <p>O login via Firebase Authentication protege seus grifos, notas e última página lida, mantendo tudo sincronizado entre PC e celular.</p>
          <div class="state-surface__actions">
            <button type="button" class="gsi-material-button" id="btn-lib-firebase-login">
              ${GOOGLE_G_SVG}
              <span>Entrar com Google</span>
            </button>
            <label class="btn btn--secondary" for="input-local-pdf-lib">
              Abrir PDF local
              <input type="file" id="input-local-pdf-lib" accept="application/pdf" class="sr-only" />
            </label>
          </div>
        </div>
      `;
    } else if (!driveConfigured || !folderId) {
      bodyMarkup = `
        <div class="state-surface">
          <div class="state-surface__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          </div>
          <h2>Vincule sua pasta de estudos no Google Drive</h2>
          <p>Informe o <strong>OAuth Web Client ID</strong> e o <strong>link ou ID da pasta</strong> onde ficam seus livros e artigos de Nutrição em PDF.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-lib-open-setup">Configurar Google Drive</button>
            <label class="btn btn--secondary" for="input-local-pdf-lib">
              Abrir PDF local
              <input type="file" id="input-local-pdf-lib" accept="application/pdf" class="sr-only" />
            </label>
          </div>
        </div>
      `;
    } else if (!driveConnected && files.length === 0) {
      bodyMarkup = `
        <div class="state-surface">
          <div class="state-surface__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
          </div>
          <h2>${driveExpired ? 'Sessão do Drive expirada' : 'Conecte seu Google Drive'}</h2>
          <p>Autorize acesso somente leitura (<code>drive.readonly</code>) para carregar a lista de PDFs da sua pasta. Depois, o catálogo e os livros abertos ficam em cache local neste dispositivo.</p>
          <div class="state-surface__actions">
            <button type="button" class="gsi-material-button" id="btn-lib-connect-drive">
              ${GOOGLE_G_SVG}
              <span>${driveExpired ? 'Reconectar Drive' : 'Conectar Google Drive'}</span>
            </button>
            <label class="btn btn--secondary" for="input-local-pdf-lib">
              Abrir PDF local
              <input type="file" id="input-local-pdf-lib" accept="application/pdf" class="sr-only" />
            </label>
          </div>
        </div>
      `;
    } else if (loadingFiles) {
      bodyMarkup = `
        <div class="state-surface">
          <div class="spinner spinner--dark" style="margin: 0 auto 14px;" aria-hidden="true"></div>
          <h2>Carregando PDFs da pasta...</h2>
          <p>Consultando Google Drive API v3 em modo somente leitura.</p>
        </div>
      `;
    } else if (filesError) {
      bodyMarkup = `
        <div class="state-surface" role="alert">
          <h2>Não foi possível listar a pasta</h2>
          <p>${escapeHtml(filesError)}</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-lib-refresh">Tentar novamente</button>
            <button type="button" class="btn btn--secondary" id="btn-lib-open-setup">Verificar Pasta / Client ID</button>
          </div>
        </div>
      `;
    } else if (filteredFiles.length === 0) {
      bodyMarkup = `
        <div class="state-surface">
          <h2>${files.length === 0 ? 'Nenhum PDF encontrado nesta pasta' : 'Nenhum arquivo corresponde ao filtro'}</h2>
          <p>${
            files.length === 0
              ? 'Verifique se os arquivos da pasta selecionada possuem extensão .pdf e não estão na lixeira.'
              : 'Tente limpar o campo de busca ou atualizar a lista.'
          }</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--secondary" id="btn-lib-refresh">Atualizar lista</button>
          </div>
        </div>
      `;
    } else {
      const cardsHtml = filteredFiles
        .map((file) => {
          const progress = progressMap?.[file.id];
          const lastPage = progress?.lastPage || 0;
          const totalPages = progress?.totalPages || 0;
          const pct = totalPages > 0 ? Math.min(100, Math.round((lastPage / totalPages) * 100)) : 0;
          const isCachedOffline = Boolean(cachedPdfIds && cachedPdfIds.has(file.id));

          return `
            <article class="pdf-card">
              <div class="pdf-card__head">
                <div class="pdf-badge" aria-hidden="true">PDF</div>
                <div class="pdf-card__info">
                  <h3 class="pdf-card__title" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</h3>
                  <div class="pdf-card__meta">
                    <span>${formatFileSize(file.size)}</span>
                    ${file.modifiedTime ? `<span>· ${formatShortDate(file.modifiedTime)}</span>` : ''}
                  </div>
                </div>
              </div>

              ${
                lastPage > 0
                  ? `
                <div class="pdf-card__progress">
                  <div class="progress-row">
                    <span>Última página lida</span>
                    <strong>Pág. ${lastPage}${totalPages ? ` / ${totalPages}` : ''}</strong>
                  </div>
                  <div class="progress-bar">
                    <div class="progress-bar__fill" style="width: ${pct}%;"></div>
                  </div>
                </div>
              `
                  : ''
              }

              <div class="pdf-card__footer">
                ${
                  isCachedOffline
                    ? '<span class="stage-tag stage-tag--cached" title="Salvo em cache neste dispositivo — abre instantaneamente sem login do Drive">Salvo offline</span>'
                    : '<span class="stage-tag" title="Indexação em lotes no IndexedDB chega na Etapa 3">Drive · Etapa 3</span>'
                }
                <button type="button" class="btn btn--primary btn--sm" data-open-file-id="${escapeHtml(file.id)}">
                  ${lastPage > 1 ? `Continuar (${lastPage})` : 'Ler PDF'}
                </button>
              </div>
            </article>
          `;
        })
        .join('');

      bodyMarkup = `<div class="pdf-grid">${cardsHtml}</div>`;
    }

    container.innerHTML = `
      <div class="page-container">
        <div class="library-hero">
          <div class="library-hero__top">
            <div>
              <h2 class="section-heading">Biblioteca de Estudos</h2>
              <p class="section-lead">Acervo privado de Nutrição no Google Drive com progresso sincronizado.</p>
            </div>
            <div class="status-row">
              <span class="status-pill ${firebaseStatusClass}">
                <span class="status-pill__dot" aria-hidden="true"></span>
                ${escapeHtml(firebaseStatusLabel)}
              </span>
              <span class="status-pill ${driveStatusClass}">
                <span class="status-pill__dot" aria-hidden="true"></span>
                ${escapeHtml(driveStatusLabel)}
              </span>
            </div>
          </div>
        </div>

        <div class="toolbar-card">
          <div class="search-field">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input
              type="search"
              id="input-library-search"
              placeholder="Filtrar PDFs por nome (busca por termos no texto chega na Etapa 3)..."
              value="${escapeHtml(searchQuery)}"
              aria-label="Filtrar documentos da biblioteca"
            />
          </div>
          <div class="toolbar-actions">
            ${
              driveConfigured && folderId
                ? `
              <button type="button" class="btn btn--secondary btn--sm" id="btn-toolbar-sync-drive">
                <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
                <span>${driveConnected ? 'Atualizar Drive' : 'Conectar Drive'}</span>
              </button>
            `
                : ''
            }
            <label class="btn btn--ghost btn--sm" for="input-local-pdf-toolbar">
              <span>PDF local</span>
              <input type="file" id="input-local-pdf-toolbar" accept="application/pdf" class="sr-only" />
            </label>
          </div>
        </div>

        ${bodyMarkup}
      </div>
    `;

    // Bind events
    const searchInput = container.querySelector('#input-library-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        const pos = e.target.selectionStart;
        render(state);
        const nextInput = container.querySelector('#input-library-search');
        if (nextInput) {
          nextInput.focus();
          if (typeof pos === 'number') {
            nextInput.setSelectionRange(pos, pos);
          }
        }
      });
    }

    container.querySelector('#btn-lib-open-setup')?.addEventListener('click', () => callbacks.onOpenSetup?.());
    container.querySelector('#btn-lib-firebase-login')?.addEventListener('click', () => callbacks.onFirebaseLogin?.());
    container.querySelector('#btn-lib-connect-drive')?.addEventListener('click', () => callbacks.onConnectDrive?.());
    container.querySelector('#btn-lib-refresh')?.addEventListener('click', () => callbacks.onRefreshDrive?.());
    container.querySelector('#btn-toolbar-sync-drive')?.addEventListener('click', () => {
      if (driveConnected) {
        callbacks.onRefreshDrive?.();
      } else {
        callbacks.onConnectDrive?.();
      }
    });

    const handleLocalPick = (e) => {
      const file = e.target.files?.[0];
      if (file) callbacks.onOpenLocalFile?.(file);
      e.target.value = '';
    };
    container.querySelector('#input-local-pdf-lib')?.addEventListener('change', handleLocalPick);
    container.querySelector('#input-local-pdf-toolbar')?.addEventListener('change', handleLocalPick);

    container.querySelectorAll('[data-open-file-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fileId = btn.getAttribute('data-open-file-id');
        const target = (files || []).find((f) => f.id === fileId);
        if (target) callbacks.onOpenDriveFile?.(target);
      });
    });
  }

  return { render };
}
