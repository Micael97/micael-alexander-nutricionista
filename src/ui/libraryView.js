/**
 * Aba 1 — Biblioteca e Busca Rápida (Etapa 1 + Etapa 3)
 *
 * Funcionalidades:
 * - Login via Firebase Auth (Google Sign-In) + Drive API v3 (catálogo + cache offline).
 * - Campo de busca rápida por termos e tópicos nos PDFs já indexados no IndexedDB
 *   (exibindo nome do arquivo, número da página e trecho destacado; ao clicar, abre direto na página).
 * - Botão para indexar / reindexar cada PDF sob demanda em lotes (com barra de progresso e Cancelar).
 * - Tópicos/tags personalizados por documento sincronizados no Firestore.
 */

import { formatFileSize, formatShortDate } from '../services/driveService.js';
import { normalizeSearchText, searchIndexedContent } from '../services/searchIndexService.js';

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

/**
 * Destaca termos pesquisados ignorando acentos (ex.: "nutricao" destaca "Nutrição").
 */
function highlightAccentInsensitive(text, rawQuery) {
  const str = String(text || '');
  const tokens = normalizeSearchText(rawQuery)
    .split(' ')
    .filter((t) => t.length >= 2);

  if (tokens.length === 0) return escapeHtml(str);

  // Mapeia cada caractere normalizado de volta ao índice no texto original
  const chars = Array.from(str);
  const normChars = chars.map((ch) => ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase());
  const normStr = normChars.join('');

  const marks = new Array(chars.length).fill(false);
  for (const token of tokens) {
    let from = 0;
    while (from < normStr.length) {
      const idx = normStr.indexOf(token, from);
      if (idx === -1) break;
      for (let i = idx; i < idx + token.length && i < marks.length; i++) {
        marks[i] = true;
      }
      from = idx + token.length;
    }
  }

  let html = '';
  let inMark = false;
  for (let i = 0; i < chars.length; i++) {
    if (marks[i] && !inMark) {
      html += '<mark class="search-hit">';
      inMark = true;
    } else if (!marks[i] && inMark) {
      html += '</mark>';
      inMark = false;
    }
    html += escapeHtml(chars[i]);
  }
  if (inMark) html += '</mark>';
  return html;
}

export function createLibraryView(container, callbacks) {
  let searchQuery = '';
  let selectedTopic = 'all';
  let searchResults = [];
  let searchingContent = false;
  let searchTimer = null;
  let searchSerial = 0;
  let lastState = null;

  function collectAllTopics(files, progressMap) {
    const set = new Set();
    for (const file of files || []) {
      const tags = progressMap?.[file.id]?.tags || [];
      for (const t of tags) {
        if (t && t.trim()) set.add(t.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }

  function buildSearchResultsMarkup(state) {
    const q = searchQuery.trim();
    if (q.length < 2) return '';

    const indexedCount = Object.keys(state.indexedDocs || {}).length;
    if (indexedCount === 0) {
      return `
        <div class="search-results-panel">
          <div class="search-results-panel__head">
            <strong>Busca no conteúdo dos PDFs</strong>
            <span class="stage-tag">Nenhum PDF indexado ainda</span>
          </div>
          <p class="form-hint" style="margin: 6px 0 0;">
            Clique em <strong>Indexar busca</strong> em qualquer PDF abaixo para pesquisar termos dentro das páginas (armazenado localmente em IndexedDB).
          </p>
        </div>
      `;
    }

    if (searchingContent) {
      return `
        <div class="search-results-panel">
          <div class="search-results-panel__head">
            <strong>Buscando “${escapeHtml(q)}” nos PDFs indexados...</strong>
          </div>
        </div>
      `;
    }

    if (searchResults.length === 0) {
      return `
        <div class="search-results-panel">
          <div class="search-results-panel__head">
            <strong>Busca no texto (${indexedCount} ${indexedCount === 1 ? 'PDF indexado' : 'PDFs indexados'})</strong>
            <span class="stage-tag">0 ocorrências</span>
          </div>
          <p class="form-hint" style="margin: 6px 0 0;">
            Nenhuma página indexada contém “${escapeHtml(q)}”. Se o termo estiver em outro livro, indexe-o pelo botão <strong>Indexar busca</strong>.
          </p>
        </div>
      `;
    }

    const hitsHtml = searchResults
      .map(
        (hit, idx) => `
        <button type="button" class="search-hit-card" data-search-hit-idx="${idx}">
          <div class="search-hit-card__top">
            <span class="search-hit-card__file">${escapeHtml(hit.fileName)}</span>
            <span class="page-pill">Pág. ${hit.pageNumber}</span>
          </div>
          <p class="search-hit-card__snippet">${highlightAccentInsensitive(hit.snippet, q)}</p>
        </button>
      `
      )
      .join('');

    return `
      <div class="search-results-panel">
        <div class="search-results-panel__head">
          <strong>Ocorrências nos PDFs indexados</strong>
          <span class="status-pill status-pill--ok">${searchResults.length} ${searchResults.length === 1 ? 'página' : 'páginas'}</span>
        </div>
        <div class="search-hits-list">${hitsHtml}</div>
      </div>
    `;
  }

  function buildCardsAreaMarkup(state) {
    const {
      firebaseReady,
      driveConfigured,
      user,
      driveConnected,
      driveExpired,
      folderId,
      files,
      localSessionFiles,
      loadingFiles,
      filesError,
      progressMap,
      cachedPdfIds,
      indexedDocs,
      indexingState,
    } = state;

    const combinedFiles = [...(localSessionFiles || []), ...(files || [])];
    const queryNorm = normalizeSearchText(searchQuery);

    const filteredFiles = combinedFiles.filter((file) => {
      const tags = progressMap?.[file.id]?.tags || [];
      if (selectedTopic !== 'all' && !tags.includes(selectedTopic)) {
        return false;
      }
      if (!queryNorm) return true;
      const titleNorm = normalizeSearchText(file.name);
      const tagsNorm = normalizeSearchText(tags.join(' '));
      return titleNorm.includes(queryNorm) || tagsNorm.includes(queryNorm);
    });

    if (combinedFiles.length === 0) {
      if (!firebaseReady && !driveConfigured) {
        return `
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
      }
      if (firebaseReady && !user) {
        return `
          <div class="state-surface">
            <div class="state-surface__icon">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            </div>
            <h2>Entre com sua conta Google</h2>
            <p>O login via Firebase Authentication protege seus grifos, notas, tópicos e última página lida, sincronizando tudo entre PC e celular.</p>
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
      }
      if (!driveConfigured || !folderId) {
        return `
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
      }
      if (!driveConnected) {
        return `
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
      }
    }

    if (loadingFiles) {
      return `
        <div class="state-surface">
          <div class="spinner spinner--dark" style="margin: 0 auto 14px;" aria-hidden="true"></div>
          <h2>Carregando PDFs da pasta...</h2>
          <p>Consultando Google Drive API v3 em modo somente leitura.</p>
        </div>
      `;
    }

    if (filesError) {
      return `
        <div class="state-surface" role="alert">
          <h2>Não foi possível listar a pasta</h2>
          <p>${escapeHtml(filesError)}</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-lib-refresh">Tentar novamente</button>
            <button type="button" class="btn btn--secondary" id="btn-lib-open-setup">Verificar Pasta / Client ID</button>
          </div>
        </div>
      `;
    }

    if (filteredFiles.length === 0) {
      return `
        <div class="state-surface">
          <h2>${combinedFiles.length === 0 ? 'Nenhum PDF encontrado nesta pasta' : 'Nenhum título ou tópico corresponde ao filtro'}</h2>
          <p>${
            combinedFiles.length === 0
              ? 'Verifique se os arquivos da pasta selecionada possuem extensão .pdf e não estão na lixeira.'
              : 'Veja acima se houve ocorrências no conteúdo dos PDFs indexados ou limpe o filtro.'
          }</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--secondary" id="btn-lib-refresh">Atualizar lista</button>
          </div>
        </div>
      `;
    }

    const cardsHtml = filteredFiles
      .map((file) => {
        const progress = progressMap?.[file.id];
        const lastPage = progress?.lastPage || 0;
        const totalPages = progress?.totalPages || 0;
        const tags = Array.isArray(progress?.tags) ? progress.tags : [];
        const pct = totalPages > 0 ? Math.min(100, Math.round((lastPage / totalPages) * 100)) : 0;
        const isCachedOffline = Boolean(cachedPdfIds && cachedPdfIds.has(file.id));
        const indexMeta = indexedDocs?.[file.id];
        const isIndexingThis = indexingState?.fileId === file.id;
        const anotherIndexing = Boolean(indexingState && indexingState.fileId !== file.id);

        const tagsMarkup =
          tags.length > 0
            ? `<div class="pdf-card__tags">${tags
                .map((t) => `<span class="topic-chip">${escapeHtml(t)}</span>`)
                .join('')}</div>`
            : '';

        let indexProgressBlock = '';
        if (isIndexingThis) {
          const idxPct = indexingState.percent || 0;
          indexProgressBlock = `
            <div class="indexing-box">
              <div class="progress-row">
                <span>${escapeHtml(indexingState.stage || 'Indexando páginas...')}</span>
                <strong>${indexingState.currentPage || 0}/${indexingState.totalPages || '?'} (${idxPct}%)</strong>
              </div>
              <div class="progress-bar">
                <div class="progress-bar__fill" style="width: ${Math.max(6, idxPct)}%;"></div>
              </div>
            </div>
          `;
        }

        return `
          <article class="pdf-card">
            <div class="pdf-card__head">
              <div class="pdf-badge" aria-hidden="true">${file.source === 'local' ? 'LOC' : 'PDF'}</div>
              <div class="pdf-card__info">
                <h3 class="pdf-card__title" title="${escapeHtml(file.name)}">${highlightAccentInsensitive(file.name, searchQuery)}</h3>
                <div class="pdf-card__meta">
                  <span>${formatFileSize(file.size)}</span>
                  ${file.modifiedTime ? `<span>· ${formatShortDate(file.modifiedTime)}</span>` : ''}
                  ${isCachedOffline ? '<span class="meta-offline-dot">· Offline</span>' : ''}
                </div>
              </div>
            </div>

            ${tagsMarkup}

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

            ${indexProgressBlock}

            <div class="pdf-card__footer pdf-card__footer--wrap">
              <div class="pdf-card__tools">
                ${
                  isIndexingThis
                    ? `<button type="button" class="btn btn--danger-ghost btn--sm" data-cancel-index="true">Cancelar</button>`
                    : indexMeta
                      ? `<button type="button" class="btn btn--ghost btn--sm" data-index-file-id="${escapeHtml(file.id)}" ${anotherIndexing ? 'disabled' : ''} title="Indexado em ${indexMeta.totalPages} páginas. Clique para reindexar.">✓ Indexado (${indexMeta.totalPages}p)</button>`
                      : `<button type="button" class="btn btn--secondary btn--sm" data-index-file-id="${escapeHtml(file.id)}" ${anotherIndexing ? 'disabled' : ''} title="Extrair texto em lotes no IndexedDB para busca rápida">Indexar busca</button>`
                }
                <button type="button" class="btn btn--ghost btn--sm" data-tags-file-id="${escapeHtml(file.id)}" title="Gerenciar tópicos/tags deste PDF">
                  ${tags.length > 0 ? 'Tópicos' : '+ Tópicos'}
                </button>
              </div>
              <button type="button" class="btn btn--primary btn--sm" data-open-file-id="${escapeHtml(file.id)}">
                ${lastPage > 1 ? `Continuar (${lastPage})` : 'Ler PDF'}
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    return `<div class="pdf-grid">${cardsHtml}</div>`;
  }

  function bindDynamicResults(state) {
    const searchRoot = container.querySelector('#library-search-results');
    const cardsRoot = container.querySelector('#library-cards-root');
    const combinedFiles = [...(state.localSessionFiles || []), ...(state.files || [])];

    searchRoot?.querySelectorAll('[data-search-hit-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-search-hit-idx'));
        const hit = searchResults[idx];
        if (hit) callbacks.onOpenSearchHit?.(hit);
      });
    });

    cardsRoot?.querySelector('#btn-lib-open-setup')?.addEventListener('click', () => callbacks.onOpenSetup?.());
    cardsRoot?.querySelector('#btn-lib-firebase-login')?.addEventListener('click', () => callbacks.onFirebaseLogin?.());
    cardsRoot?.querySelector('#btn-lib-connect-drive')?.addEventListener('click', () => callbacks.onConnectDrive?.());
    cardsRoot?.querySelector('#btn-lib-refresh')?.addEventListener('click', () => callbacks.onRefreshDrive?.());

    cardsRoot?.querySelector('#input-local-pdf-lib')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) callbacks.onOpenLocalFile?.(file);
      e.target.value = '';
    });

    cardsRoot?.querySelectorAll('[data-open-file-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fileId = btn.getAttribute('data-open-file-id');
        const target = combinedFiles.find((f) => f.id === fileId);
        if (target) callbacks.onOpenFile?.(target);
      });
    });

    cardsRoot?.querySelectorAll('[data-index-file-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fileId = btn.getAttribute('data-index-file-id');
        const target = combinedFiles.find((f) => f.id === fileId);
        if (target) callbacks.onIndexFile?.(target);
      });
    });

    cardsRoot?.querySelectorAll('[data-cancel-index]').forEach((btn) => {
      btn.addEventListener('click', () => callbacks.onCancelIndexing?.());
    });

    cardsRoot?.querySelectorAll('[data-tags-file-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fileId = btn.getAttribute('data-tags-file-id');
        const target = combinedFiles.find((f) => f.id === fileId);
        if (target) callbacks.onEditDocumentTags?.(target);
      });
    });
  }

  function updateDynamicSectionsOnly(state) {
    const searchRoot = container.querySelector('#library-search-results');
    const cardsRoot = container.querySelector('#library-cards-root');
    if (searchRoot) searchRoot.innerHTML = buildSearchResultsMarkup(state);
    if (cardsRoot) cardsRoot.innerHTML = buildCardsAreaMarkup(state);
    bindDynamicResults(state);
  }

  function triggerFullTextSearch(state) {
    window.clearTimeout(searchTimer);
    const q = searchQuery.trim();
    if (q.length < 2) {
      searchResults = [];
      searchingContent = false;
      updateDynamicSectionsOnly(state);
      return;
    }

    searchingContent = true;
    updateDynamicSectionsOnly(state);

    const serial = ++searchSerial;
    searchTimer = window.setTimeout(async () => {
      const hits = await searchIndexedContent(q);
      if (serial !== searchSerial) return;
      searchResults = hits;
      searchingContent = false;
      updateDynamicSectionsOnly(lastState || state);
    }, 150);
  }

  function render(state) {
    lastState = state;
    const {
      firebaseReady,
      driveConfigured,
      user,
      driveConnected,
      driveExpired,
      folderId,
      folderName,
      files,
      localSessionFiles,
      progressMap,
      indexedDocs,
    } = state;

    const combinedFiles = [...(localSessionFiles || []), ...(files || [])];
    const allTopics = collectAllTopics(combinedFiles, progressMap);
    if (selectedTopic !== 'all' && !allTopics.includes(selectedTopic)) {
      selectedTopic = 'all';
    }

    const indexedCount = Object.keys(indexedDocs || {}).length;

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

    const topicPillsHtml =
      allTopics.length > 0
        ? `
        <div class="notebook-shelf" role="group" aria-label="Filtrar por tópico">
          <button type="button" class="notebook-shelf-pill ${selectedTopic === 'all' ? 'is-active' : ''}" data-lib-topic="all">Todos os tópicos</button>
          ${allTopics
            .map(
              (topic) =>
                `<button type="button" class="notebook-shelf-pill ${selectedTopic === topic ? 'is-active' : ''}" data-lib-topic="${escapeHtml(topic)}">${escapeHtml(topic)}</button>`
            )
            .join('')}
        </div>
      `
        : '';

    container.innerHTML = `
      <div class="page-container">
        <div class="library-hero">
          <div class="library-hero__top">
            <div>
              <h2 class="section-heading">Biblioteca e Busca Rápida</h2>
              <p class="section-lead">Acervo privado de Nutrição com busca em texto completo (IndexedDB) e tópicos sincronizados.</p>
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
              ${
                indexedCount > 0
                  ? `<span class="status-pill status-pill--ok"><span class="status-pill__dot" aria-hidden="true"></span>${indexedCount} ${indexedCount === 1 ? 'PDF indexado' : 'PDFs indexados'}</span>`
                  : ''
              }
            </div>
          </div>
        </div>

        <div class="toolbar-card">
          <div class="search-field">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input
              type="search"
              id="input-library-search"
              placeholder="Buscar por termos nos PDFs indexados, títulos ou tópicos..."
              value="${escapeHtml(searchQuery)}"
              aria-label="Buscar por termos, títulos ou tópicos na biblioteca"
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

        ${topicPillsHtml}

        <div id="library-search-results">${buildSearchResultsMarkup(state)}</div>
        <div id="library-cards-root">${buildCardsAreaMarkup(state)}</div>
      </div>
    `;

    // Bind static toolbar & topic filter events
    const searchInput = container.querySelector('#input-library-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        triggerFullTextSearch(lastState || state);
      });
    }

    container.querySelector('#btn-toolbar-sync-drive')?.addEventListener('click', () => {
      if (driveConnected) {
        callbacks.onRefreshDrive?.();
      } else {
        callbacks.onConnectDrive?.();
      }
    });

    container.querySelector('#input-local-pdf-toolbar')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) callbacks.onOpenLocalFile?.(file);
      e.target.value = '';
    });

    container.querySelectorAll('[data-lib-topic]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedTopic = btn.getAttribute('data-lib-topic') || 'all';
        render(lastState || state);
      });
    });

    bindDynamicResults(state);
  }

  return {
    render,
    refreshDynamic(state) {
      lastState = state;
      updateDynamicSectionsOnly(state);
    },
  };
}
