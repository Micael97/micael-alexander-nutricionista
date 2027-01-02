/**
 * Aba 1 — Biblioteca e Busca Rápida
 *
 * Recursos:
 * - Capas reais nos cards de PDF (miniatura local da Página 1 em IndexedDB + thumbnailLink do Drive).
 * - Busca rápida por termos tanto nos PDFs indexados (IndexedDB com número da página e trecho)
 *   quanto nos livros NÃO indexados diretamente via Google Drive API v3 (`fullText contains`).
 * - Campo dedicado somente com os Termos ao lado de "PDF local" (termos salvos + tópicos dos PDFs,
 *   clicáveis para buscar em toda a biblioteca com 1 toque).
 * - Indexação/reindexação em lotes sob demanda + Tópicos/tags por documento sincronizados no Firestore.
 */

import { formatFileSize, formatShortDate } from '../services/driveService.js';
import { normalizeSearchText, searchIndexedContent } from '../services/searchIndexService.js';

const SAVED_TERMS_KEY = 'man_saved_study_terms_v1';

const DEFAULT_NUTRITION_TERMS = [
  'Insulina',
  'Proteína',
  'Leucina',
  'Microbiota',
  'Vitamina D',
  'Sarcopenia',
  'Comportamento alimentar',
  'Glicólise',
];

const GOOGLE_G_SVG = `
  <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" class="gsi-icon" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
  </svg>
`;

function loadSavedTerms() {
  try {
    const raw = window.localStorage.getItem(SAVED_TERMS_KEY);
    if (!raw) return [...DEFAULT_NUTRITION_TERMS];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? parsed : [...DEFAULT_NUTRITION_TERMS];
  } catch {
    return [...DEFAULT_NUTRITION_TERMS];
  }
}

function saveTermsList(terms) {
  try {
    window.localStorage.setItem(SAVED_TERMS_KEY, JSON.stringify(terms));
  } catch {
    // ignora
  }
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function highlightAccentInsensitive(text, rawQuery) {
  const str = String(text || '');
  const tokens = normalizeSearchText(rawQuery)
    .split(' ')
    .filter((t) => t.length >= 2);

  if (tokens.length === 0) return escapeHtml(str);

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
  let selectedFolder = 'all';
  let visibleCardsLimit = 80;
  let termsPanelOpen = false;
  let savedTerms = loadSavedTerms();
  let searchResults = [];
  let driveSearchResults = [];
  let driveSearchScope = 'all'; // 'all' (todo o Drive) | 'folder' (só pasta principal)
  let searchingContent = false;
  let searchingDrive = false;
  let driveSearchError = '';
  let searchTimer = null;
  let searchSerial = 0;
  let driveSearchSerial = 0;
  let lastState = null;

  function collectFoldersSummary(files, mainFolderName = '') {
    const map = new Map();
    const fallbackMain = String(mainFolderName || '').replace(/\s+/g, ' ').trim() || 'Pasta principal';
    for (const file of files || []) {
      if (file.source === 'local') continue;
      const inMain = file.inMainFolder !== false;
      const rawName = String(file.folderName || '').replace(/\s+/g, ' ').trim();
      const label = inMain ? rawName || fallbackMain : rawName || 'Outra pasta';
      const key = inMain ? '__main__' : file.folderId || label;
      const entry = map.get(key) || { key, label, count: 0, inMainFolder: inMain };
      entry.count += 1;
      map.set(key, entry);
    }
    return Array.from(map.values()).sort((a, b) => {
      if (a.inMainFolder !== b.inMainFolder) return a.inMainFolder ? -1 : 1;
      if (b.count !== a.count) return b.count - a.count;
      return a.label.localeCompare(b.label, 'pt-BR');
    });
  }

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

  function getMergedTerms(state) {
    const combinedFiles = [...(state.localSessionFiles || []), ...(state.files || [])];
    const docTopics = collectAllTopics(combinedFiles, state.progressMap);
    const seen = new Set();
    const list = [];
    for (const term of [...savedTerms, ...docTopics]) {
      const key = normalizeSearchText(term);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      list.push(term);
    }
    return list;
  }

  function buildCoverMarkup(file, coversMap) {
    const localCover = coversMap?.[file.id] || '';
    const driveThumb = file.thumbnailLink || '';
    const src = localCover || driveThumb;
    const cleanTitle = String(file.name || '').replace(/\.pdf$/i, '');
    const needsProxyCover = !src && file.source === 'proxy';

    if (src) {
      return `
        <div class="pdf-cover" data-cover-file-id="${escapeHtml(file.id)}" aria-hidden="true">
          <img
            src="${escapeHtml(src)}"
            alt=""
            class="pdf-cover__img"
            loading="lazy"
            referrerpolicy="no-referrer"
            onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';"
          />
          <div class="pdf-cover__fallback" style="display: none;">
            <span class="pdf-cover__tag">${file.source === 'local' ? 'LOCAL' : 'PDF'}</span>
            <span class="pdf-cover__mini-title">${escapeHtml(cleanTitle.slice(0, 34))}</span>
          </div>
        </div>
      `;
    }

    return `
      <div class="pdf-cover" data-cover-file-id="${escapeHtml(file.id)}" ${needsProxyCover ? 'data-needs-proxy-cover="1"' : ''} aria-hidden="true">
        <div class="pdf-cover__fallback">
          <span class="pdf-cover__tag">${file.source === 'local' ? 'LOCAL' : 'PDF'}</span>
          <span class="pdf-cover__mini-title">${escapeHtml(cleanTitle.slice(0, 34))}</span>
        </div>
      </div>
    `;
  }

  function buildTermsDrawerMarkup(state) {
    if (!termsPanelOpen) return '';
    const allTerms = getMergedTerms(state);

    return `
      <div class="terms-panel" id="library-terms-panel">
        <div class="terms-panel__head">
          <strong>Termos de Estudo</strong>
          <form class="terms-add-form" id="form-add-study-term">
            <input
              type="text"
              id="input-new-study-term"
              class="form-control terms-add-input"
              maxlength="60"
              placeholder="Novo termo (ex.: Creatina, Ferro)..."
              aria-label="Adicionar novo termo de estudo"
            />
            <button type="submit" class="btn btn--secondary btn--sm">+ Salvar</button>
          </form>
        </div>
        <div class="terms-chips-list">
          ${allTerms
            .map((term) => {
              const isCustom = savedTerms.includes(term);
              const isActive = normalizeSearchText(searchQuery) === normalizeSearchText(term);
              return `
                <span class="term-pill ${isActive ? 'is-active' : ''}">
                  <button type="button" class="term-pill__btn" data-pick-term="${escapeHtml(term)}">${escapeHtml(term)}</button>
                  ${
                    isCustom
                      ? `<button type="button" class="term-pill__del" data-del-term="${escapeHtml(term)}" aria-label="Remover termo ${escapeHtml(term)}">×</button>`
                      : ''
                  }
                </span>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  function isFullyIndexed(indexedDocs, fileId) {
    const meta = indexedDocs?.[fileId];
    return Boolean(meta && meta.partial !== true);
  }

  function getFullyIndexedIds(indexedDocs) {
    const set = new Set();
    for (const [id, meta] of Object.entries(indexedDocs || {})) {
      if (meta && meta.partial !== true) {
        set.add(id);
      }
    }
    return set;
  }

  function buildIndexAllButtonMarkup(state) {
    const batch = state.batchIndexState;
    if (batch) {
      return `
        <button
          type="button"
          class="btn btn--danger-ghost btn--sm"
          id="btn-toolbar-cancel-batch"
          title="Pausar indexação em lote (os livros já concluídos permanecem salvos)"
        >
          <span>Parar (${batch.currentIndex}/${batch.totalBooks})</span>
        </button>
      `;
    }

    const combinedFiles = [...(state.localSessionFiles || []), ...(state.files || [])];
    if (combinedFiles.length === 0) return '';

    const pendingCount = combinedFiles.filter(
      (f) => f?.id && !isFullyIndexed(state.indexedDocs, f.id)
    ).length;

    if (pendingCount === 0) {
      return `
        <button
          type="button"
          class="btn btn--ghost btn--sm"
          id="btn-toolbar-index-all"
          disabled
          title="Todos os livros já estão indexados para busca instantânea"
        >
          <span>✓ Todos indexados</span>
        </button>
      `;
    }

    return `
      <button
        type="button"
        class="btn btn--secondary btn--sm"
        id="btn-toolbar-index-all"
        ${state.indexingState ? 'disabled' : ''}
        title="Extrair o texto de todos os ${pendingCount} livros pendentes para busca instantânea (inclusive offline)"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
        <span>Indexar todos (${pendingCount})</span>
      </button>
    `;
  }

  function buildBatchIndexBannerMarkup(state) {
    const b = state.batchIndexState;
    if (!b) return '';

    const bookPct = Math.max(0, Math.min(100, Number(b.percent) || 0));
    const overallPct = Math.min(
      100,
      Math.max(
        2,
        Math.round((((Math.max(1, b.currentIndex) - 1) + bookPct / 100) / Math.max(1, b.totalBooks)) * 100)
      )
    );
    const pageDetail = b.totalPages
      ? `Pág. ${b.currentPage || 0}/${b.totalPages} (${bookPct}%)`
      : `${bookPct}%`;

    return `
      <div class="batch-index-banner" role="status" aria-live="polite">
        <div class="batch-index-banner__top">
          <div class="batch-index-banner__title-wrap">
            <strong>Indexando biblioteca · Livro ${b.currentIndex} de ${b.totalBooks} (${overallPct}%)</strong>
            <span class="batch-index-banner__book" title="${escapeHtml(b.fileName || '')}">${escapeHtml(b.fileName || '')}</span>
          </div>
          <button type="button" class="btn btn--danger-ghost btn--sm" data-cancel-index="true">
            Parar
          </button>
        </div>
        <div class="progress-bar">
          <div class="progress-bar__fill" style="width: ${overallPct}%;"></div>
        </div>
        <div class="batch-index-banner__meta">
          <span>${escapeHtml(b.stage || 'Extraindo texto...')} · ${escapeHtml(pageDetail)}</span>
          <span>${b.completed || 0} ${b.completed === 1 ? 'salvo' : 'salvos'}${b.failed ? ` · ${b.failed} ignorado(s)` : ''} · você pode parar e retomar depois</span>
        </div>
      </div>
    `;
  }

  function buildSearchResultsMarkup(state) {
    const q = searchQuery.trim();
    if (q.length < 2) return '';

    const indexedIds = getFullyIndexedIds(state.indexedDocs);
    const indexedCount = indexedIds.size;

    // 1. Resultados locais em PDFs indexados (com página exata e trecho)
    let localSection = '';
    if (searchingContent) {
      localSection = `
        <div class="search-results-block">
          <div class="search-results-panel__head">
            <strong>Buscando “${escapeHtml(q)}” nos PDFs indexados...</strong>
          </div>
        </div>
      `;
    } else if (searchResults.length > 0) {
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

      localSection = `
        <div class="search-results-block">
          <div class="search-results-panel__head">
            <strong>Nos PDFs indexados (página exata)</strong>
            <span class="status-pill status-pill--ok">${searchResults.length} ${searchResults.length === 1 ? 'página' : 'páginas'}</span>
          </div>
          <div class="search-hits-list">${hitsHtml}</div>
        </div>
      `;
    } else if (indexedCount > 0) {
      localSection = `
        <div class="search-results-block">
          <div class="search-results-panel__head">
            <strong>Nos PDFs indexados (${indexedCount})</strong>
            <span class="stage-tag">0 ocorrências locais</span>
          </div>
        </div>
      `;
    } else {
      localSection = `
        <div class="search-results-block">
          <div class="search-results-panel__head">
            <strong>Nos PDFs indexados (0)</strong>
            <span class="stage-tag">Indexe livros para ver página exata</span>
          </div>
        </div>
      `;
    }

    // 2. Resultados em livros NÃO indexados via Servidor Seguro (Firebase) ou Google Drive fullText
    let driveSection = '';
    if (state.proxyActive || state.driveConfigured) {
      const nonIndexedDriveHits = driveSearchResults.filter((f) => !indexedIds.has(f.id));
      const scopeToggleHtml =
        !state.proxyActive || state.driveConnected
          ? `
        <div class="translation-lang-group" role="group" aria-label="Escopo da busca no Google Drive">
          <button type="button" class="translation-lang-btn ${driveSearchScope === 'all' ? 'is-active' : ''}" data-drive-scope="all">Todo o Drive</button>
          <button type="button" class="translation-lang-btn ${driveSearchScope === 'folder' ? 'is-active' : ''}" data-drive-scope="folder">Só esta pasta</button>
        </div>
      `
          : '';

      if (searchingDrive) {
        driveSection = `
          <div class="search-results-block search-results-block--drive">
            <div class="search-results-panel__head">
              <strong>Buscando “${escapeHtml(q)}” em livros não indexados...</strong>
              ${scopeToggleHtml}
            </div>
          </div>
        `;
      } else if (!state.proxyActive && !state.driveConnected && driveSearchResults.length === 0 && !driveSearchError) {
        driveSection = `
          <div class="search-results-block search-results-block--drive">
            <div class="search-results-panel__head">
              <strong>Livros não indexados e outros PDFs no Drive</strong>
              ${scopeToggleHtml}
            </div>
            <div class="drive-search-cta-row">
              <p class="form-hint" style="margin: 0;">
                Clique em <strong>Buscar</strong> (ou escolha um termo) para pesquisar “${escapeHtml(q)}” também em livros não indexados.
              </p>
              <button type="button" class="btn btn--secondary btn--sm" id="btn-search-drive-non-indexed">
                Buscar no Google Drive
              </button>
            </div>
          </div>
        `;
      } else if (driveSearchError) {
        driveSection = `
          <div class="search-results-block search-results-block--drive">
            <div class="search-results-panel__head">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <strong>Busca nos livros não indexados</strong>
                <button type="button" class="btn btn--secondary btn--sm" id="btn-search-drive-non-indexed">Tentar novamente</button>
              </div>
              ${scopeToggleHtml}
            </div>
            <p class="form-hint" style="margin-top: 5px;">${escapeHtml(driveSearchError)}</p>
          </div>
        `;
      } else if (nonIndexedDriveHits.length > 0) {
        const driveHitsHtml = nonIndexedDriveHits
          .map(
            (file, idx) => `
            <div class="drive-hit-row" data-drive-hit-open="${idx}" role="button" tabindex="0" title="Abrir diretamente na página onde “${escapeHtml(q)}” aparece">
              <div class="drive-hit-row__info">
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0;">
                  <span class="search-hit-card__file">${highlightAccentInsensitive(file.name, q)}</span>
                  ${file.inMainFolder === false ? '<span class="stage-tag">Outra pasta</span>' : ''}
                </div>
                <span class="form-hint">Contém “${escapeHtml(q)}” (sem precisar indexar) · clique para abrir direto na página</span>
              </div>
              <div class="drive-hit-row__actions">
                <button type="button" class="btn btn--ghost btn--sm" data-drive-hit-index="${idx}">Indexar</button>
                <button type="button" class="btn btn--primary btn--sm" data-drive-hit-open="${idx}">Ir para página →</button>
              </div>
            </div>
          `
          )
          .join('');

        driveSection = `
          <div class="search-results-block search-results-block--drive">
            <div class="search-results-panel__head">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <strong>Livros não indexados com “${escapeHtml(q)}”</strong>
                <span class="status-pill status-pill--ok">${nonIndexedDriveHits.length} ${nonIndexedDriveHits.length === 1 ? 'livro' : 'livros'}</span>
              </div>
              ${scopeToggleHtml}
            </div>
            <div class="search-hits-list">${driveHitsHtml}</div>
          </div>
        `;
      } else {
        driveSection = `
          <div class="search-results-block search-results-block--drive">
            <div class="search-results-panel__head">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <strong>Livros não indexados</strong>
                <span class="stage-tag">0 livros extras com “${escapeHtml(q)}”</span>
              </div>
              ${scopeToggleHtml}
            </div>
          </div>
        `;
      }
    }

    if (!localSection && !driveSection) return '';

    return `<div class="search-results-panel">${localSection}${driveSection}</div>`;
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
      coversMap,
      indexedDocs,
      indexingState,
    } = state;

    const combinedFiles = [...(localSessionFiles || []), ...(files || [])];
    const queryNorm = normalizeSearchText(searchQuery);
    const activeTerm = searchQuery.trim();

    const indexedMatchMap = new Map();
    for (const hit of searchResults || []) {
      if (hit?.fileId && !indexedMatchMap.has(hit.fileId)) {
        indexedMatchMap.set(hit.fileId, hit.pageNumber || 1);
      }
    }
    const driveMatchIds = new Set(
      (driveSearchResults || []).map((f) => f?.id).filter(Boolean)
    );

    const filteredFiles = combinedFiles.filter((file) => {
      if (selectedFolder !== 'all' && file.source !== 'local') {
        const fileFolderKey =
          file.inMainFolder !== false
            ? '__main__'
            : file.folderId || String(file.folderName || 'Outra pasta').replace(/\s+/g, ' ').trim();
        if (fileFolderKey !== selectedFolder) return false;
      }
      const tags = progressMap?.[file.id]?.tags || [];
      if (selectedTopic !== 'all' && !tags.includes(selectedTopic)) {
        return false;
      }
      if (!queryNorm) return true;
      const titleNorm = normalizeSearchText(file.name);
      const tagsNorm = normalizeSearchText(tags.join(' '));
      const folderNorm = normalizeSearchText(file.folderName || '');
      return (
        titleNorm.includes(queryNorm) ||
        tagsNorm.includes(queryNorm) ||
        folderNorm.includes(queryNorm) ||
        indexedMatchMap.has(file.id) ||
        driveMatchIds.has(file.id)
      );
    });

    if (combinedFiles.length === 0) {
      if (!firebaseReady && !driveConfigured) {
        return `
          <div class="state-surface">
            <div class="state-surface__icon">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
            </div>
            <h2>Configure sua biblioteca pessoal</h2>
            <p>Insira as credenciais públicas do Firebase, o OAuth Web Client ID e o link da pasta do Drive.</p>
            <div class="state-surface__actions">
              <button type="button" class="btn btn--primary" id="btn-lib-open-setup">Abrir Configurações</button>
              <label class="btn btn--secondary" for="input-local-pdf-lib">
                Abrir PDF local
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
            <p>O login via Firebase protege seus grifos, cadernos, tópicos e última página lida entre PC e celular.</p>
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
      if (!state.proxyActive && (!driveConfigured || !folderId)) {
        return `
          <div class="state-surface">
            <div class="state-surface__icon">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
            </div>
            <h2>Vincule sua pasta de estudos no Google Drive</h2>
            <p>Informe o <strong>OAuth Web Client ID</strong> e o <strong>link da pasta</strong> dos seus PDFs.</p>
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
      if (!state.proxyActive && !driveConnected) {
        return `
          <div class="state-surface">
            <div class="state-surface__icon">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
            </div>
            <h2>${driveExpired ? 'Sessão do Drive expirada' : 'Conecte seu Google Drive'}</h2>
            <p>Autorize acesso somente leitura para carregar sua pasta com as capas dos PDFs.</p>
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
          <h2>Carregando biblioteca de Nutrição...</h2>
          <p>Carregando livros autorizados pelo servidor privado (Firebase).</p>
        </div>
      `;
    }

    if (filesError) {
      return `
        <div class="state-surface" role="alert">
          <h2>Não foi possível carregar os livros</h2>
          <p>${escapeHtml(filesError)}</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-lib-refresh">Tentar novamente</button>
            ${state.isAdmin ? '<button type="button" class="btn btn--secondary" id="btn-lib-open-setup">Verificar Configurações</button>' : ''}
          </div>
        </div>
      `;
    }

    if (filteredFiles.length === 0) {
      if (queryNorm && (searchingContent || searchingDrive)) {
        return `
          <div class="state-surface">
            <div class="spinner spinner--dark" style="margin: 0 auto 14px;" aria-hidden="true"></div>
            <h2>Procurando “${escapeHtml(activeTerm)}” nos livros...</h2>
            <p>Consultando PDFs indexados e todo o acervo do Google Drive.</p>
          </div>
        `;
      }
      return `
        <div class="state-surface">
          <h2>${combinedFiles.length === 0 ? 'Nenhum PDF encontrado nesta pasta' : 'Nenhum livro encontrado para este termo'}</h2>
          <p>${
            combinedFiles.length === 0
              ? 'Verifique se os arquivos da pasta selecionada possuem extensão .pdf.'
              : 'Se algum PDF for digitalizado ou ainda não estiver no índice do Drive, use o botão "Indexar todos" acima para busca completa local.'
          }</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--secondary" id="btn-lib-refresh">Atualizar lista</button>
          </div>
        </div>
      `;
    }

    const visibleFiles = filteredFiles.slice(0, visibleCardsLimit);
    const remainingCount = Math.max(0, filteredFiles.length - visibleFiles.length);

    const cardsHtml = visibleFiles
      .map((file) => {
        const progress = progressMap?.[file.id];
        const lastPage = progress?.lastPage || 0;
        const totalPages = progress?.totalPages || 0;
        const tags = Array.isArray(progress?.tags) ? progress.tags : [];
        const pct = totalPages > 0 ? Math.min(100, Math.round((lastPage / totalPages) * 100)) : 0;
        const isCachedOffline = Boolean(cachedPdfIds && cachedPdfIds.has(file.id));
        const indexMeta = indexedDocs?.[file.id];
        const isFullyIdx = Boolean(indexMeta && indexMeta.partial !== true);
        const isIndexingThis = indexingState?.fileId === file.id;
        const anotherIndexing = Boolean(indexingState && indexingState.fileId !== file.id);
        const matchedPage = activeTerm.length >= 2 ? indexedMatchMap.get(file.id) || 0 : 0;
        const matchedDriveContent = activeTerm.length >= 2 && driveMatchIds.has(file.id);
        const externalFolderBadge =
          file.source !== 'local' && file.inMainFolder === false && file.folderName
            ? `<span class="folder-origin-badge" title="Pasta no Google Drive: ${escapeHtml(file.folderName)}">${escapeHtml(file.folderName)}</span>`
            : '';

        const matchBadgeHtml =
          matchedPage > 0
            ? `<span class="pdf-card__match-badge">Encontrado na Pág. ${matchedPage}</span>`
            : matchedDriveContent
              ? `<span class="pdf-card__match-badge">Contém “${escapeHtml(activeTerm)}”</span>`
              : '';

        const tagsMarkup =
          matchBadgeHtml || tags.length > 0 || externalFolderBadge
            ? `<div class="pdf-card__tags">${matchBadgeHtml}${externalFolderBadge}${tags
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

        const openBtnLabel =
          matchedPage > 0
            ? `Ir p/ Pág. ${matchedPage} →`
            : matchedDriveContent
              ? 'Ir para página →'
              : lastPage > 1
                ? `Continuar (${lastPage})`
                : 'Ler PDF';

        return `
          <article class="pdf-card">
            <div class="pdf-card__head">
              ${buildCoverMarkup(file, coversMap)}
              <div class="pdf-card__info">
                <h3 class="pdf-card__title" title="${escapeHtml(file.name)}">${highlightAccentInsensitive(file.name, searchQuery)}</h3>
                <div class="pdf-card__meta">
                  <span>${formatFileSize(file.size)}</span>
                  ${file.modifiedTime ? `<span>· ${formatShortDate(file.modifiedTime)}</span>` : ''}
                  ${isCachedOffline ? '<span class="meta-offline-dot">· Offline</span>' : ''}
                </div>
                ${tagsMarkup}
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

            ${indexProgressBlock}

            <div class="pdf-card__footer pdf-card__footer--wrap">
              <div class="pdf-card__tools">
                ${
                  isIndexingThis
                    ? `<button type="button" class="btn btn--danger-ghost btn--sm" data-cancel-index="true">Cancelar</button>`
                    : isFullyIdx
                      ? `<button type="button" class="btn btn--ghost btn--sm" data-index-file-id="${escapeHtml(file.id)}" ${anotherIndexing ? 'disabled' : ''} title="Indexado em ${indexMeta.totalPages} páginas. Clique para reindexar.">✓ Indexado (${indexMeta.totalPages}p)</button>`
                      : `<button type="button" class="btn btn--secondary btn--sm" data-index-file-id="${escapeHtml(file.id)}" ${anotherIndexing ? 'disabled' : ''} title="Extrair texto em lotes no IndexedDB para busca rápida">Indexar</button>`
                }
                <button type="button" class="btn btn--ghost btn--sm" data-tags-file-id="${escapeHtml(file.id)}" title="Gerenciar tópicos/tags deste PDF">
                  ${tags.length > 0 ? 'Tópicos' : '+ Tópicos'}
                </button>
              </div>
              <button type="button" class="btn btn--primary btn--sm" data-open-file-id="${escapeHtml(file.id)}" ${matchedPage > 0 ? `data-open-page="${matchedPage}"` : ''}>
                ${openBtnLabel}
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    const loadMoreHtml =
      remainingCount > 0
        ? `
        <div class="library-load-more">
          <span class="form-hint">Exibindo ${visibleFiles.length} de ${filteredFiles.length} PDFs</span>
          <div class="library-load-more__actions">
            <button type="button" class="btn btn--secondary btn--sm" id="btn-lib-load-more">Mostrar mais (+80)</button>
            <button type="button" class="btn btn--ghost btn--sm" id="btn-lib-load-all">Mostrar todos (${filteredFiles.length})</button>
          </div>
        </div>
      `
        : '';

    return `<div class="pdf-grid">${cardsHtml}</div>${loadMoreHtml}`;
  }

  function bindDynamicResults(state) {
    const indexAllSlot = container.querySelector('#library-index-all-slot');
    const batchRoot = container.querySelector('#library-batch-index-root');
    const termsRoot = container.querySelector('#library-terms-root');
    const searchRoot = container.querySelector('#library-search-results');
    const cardsRoot = container.querySelector('#library-cards-root');
    const combinedFiles = [...(state.localSessionFiles || []), ...(state.files || [])];
    const indexedIds = getFullyIndexedIds(state.indexedDocs);
    const nonIndexedDriveHits = driveSearchResults.filter((f) => !indexedIds.has(f.id));

    indexAllSlot?.querySelector('#btn-toolbar-index-all')?.addEventListener('click', () => {
      callbacks.onIndexAllFiles?.();
    });

    indexAllSlot?.querySelector('#btn-toolbar-cancel-batch')?.addEventListener('click', () => {
      callbacks.onCancelIndexing?.();
    });

    batchRoot?.querySelectorAll('[data-cancel-index]').forEach((btn) => {
      btn.addEventListener('click', () => callbacks.onCancelIndexing?.());
    });

    termsRoot?.querySelector('#form-add-study-term')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = termsRoot.querySelector('#input-new-study-term');
      const val = String(input?.value || '').trim().slice(0, 60);
      if (!val) return;
      if (!savedTerms.some((t) => normalizeSearchText(t) === normalizeSearchText(val))) {
        savedTerms = [val, ...savedTerms];
        saveTermsList(savedTerms);
      }
      searchQuery = val;
      const searchInput = container.querySelector('#input-library-search');
      if (searchInput) searchInput.value = val;
      triggerFullTextSearch(lastState || state, { immediate: true, interactiveDrive: true });
    });

    termsRoot?.querySelectorAll('[data-pick-term]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const term = btn.getAttribute('data-pick-term') || '';
        searchQuery = term;
        const searchInput = container.querySelector('#input-library-search');
        if (searchInput) searchInput.value = term;
        // Ao clicar em um termo, busca IMEDIATAMENTE nos indexados + nos não indexados do Drive!
        triggerFullTextSearch(lastState || state, { immediate: true, interactiveDrive: true });
      });
    });

    termsRoot?.querySelectorAll('[data-del-term]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const term = btn.getAttribute('data-del-term') || '';
        savedTerms = savedTerms.filter((t) => t !== term);
        saveTermsList(savedTerms);
        updateDynamicSectionsOnly(lastState || state);
      });
    });

    searchRoot?.querySelectorAll('[data-drive-scope]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextScope = btn.getAttribute('data-drive-scope') || 'all';
        if (nextScope === driveSearchScope && driveSearchResults.length > 0) return;
        driveSearchScope = nextScope;
        await runDriveFullTextSearch(lastState || state, { interactive: true });
      });
    });

    searchRoot?.querySelectorAll('[data-search-hit-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-search-hit-idx'));
        const hit = searchResults[idx];
        if (hit) callbacks.onOpenSearchHit?.({ ...hit, searchQuery: searchQuery.trim() });
      });
    });

    searchRoot?.querySelector('#btn-search-drive-non-indexed')?.addEventListener('click', async () => {
      await runDriveFullTextSearch(lastState || state, { interactive: true });
    });

    searchRoot?.querySelectorAll('[data-drive-hit-open]').forEach((el) => {
      const openHit = (e) => {
        if (e.target?.closest?.('[data-drive-hit-index]')) return;
        e.stopPropagation();
        const idx = Number(el.getAttribute('data-drive-hit-open'));
        const file = nonIndexedDriveHits[idx];
        if (file) callbacks.onOpenFile?.(file, { searchQuery: searchQuery.trim() });
      };
      el.addEventListener('click', openHit);
      if (el.tagName !== 'BUTTON') {
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            openHit(e);
          }
        });
      }
    });

    searchRoot?.querySelectorAll('[data-drive-hit-index]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = Number(btn.getAttribute('data-drive-hit-index'));
        const file = nonIndexedDriveHits[idx];
        if (file) callbacks.onIndexFile?.(file);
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
        const activeTerm = searchQuery.trim();
        const matchedPage = Number(btn.getAttribute('data-open-page') || 0);
        if (target) {
          if (matchedPage > 0) {
            callbacks.onOpenSearchHit?.({
              fileId: target.id,
              fileName: target.name,
              pageNumber: matchedPage,
              searchQuery: activeTerm,
            });
          } else {
            callbacks.onOpenFile?.(target, activeTerm.length >= 2 ? { searchQuery: activeTerm } : undefined);
          }
        }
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

    cardsRoot?.querySelector('#btn-lib-load-more')?.addEventListener('click', () => {
      visibleCardsLimit += 80;
      updateDynamicSectionsOnly(lastState || state);
    });

    cardsRoot?.querySelector('#btn-lib-load-all')?.addEventListener('click', () => {
      visibleCardsLimit = Math.max(visibleCardsLimit, combinedFiles.length + 100);
      updateDynamicSectionsOnly(lastState || state);
    });

    cardsRoot?.querySelectorAll('[data-tags-file-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fileId = btn.getAttribute('data-tags-file-id');
        const target = combinedFiles.find((f) => f.id === fileId);
        if (target) callbacks.onEditDocumentTags?.(target);
      });
    });

    scheduleVisibleProxyCovers(cardsRoot);
  }

  // Carregamento sob demanda das capas autenticadas via Cloud Run Proxy (com limite de concorrência)
  let coverObserver = null;
  const coverQueue = [];
  const queuedOrActiveCovers = new Set();
  const failedProxyCovers = new Set();
  let activeCoverRequests = 0;
  const MAX_CONCURRENT_COVERS = 5;

  function applyCoverToDom(fileId, dataUrl) {
    if (!fileId || !dataUrl) return;
    const slots = container.querySelectorAll(`[data-cover-file-id="${CSS.escape(fileId)}"]`);
    slots.forEach((slot) => {
      slot.removeAttribute('data-needs-proxy-cover');
      const fallback = slot.querySelector('.pdf-cover__fallback');
      let img = slot.querySelector('.pdf-cover__img');
      if (!img) {
        img = document.createElement('img');
        img.className = 'pdf-cover__img';
        img.alt = '';
        img.loading = 'lazy';
        img.onerror = () => {
          img.style.display = 'none';
          if (fallback) fallback.style.display = 'flex';
        };
        slot.insertBefore(img, slot.firstChild);
      }
      img.src = dataUrl;
      img.style.display = 'block';
      if (fallback) fallback.style.display = 'none';
    });
  }

  function pumpCoverQueue() {
    while (activeCoverRequests < MAX_CONCURRENT_COVERS && coverQueue.length > 0) {
      const fileId = coverQueue.shift();
      if (!fileId || failedProxyCovers.has(fileId)) continue;
      if (lastState?.coversMap?.[fileId]) {
        applyCoverToDom(fileId, lastState.coversMap[fileId]);
        queuedOrActiveCovers.delete(fileId);
        continue;
      }

      activeCoverRequests += 1;
      Promise.resolve(callbacks.onRequestProxyCover?.(fileId))
        .then((dataUrl) => {
          if (dataUrl) {
            applyCoverToDom(fileId, dataUrl);
          } else {
            failedProxyCovers.add(fileId);
          }
        })
        .catch(() => {
          failedProxyCovers.add(fileId);
        })
        .finally(() => {
          activeCoverRequests = Math.max(0, activeCoverRequests - 1);
          queuedOrActiveCovers.delete(fileId);
          pumpCoverQueue();
        });
    }
  }

  function enqueueProxyCover(fileId) {
    if (!fileId || !callbacks.onRequestProxyCover) return;
    if (failedProxyCovers.has(fileId) || queuedOrActiveCovers.has(fileId)) return;
    if (lastState?.coversMap?.[fileId]) {
      applyCoverToDom(fileId, lastState.coversMap[fileId]);
      return;
    }
    queuedOrActiveCovers.add(fileId);
    coverQueue.push(fileId);
    pumpCoverQueue();
  }

  function scheduleVisibleProxyCovers(cardsRoot) {
    if (coverObserver) {
      coverObserver.disconnect();
      coverObserver = null;
    }
    if (!cardsRoot || !callbacks.onRequestProxyCover) return;

    const pendingSlots = cardsRoot.querySelectorAll('[data-needs-proxy-cover="1"]');
    if (pendingSlots.length === 0) return;

    if (typeof IntersectionObserver !== 'function') {
      Array.from(pendingSlots)
        .slice(0, 24)
        .forEach((slot) => enqueueProxyCover(slot.getAttribute('data-cover-file-id')));
      return;
    }

    coverObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target;
          const fileId = el.getAttribute('data-cover-file-id');
          coverObserver?.unobserve(el);
          if (fileId) enqueueProxyCover(fileId);
        }
      },
      { rootMargin: '320px 0px' }
    );

    pendingSlots.forEach((slot) => coverObserver.observe(slot));
  }

  function updateDynamicSectionsOnly(state) {
    const indexAllSlot = container.querySelector('#library-index-all-slot');
    const batchRoot = container.querySelector('#library-batch-index-root');
    const termsRoot = container.querySelector('#library-terms-root');
    const searchRoot = container.querySelector('#library-search-results');
    const cardsRoot = container.querySelector('#library-cards-root');
    if (indexAllSlot) indexAllSlot.innerHTML = buildIndexAllButtonMarkup(state);
    if (batchRoot) batchRoot.innerHTML = buildBatchIndexBannerMarkup(state);
    if (termsRoot) termsRoot.innerHTML = buildTermsDrawerMarkup(state);
    if (searchRoot) searchRoot.innerHTML = buildSearchResultsMarkup(state);
    if (cardsRoot) cardsRoot.innerHTML = buildCardsAreaMarkup(state);
    bindDynamicResults(state);
  }

  async function runDriveFullTextSearch(state, { interactive = false } = {}) {
    const q = searchQuery.trim();
    if (q.length < 2 || !callbacks.onSearchDriveFullText) return;

    const serial = ++driveSearchSerial;
    searchingDrive = true;
    driveSearchError = '';
    updateDynamicSectionsOnly(lastState || state);

    try {
      const results = await callbacks.onSearchDriveFullText(q, {
        interactive,
        scope: driveSearchScope,
      });
      if (serial !== driveSearchSerial) return;
      driveSearchResults = Array.isArray(results) ? results : [];
    } catch (err) {
      if (serial !== driveSearchSerial) return;
      driveSearchError = err?.message || 'Não foi possível buscar nos livros do Drive.';
      driveSearchResults = [];
    } finally {
      if (serial === driveSearchSerial) {
        searchingDrive = false;
        updateDynamicSectionsOnly(lastState || state);
      }
    }
  }

  function triggerFullTextSearch(state, { immediate = false, interactiveDrive = false } = {}) {
    window.clearTimeout(searchTimer);
    const q = searchQuery.trim();
    if (q.length < 2) {
      searchSerial += 1;
      driveSearchSerial += 1;
      searchResults = [];
      driveSearchResults = [];
      driveSearchError = '';
      searchingContent = false;
      searchingDrive = false;
      updateDynamicSectionsOnly(state);
      return;
    }

    const serial = ++searchSerial;
    driveSearchSerial += 1;
    driveSearchResults = [];
    driveSearchError = '';
    searchingDrive = false;
    searchingContent = true;

    const runLocalSearch = async () => {
      const hits = await searchIndexedContent(q);
      if (serial !== searchSerial) return;
      searchResults = hits;
      searchingContent = false;
      updateDynamicSectionsOnly(lastState || state);
    };

    const curState = lastState || state;

    if (immediate) {
      updateDynamicSectionsOnly(curState);
      runLocalSearch();
      if (curState.proxyActive || (curState.driveConfigured && (curState.driveConnected || interactiveDrive))) {
        runDriveFullTextSearch(curState, { interactive: !curState.proxyActive && interactiveDrive && !curState.driveConnected });
      }
      return;
    }

    updateDynamicSectionsOnly(curState);
    searchTimer = window.setTimeout(async () => {
      await runLocalSearch();
      if (serial !== searchSerial) return;
      const latest = lastState || state;
      if (latest.proxyActive || (latest.driveConfigured && latest.driveConnected)) {
        await runDriveFullTextSearch(latest, { interactive: false });
      }
    }, 240);
  }

  function render(state) {
    lastState = state;
    const {
      firebaseReady,
      driveConfigured,
      proxyActive,
      isAdmin,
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

    const foldersSummary = collectFoldersSummary(files, folderName);
    if (selectedFolder !== 'all' && !foldersSummary.some((f) => f.key === selectedFolder)) {
      selectedFolder = 'all';
    }

    const indexedCount = getFullyIndexedIds(indexedDocs).size;
    const termsCount = getMergedTerms(state).length;
    const extraFoldersCount = Math.max(0, foldersSummary.length - 1);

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

    const driveStatusClass = proxyActive || driveConnected || files.length > 0
      ? 'status-pill--ok'
      : driveExpired
        ? 'status-pill--warn'
        : '';
    const folderSummarySuffix =
      files.length > 0
        ? extraFoldersCount > 0
          ? ` · ${files.length} PDFs (${foldersSummary.length} pastas)`
          : ` · ${files.length} PDFs`
        : folderName
          ? ` · ${folderName}`
          : '';
    const driveStatusLabel = proxyActive
      ? `Acervo seguro${folderSummarySuffix}`
      : driveConnected
        ? `Drive ativo${folderSummarySuffix}`
        : files.length > 0
          ? `Catálogo salvo${folderSummarySuffix}`
          : driveExpired
            ? 'Token do Drive expirado'
            : driveConfigured
              ? 'Drive pronto para conectar'
              : 'Drive não configurado';

    const folderPillsHtml =
      foldersSummary.length >= 2
        ? `
        <div class="notebook-shelf" id="library-folders-shelf" role="group" aria-label="Filtrar por pasta do Google Drive">
          <button type="button" class="notebook-shelf-pill ${selectedFolder === 'all' ? 'is-active' : ''}" data-lib-folder="all">
            Todas as pastas (${files.length})
          </button>
          ${foldersSummary
            .map(
              (folder) => `
              <button type="button" class="notebook-shelf-pill ${selectedFolder === folder.key ? 'is-active' : ''}" data-lib-folder="${escapeHtml(folder.key)}">
                ${escapeHtml(folder.label)} (${folder.count})
              </button>
            `
            )
            .join('')}
        </div>
      `
        : '';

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
              <p class="section-lead">Acervo privado de Nutrição autenticado pelo Firebase com busca instantânea.</p>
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
          <form class="search-field-form" id="form-library-search">
            <div class="search-field">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input
                type="search"
                id="input-library-search"
                placeholder="Buscar termos ou livros (indexados e não indexados)..."
                value="${escapeHtml(searchQuery)}"
                aria-label="Buscar por termos, títulos ou tópicos na biblioteca"
              />
            </div>
            <button type="submit" class="btn btn--primary btn--sm" id="btn-library-search-submit">Buscar</button>
          </form>
          <div class="toolbar-actions">
            ${
              proxyActive
                ? `
              <button type="button" class="btn btn--secondary btn--sm" id="btn-toolbar-refresh-proxy" title="Atualizar lista de livros do servidor">
                <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
                <span>Atualizar</span>
              </button>
            `
                : ''
            }
            ${
              isAdmin && driveConfigured && folderId
                ? `
              <button type="button" class="btn btn--ghost btn--sm" id="btn-toolbar-sync-drive" title="Sincronizar também suas pastas pessoais extras do Google Drive">
                <span>${driveConnected ? 'Pastas Drive ✓' : '+ Pastas Drive'}</span>
              </button>
            `
                : ''
            }
            <span id="library-index-all-slot">${buildIndexAllButtonMarkup(state)}</span>
            <label class="btn btn--ghost btn--sm" for="input-local-pdf-toolbar">
              <span>PDF local</span>
              <input type="file" id="input-local-pdf-toolbar" accept="application/pdf" class="sr-only" />
            </label>
            <button
              type="button"
              class="btn btn--secondary btn--sm ${termsPanelOpen ? 'is-active-toggle' : ''}"
              id="btn-toggle-terms-panel"
              aria-expanded="${termsPanelOpen ? 'true' : 'false'}"
            >
              <span>Termos (${termsCount})</span>
            </button>
          </div>
        </div>

        <div id="library-batch-index-root">${buildBatchIndexBannerMarkup(state)}</div>
        <div id="library-terms-root">${buildTermsDrawerMarkup(state)}</div>

        ${folderPillsHtml}
        ${topicPillsHtml}

        <div id="library-search-results">${buildSearchResultsMarkup(state)}</div>
        <div id="library-cards-root">${buildCardsAreaMarkup(state)}</div>
      </div>
    `;

    const searchInput = container.querySelector('#input-library-search');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value;
        visibleCardsLimit = 80;
        triggerFullTextSearch(lastState || state);
      });
    }

    container.querySelector('#form-library-search')?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (searchInput) searchQuery = searchInput.value;
      visibleCardsLimit = 80;
      triggerFullTextSearch(lastState || state, { immediate: true, interactiveDrive: true });
    });

    container.querySelector('#btn-toggle-terms-panel')?.addEventListener('click', () => {
      termsPanelOpen = !termsPanelOpen;
      const btn = container.querySelector('#btn-toggle-terms-panel');
      btn?.classList.toggle('is-active-toggle', termsPanelOpen);
      btn?.setAttribute('aria-expanded', String(termsPanelOpen));
      updateDynamicSectionsOnly(lastState || state);
    });

    container.querySelector('#btn-toolbar-refresh-proxy')?.addEventListener('click', () => {
      callbacks.onRefreshProxy?.();
    });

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

    container.querySelectorAll('[data-lib-folder]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedFolder = btn.getAttribute('data-lib-folder') || 'all';
        visibleCardsLimit = 80;
        render(lastState || state);
      });
    });

    container.querySelectorAll('[data-lib-topic]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedTopic = btn.getAttribute('data-lib-topic') || 'all';
        visibleCardsLimit = 80;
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
