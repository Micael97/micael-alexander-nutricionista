/**
 * Aba 2 — Leitor Híbrido (Kindle + Samsung Notes)
 *
 * Etapa 1 + Etapa 2:
 * - Modo Original (PDF): PDF.js com lazy loading (atual ± 1) + camada de texto selecionável + grifos visuais.
 * - Modo Leitura (Refluxo): extração limpa de parágrafos paginada lateralmente (Kindle-style),
 *   com controle de tamanho de fonte (14px..26px) e temas Claro / Sépia / Escuro.
 * - Navegação estritamente horizontal: swipe no celular, setas/teclado no PC, slider e salto de página.
 * - Menu contextual ao selecionar texto em ambos os modos: 5 cores de grifo rápido + "Grifar + Nota".
 * - Preserva documento e página atual quando o token do Drive expira.
 */

import { LazyPdfReader } from '../reader/pdfReader.js';
import {
  extractReflowBlocks,
  extractSelectionWithContext,
  renderHighlightedBlockHtml,
} from '../reader/reflowExtractor.js';
import { HIGHLIGHT_COLORS } from '../services/firebaseService.js';
import {
  LANG_PAIRS,
  guessLangPair,
  buildGoogleTranslateUrl,
  translateWithMyMemory,
} from '../services/translationService.js';

const REFLOW_PREFS_KEY = 'man_reflow_prefs_v1';

function loadReflowPrefs() {
  try {
    const raw = window.localStorage.getItem(REFLOW_PREFS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const fontSize = Math.max(14, Math.min(26, Number(parsed.fontSize) || 18));
    const theme = ['light', 'sepia', 'dark'].includes(parsed.theme) ? parsed.theme : 'sepia';
    return { fontSize, theme };
  } catch {
    return { fontSize: 18, theme: 'sepia' };
  }
}

function saveReflowPrefs(prefs) {
  try {
    window.localStorage.setItem(REFLOW_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignora erro de quota
  }
}

function hasActiveTextSelection() {
  const sel = window.getSelection?.();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

export function createReaderView(container, callbacks) {
  let reader = null;
  let currentFile = null;
  let isActiveTab = false;
  let displayMode = 'original'; // 'original' | 'reflow'
  let reflowPrefs = loadReflowPrefs();
  let reflowSubPage = 0;
  let reflowSubTotal = 1;
  let reflowColumnStride = 0;
  let pendingReflowAlignEnd = false;
  let currentFileHighlights = [];
  let pendingSelectionDraft = null;
  let resizeTimer = null;
  let selectionTimer = null;

  // Estado de gesto de swipe horizontal
  const swipe = {
    tracking: false,
    startX: 0,
    startY: 0,
    deltaX: 0,
    lockedHorizontal: false,
  };

  const quickColorDotsHtml = HIGHLIGHT_COLORS.map(
    (c) => `
      <button
        type="button"
        class="ctx-color-dot ctx-color-dot--${c.id}"
        data-quick-color="${c.id}"
        title="Grifar em ${c.label} (${c.meaning})"
        aria-label="Grifar em ${c.label}"
      ></button>
    `
  ).join('');

  container.innerHTML = `
    <div class="reader-shell" id="reader-shell">
      <div class="reader-topbar">
        <div class="reader-doc-meta">
          <button type="button" class="reader-icon-btn" id="btn-reader-back" title="Voltar à Biblioteca" aria-label="Voltar à Biblioteca">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
          </button>
          <h2 class="reader-doc-title" id="reader-doc-title">Nenhum documento aberto</h2>
          <button type="button" class="reader-page-hl-badge is-hidden" id="btn-page-highlights" title="Ver grifos desta página">
            <span id="page-hl-count">0</span> grifos
          </button>
        </div>

        <div class="reader-controls-group">
          <button type="button" class="reader-icon-btn is-active" id="btn-mode-original" title="Modo Original (PDF)">
            <span>PDF</span>
          </button>
          <button type="button" class="reader-icon-btn" id="btn-mode-reflow" title="Modo Leitura (Refluxo)">
            <span>Refluxo</span>
          </button>

          <!-- Controles Modo Original (PDF) -->
          <div class="reader-mode-controls" id="controls-original">
            <button type="button" class="reader-icon-btn" id="btn-fit-toggle" title="Alternar ajuste (Página inteira / Largura)" aria-label="Alternar ajuste da página">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
            </button>
            <button type="button" class="reader-icon-btn" id="btn-zoom-out" title="Diminuir zoom (-)" aria-label="Diminuir zoom">−</button>
            <button type="button" class="reader-icon-btn" id="btn-zoom-reset" title="Resetar zoom (100%)">100%</button>
            <button type="button" class="reader-icon-btn" id="btn-zoom-in" title="Aumentar zoom (+)" aria-label="Aumentar zoom">+</button>
          </div>

          <!-- Controles Modo Leitura (Refluxo) -->
          <div class="reader-mode-controls is-hidden" id="controls-reflow">
            <button type="button" class="reader-icon-btn" id="btn-font-dec" title="Diminuir fonte" aria-label="Diminuir tamanho da fonte">A−</button>
            <span class="reader-font-indicator" id="label-font-size">${reflowPrefs.fontSize}px</span>
            <button type="button" class="reader-icon-btn" id="btn-font-inc" title="Aumentar fonte" aria-label="Aumentar tamanho da fonte">A+</button>
            <div class="theme-switcher" role="group" aria-label="Tema de leitura">
              <button type="button" class="theme-chip theme-chip--light" data-reflow-theme="light" title="Tema Claro" aria-label="Tema Claro"></button>
              <button type="button" class="theme-chip theme-chip--sepia" data-reflow-theme="sepia" title="Tema Sépia" aria-label="Tema Sépia"></button>
              <button type="button" class="theme-chip theme-chip--dark" data-reflow-theme="dark" title="Tema Escuro" aria-label="Tema Escuro"></button>
            </div>
          </div>
        </div>
      </div>

      <div class="reader-stage" id="reader-stage" tabindex="0" aria-label="Área de leitura horizontal">
        <button type="button" class="stage-nav-arrow stage-nav-arrow--prev" id="btn-stage-prev" aria-label="Página anterior" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
        </button>

        <!-- Modo 1: Original (PDF Canvas + Camada de Texto Selecionável) -->
        <div class="reader-viewport" id="reader-viewport">
          <div class="pdf-page-frame" id="pdf-page-frame">
            <canvas id="pdf-canvas" class="pdf-page-canvas"></canvas>
            <div id="pdf-text-layer" class="pdf-text-layer" aria-label="Texto selecionável da página"></div>
          </div>
        </div>

        <!-- Modo 2: Leitura (Refluxo) — Paginado Horizontalmente (Kindle-style) -->
        <div class="reflow-stage reflow-theme--${reflowPrefs.theme} is-hidden" id="reflow-stage">
          <div class="reflow-book-frame" id="reflow-book-frame">
            <div class="reflow-scroller" id="reflow-scroller">
              <article class="reflow-content" id="reflow-content" style="font-size: ${reflowPrefs.fontSize}px;"></article>
            </div>
            <div class="reflow-subpage-pill is-hidden" id="reflow-subpage-pill">Tela 1 / 1</div>
          </div>
        </div>

        <button type="button" class="stage-nav-arrow stage-nav-arrow--next" id="btn-stage-next" aria-label="Próxima página" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
        </button>

        <!-- Menu Contextual Flutuante ao Selecionar Texto -->
        <div class="selection-menu is-hidden" id="selection-context-menu" role="toolbar" aria-label="Ações para texto selecionado">
          <div class="selection-menu__colors" aria-label="Grifo rápido por cor">
            ${quickColorDotsHtml}
          </div>
          <span class="selection-menu__sep" aria-hidden="true"></span>
          <button type="button" class="selection-menu__btn selection-menu__btn--primary" id="btn-ctx-highlight-note">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
            <span>Grifar + Nota</span>
          </button>
          <button type="button" class="selection-menu__btn" id="btn-ctx-translate" title="Traduzir trecho via MyMemory ou Google Tradutor">
            <span>Traduzir</span>
          </button>
        </div>

        <!-- Popover de Tradução Contextual (MyMemory + Fallback Google Tradutor) -->
        <aside class="translation-popover is-hidden" id="translation-popover" role="dialog" aria-label="Tradução do trecho selecionado">
          <div class="translation-popover__head">
            <div class="translation-lang-group" id="translation-lang-group" role="group" aria-label="Idioma da tradução">
              ${LANG_PAIRS.map(
                (p) => `<button type="button" class="translation-lang-btn" data-lang-pair="${p.id}">${p.label}</button>`
              ).join('')}
            </div>
            <button type="button" class="icon-btn" id="btn-close-translation" aria-label="Fechar tradução">
              <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="translation-popover__body">
            <p class="translation-source" id="translation-source-text"></p>
            <div class="translation-result" id="translation-result-box">
              <div class="spinner spinner--dark" style="width: 20px; height: 20px; border-width: 2.5px;" aria-hidden="true"></div>
              <span>Traduzindo via MyMemory...</span>
            </div>
            <p class="translation-warning is-hidden" id="translation-warning-box" role="status"></p>
          </div>
          <div class="translation-popover__footer">
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              <button type="button" class="btn btn--ghost btn--sm" id="btn-copy-translation" disabled>Copiar</button>
              <button type="button" class="btn btn--secondary btn--sm" id="btn-save-translation-note" disabled>Grifar + Nota</button>
            </div>
            <a
              href="https://translate.google.com/"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn--primary btn--sm"
              id="link-google-translate"
            >
              Google Tradutor ↗
            </a>
          </div>
        </aside>

        <!-- Drawer rápido de grifos da página atual -->
        <aside class="page-hl-drawer is-hidden" id="page-hl-drawer" aria-label="Grifos desta página">
          <div class="page-hl-drawer__head">
            <strong>Grifos da página <span id="drawer-page-num">1</span></strong>
            <button type="button" class="icon-btn" id="btn-close-page-hl-drawer" aria-label="Fechar lista de grifos">
              <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="page-hl-drawer__list" id="page-hl-drawer-list"></div>
        </aside>

        <!-- Empty State -->
        <div class="reader-overlay" id="reader-empty-state">
          <div class="state-surface__icon" style="background: rgba(137, 184, 163, 0.16); color: #89B8A3;">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
          </div>
          <h2>Pronto para começar a estudar</h2>
          <p>Escolha um PDF da sua pasta na aba Biblioteca ou abra um arquivo local para ler em modo Original ou Refluxo e criar grifos com notas.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-reader-go-library">Ir para a Biblioteca</button>
            <label class="btn btn--secondary" for="input-local-pdf-reader">
              Abrir PDF local
              <input type="file" id="input-local-pdf-reader" accept="application/pdf" class="sr-only" />
            </label>
          </div>
        </div>

        <!-- Loading / Download Progress Overlay -->
        <div class="reader-overlay reader-overlay--translucent is-hidden" id="reader-loading-overlay">
          <div class="spinner" aria-hidden="true"></div>
          <h2 id="reader-loading-title">Carregando documento...</h2>
          <p id="reader-loading-subtitle">Preparando páginas com lazy loading</p>
          <div class="reader-progress-track">
            <div class="reader-progress-fill" id="reader-progress-fill" style="width: 12%;"></div>
          </div>
        </div>

        <!-- Error / Drive Reconnect Overlay -->
        <div class="reader-overlay reader-overlay--translucent is-hidden" id="reader-error-overlay" role="alert">
          <h2 id="reader-error-title">Não foi possível carregar o PDF</h2>
          <p id="reader-error-message"></p>
          <div class="state-surface__actions" id="reader-error-actions"></div>
        </div>
      </div>

      <div class="reader-bottombar">
        <button type="button" class="reader-icon-btn" id="btn-page-prev" aria-label="Página anterior" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
        </button>

        <form class="page-jump-form" id="form-page-jump">
          <label for="input-page-jump" class="sr-only">Ir para página</label>
          <input type="number" id="input-page-jump" class="page-jump-input" min="1" value="1" disabled />
          <span id="label-total-pages">/ 0</span>
        </form>

        <input type="range" id="range-page-scrubber" class="page-scrubber" min="1" max="1" value="1" aria-label="Navegar entre páginas" disabled />

        <span class="swipe-hint" id="reader-swipe-hint">Setas ← → ou selecione texto</span>

        <button type="button" class="reader-icon-btn" id="btn-page-next" aria-label="Próxima página" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>
    </div>
  `;

  const els = {
    docTitle: container.querySelector('#reader-doc-title'),
    btnPageHl: container.querySelector('#btn-page-highlights'),
    pageHlCount: container.querySelector('#page-hl-count'),
    pageHlDrawer: container.querySelector('#page-hl-drawer'),
    drawerPageNum: container.querySelector('#drawer-page-num'),
    drawerList: container.querySelector('#page-hl-drawer-list'),
    btnCloseDrawer: container.querySelector('#btn-close-page-hl-drawer'),
    stage: container.querySelector('#reader-stage'),
    viewport: container.querySelector('#reader-viewport'),
    canvas: container.querySelector('#pdf-canvas'),
    textLayer: container.querySelector('#pdf-text-layer'),
    reflowStage: container.querySelector('#reflow-stage'),
    reflowBookFrame: container.querySelector('#reflow-book-frame'),
    reflowScroller: container.querySelector('#reflow-scroller'),
    reflowContent: container.querySelector('#reflow-content'),
    reflowSubpagePill: container.querySelector('#reflow-subpage-pill'),
    selectionMenu: container.querySelector('#selection-context-menu'),
    btnCtxHighlightNote: container.querySelector('#btn-ctx-highlight-note'),
    btnCtxTranslate: container.querySelector('#btn-ctx-translate'),
    emptyState: container.querySelector('#reader-empty-state'),
    loadingOverlay: container.querySelector('#reader-loading-overlay'),
    loadingTitle: container.querySelector('#reader-loading-title'),
    loadingSubtitle: container.querySelector('#reader-loading-subtitle'),
    progressFill: container.querySelector('#reader-progress-fill'),
    errorOverlay: container.querySelector('#reader-error-overlay'),
    errorTitle: container.querySelector('#reader-error-title'),
    errorMessage: container.querySelector('#reader-error-message'),
    errorActions: container.querySelector('#reader-error-actions'),
    btnBack: container.querySelector('#btn-reader-back'),
    btnGoLibrary: container.querySelector('#btn-reader-go-library'),
    inputLocalPdf: container.querySelector('#input-local-pdf-reader'),
    btnModeOriginal: container.querySelector('#btn-mode-original'),
    btnModeReflow: container.querySelector('#btn-mode-reflow'),
    controlsOriginal: container.querySelector('#controls-original'),
    controlsReflow: container.querySelector('#controls-reflow'),
    btnFontDec: container.querySelector('#btn-font-dec'),
    btnFontInc: container.querySelector('#btn-font-inc'),
    labelFontSize: container.querySelector('#label-font-size'),
    btnFitToggle: container.querySelector('#btn-fit-toggle'),
    btnZoomOut: container.querySelector('#btn-zoom-out'),
    btnZoomReset: container.querySelector('#btn-zoom-reset'),
    btnZoomIn: container.querySelector('#btn-zoom-in'),
    btnStagePrev: container.querySelector('#btn-stage-prev'),
    btnStageNext: container.querySelector('#btn-stage-next'),
    btnPagePrev: container.querySelector('#btn-page-prev'),
    btnPageNext: container.querySelector('#btn-page-next'),
    formPageJump: container.querySelector('#form-page-jump'),
    inputPageJump: container.querySelector('#input-page-jump'),
    labelTotalPages: container.querySelector('#label-total-pages'),
    scrubber: container.querySelector('#range-page-scrubber'),
  };

  function escapeHtml(str = '') {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getHighlightsForCurrentPage() {
    if (!currentFile || !reader) return [];
    return currentFileHighlights.filter((h) => Number(h.pageNumber) === Number(reader.currentPage));
  }

  function updatePageHighlightsBadgeAndDrawer() {
    const pageHls = getHighlightsForCurrentPage();
    const count = pageHls.length;
    els.btnPageHl.innerHTML = `<span id="page-hl-count">${count}</span> ${count === 1 ? 'grifo' : 'grifos'}`;
    els.btnPageHl.classList.toggle('is-hidden', !reader?.hasDocument() || count === 0);

    if (!els.pageHlDrawer.classList.contains('is-hidden')) {
      renderPageHighlightsDrawer(pageHls);
    }
  }

  function renderPageHighlightsDrawer(pageHls) {
    els.drawerPageNum.textContent = String(reader?.currentPage || 1);
    if (pageHls.length === 0) {
      els.drawerList.innerHTML = '<p class="form-hint" style="padding: 12px;">Nenhum grifo nesta página.</p>';
      return;
    }

    els.drawerList.innerHTML = pageHls
      .map(
        (hl) => `
        <button type="button" class="drawer-hl-item drawer-hl-item--${escapeHtml(hl.color || 'yellow')}" data-drawer-hl-id="${escapeHtml(hl.id)}">
          <span class="drawer-hl-item__quote">“${escapeHtml(hl.selectedText)}”</span>
          ${hl.note ? `<span class="drawer-hl-item__note">${escapeHtml(hl.note)}</span>` : ''}
        </button>
      `
      )
      .join('');

    els.drawerList.querySelectorAll('[data-drawer-hl-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-drawer-hl-id');
        const target = currentFileHighlights.find((h) => h.id === id);
        if (target) {
          els.pageHlDrawer.classList.add('is-hidden');
          callbacks.onEditHighlight?.(target, currentFile);
        }
      });
    });
  }

  function hideSelectionMenu() {
    els.selectionMenu.classList.add('is-hidden');
    pendingSelectionDraft = null;
  }

  function clearBrowserSelection() {
    try {
      window.getSelection?.()?.removeAllRanges();
    } catch {
      // ignora
    }
  }

  function syncThemeButtons() {
    els.reflowStage.classList.remove('reflow-theme--light', 'reflow-theme--sepia', 'reflow-theme--dark');
    els.reflowStage.classList.add(`reflow-theme--${reflowPrefs.theme}`);
    els.labelFontSize.textContent = `${reflowPrefs.fontSize}px`;
    els.reflowContent.style.fontSize = `${reflowPrefs.fontSize}px`;

    container.querySelectorAll('[data-reflow-theme]').forEach((btn) => {
      const active = btn.getAttribute('data-reflow-theme') === reflowPrefs.theme;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  /**
   * Calcula a geometria de colunas horizontais do Modo Refluxo (Kindle-style, sem scroll vertical).
   */
  function layoutReflowColumns({ alignEnd = false, keepSubPage = false } = {}) {
    if (displayMode !== 'reflow' || !reader?.hasDocument()) return;

    const frameRect = els.reflowScroller.getBoundingClientRect();
    const colWidth = Math.max(240, Math.floor(frameRect.width));
    const colHeight = Math.max(200, Math.floor(frameRect.height));
    const colGap = 36;

    els.reflowContent.style.height = `${colHeight}px`;
    els.reflowContent.style.columnWidth = `${colWidth}px`;
    els.reflowContent.style.columnGap = `${colGap}px`;

    reflowColumnStride = colWidth + colGap;

    // Força medição do total de colunas horizontais geradas
    const scrollW = els.reflowContent.scrollWidth;
    reflowSubTotal = Math.max(1, Math.round((scrollW + colGap) / reflowColumnStride));

    if (alignEnd) {
      reflowSubPage = reflowSubTotal - 1;
    } else if (!keepSubPage) {
      reflowSubPage = 0;
    } else {
      reflowSubPage = Math.min(reflowSubPage, reflowSubTotal - 1);
    }

    applyReflowSubPageTransform();
  }

  function applyReflowSubPageTransform() {
    const offsetX = reflowSubPage * reflowColumnStride;
    els.reflowContent.style.transform = `translateX(-${offsetX}px)`;

    if (reflowSubTotal > 1) {
      els.reflowSubpagePill.textContent = `Tela ${reflowSubPage + 1} / ${reflowSubTotal}`;
      els.reflowSubpagePill.classList.remove('is-hidden');
    } else {
      els.reflowSubpagePill.classList.add('is-hidden');
    }

    syncPaginationControls(reader.currentPage, reader.totalPages);
  }

  async function renderReflowForCurrentPage({ alignEnd = false, keepSubPage = false } = {}) {
    if (displayMode !== 'reflow' || !reader?.hasDocument()) return;

    const pageNum = reader.currentPage;
    els.reflowContent.style.transform = 'translateX(0px)';
    els.reflowContent.innerHTML = `<p class="reflow-status">Extraindo texto da página ${pageNum}...</p>`;

    try {
      const textContent = await reader.getPageTextContent(pageNum);
      if (pageNum !== reader.currentPage) return;

      const { blocks } = extractReflowBlocks(textContent);
      const pageHighlights = getHighlightsForCurrentPage();

      if (blocks.length === 0) {
        els.reflowContent.innerHTML = `
          <div class="reflow-empty">
            <h3>Página sem texto selecionável</h3>
            <p>Esta página parece ser uma imagem escaneada, gráfico ou tabela em imagem. Alterne para o <strong>Modo PDF</strong> acima para visualizar o layout original.</p>
          </div>
        `;
      } else {
        const blocksHtml = blocks
          .map((block) => {
            const inner = renderHighlightedBlockHtml(block.text, pageHighlights);
            if (block.type === 'heading') {
              return `<h3 class="reflow-heading">${inner}</h3>`;
            }
            return `<p class="reflow-paragraph">${inner}</p>`;
          })
          .join('');
        els.reflowContent.innerHTML = blocksHtml;
      }

      window.requestAnimationFrame(() => {
        layoutReflowColumns({ alignEnd, keepSubPage });
      });
    } catch (err) {
      console.error('[readerView] Erro ao extrair texto no Modo Refluxo:', err);
      els.reflowContent.innerHTML = `<p class="reflow-status">Não foi possível extrair o texto desta página.</p>`;
    }
  }

  async function navigateNextHorizontal() {
    hideSelectionMenu();
    if (!reader?.hasDocument()) return;

    if (displayMode === 'reflow' && reflowSubPage < reflowSubTotal - 1) {
      reflowSubPage += 1;
      applyReflowSubPageTransform();
      return;
    }

    pendingReflowAlignEnd = false;
    await reader.nextPage();
  }

  async function navigatePrevHorizontal() {
    hideSelectionMenu();
    if (!reader?.hasDocument()) return;

    if (displayMode === 'reflow' && reflowSubPage > 0) {
      reflowSubPage -= 1;
      applyReflowSubPageTransform();
      return;
    }

    if (reader.currentPage > 1) {
      pendingReflowAlignEnd = displayMode === 'reflow';
      await reader.prevPage();
    }
  }

  async function setDisplayMode(nextMode) {
    if (nextMode !== 'original' && nextMode !== 'reflow') return;
    if (displayMode === nextMode) return;

    hideSelectionMenu();
    clearBrowserSelection();
    displayMode = nextMode;

    const isReflow = displayMode === 'reflow';
    els.btnModeOriginal.classList.toggle('is-active', !isReflow);
    els.btnModeReflow.classList.toggle('is-active', isReflow);
    els.controlsOriginal.classList.toggle('is-hidden', isReflow);
    els.controlsReflow.classList.toggle('is-hidden', !isReflow);
    els.viewport.classList.toggle('is-hidden', isReflow);
    els.reflowStage.classList.toggle('is-hidden', !isReflow);

    if (isReflow) {
      els.stage.classList.remove('is-zoomed');
      syncThemeButtons();
      if (reader.hasDocument()) {
        await renderReflowForCurrentPage({ alignEnd: false });
      }
    } else if (reader.hasDocument()) {
      updateZoomState(reader.zoomFactor);
      window.requestAnimationFrame(() => reader.handleResize());
    }
  }

  /**
   * Detecta seleção de texto válida dentro do leitor (PDF ou Refluxo) e posiciona o menu contextual.
   */
  function evaluateSelectionForContextMenu() {
    if (!isActiveTab || !reader?.hasDocument() || !currentFile) {
      hideSelectionMenu();
      return;
    }

    const sel = window.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hideSelectionMenu();
      return;
    }

    const activeContainer = displayMode === 'reflow' ? els.reflowContent : els.textLayer;
    const range = sel.getRangeAt(0);
    const commonNode = range.commonAncestorContainer;

    if (!activeContainer || !activeContainer.contains(commonNode)) {
      hideSelectionMenu();
      return;
    }

    const extracted = extractSelectionWithContext(activeContainer, range);
    if (!extracted || extracted.selectedText.length < 2) {
      hideSelectionMenu();
      return;
    }

    pendingSelectionDraft = {
      fileId: currentFile.id,
      fileName: currentFile.name,
      pageNumber: reader.currentPage,
      ...extracted,
    };

    // Posiciona o menu flutuante dentro dos limites do stage
    const stageRect = els.stage.getBoundingClientRect();
    const selRect = range.getBoundingClientRect();

    els.selectionMenu.classList.remove('is-hidden');
    const menuRect = els.selectionMenu.getBoundingClientRect();

    let left = selRect.left + selRect.width / 2 - stageRect.left - menuRect.width / 2;
    left = Math.max(10, Math.min(stageRect.width - menuRect.width - 10, left));

    // Em telas mobile, posiciona acima da seleção (ou abaixo se colar no topo)
    let top = selRect.top - stageRect.top - menuRect.height - 12;
    if (top < 10) {
      top = selRect.bottom - stageRect.top + 12;
    }
    if (top + menuRect.height > stageRect.height - 10) {
      top = 12;
    }

    els.selectionMenu.style.left = `${Math.round(left)}px`;
    els.selectionMenu.style.top = `${Math.round(top)}px`;
  }

  function scheduleSelectionCheck() {
    window.clearTimeout(selectionTimer);
    selectionTimer = window.setTimeout(evaluateSelectionForContextMenu, 140);
  }

  reader = new LazyPdfReader({
    canvas: els.canvas,
    textLayerEl: els.textLayer,
    stageEl: els.stage,
    onPageChange: ({ page, totalPages }) => {
      hideSelectionMenu();
      container.querySelector('#translation-popover')?.classList.add('is-hidden');
      syncPaginationControls(page, totalPages);
      updatePageHighlightsBadgeAndDrawer();
      if (currentFile) {
        callbacks.onPageChanged?.({
          file: currentFile,
          page,
          totalPages,
        });
      }
    },
    onPageRendered: () => {
      reader.applyHighlightsToTextLayer(getHighlightsForCurrentPage());
      updatePageHighlightsBadgeAndDrawer();
      if (displayMode === 'reflow') {
        const alignEnd = pendingReflowAlignEnd;
        pendingReflowAlignEnd = false;
        renderReflowForCurrentPage({ alignEnd });
      }
    },
    onRenderState: ({ rendering, error }) => {
      if (error) {
        callbacks.onToast?.(error, 'error');
      }
      els.viewport.style.opacity = rendering ? '0.78' : '1';
    },
  });

  function syncPaginationControls(page, totalPages) {
    const hasDoc = totalPages > 0;
    els.inputPageJump.disabled = !hasDoc;
    els.inputPageJump.max = String(Math.max(1, totalPages));
    els.inputPageJump.value = String(page);
    els.labelTotalPages.textContent = `/ ${totalPages}`;

    els.scrubber.disabled = !hasDoc || totalPages <= 1;
    els.scrubber.max = String(Math.max(1, totalPages));
    els.scrubber.value = String(page);

    const canPrevReflow = displayMode === 'reflow' && reflowSubPage > 0;
    const canNextReflow = displayMode === 'reflow' && reflowSubPage < reflowSubTotal - 1;

    const disablePrev = !hasDoc || (page <= 1 && !canPrevReflow);
    const disableNext = !hasDoc || (page >= totalPages && !canNextReflow);
    els.btnStagePrev.disabled = disablePrev;
    els.btnPagePrev.disabled = disablePrev;
    els.btnStageNext.disabled = disableNext;
    els.btnPageNext.disabled = disableNext;
  }

  function updateZoomState(zoom) {
    els.btnZoomReset.textContent = `${Math.round(zoom * 100)}%`;
    const isZoomed = displayMode === 'original' && (zoom > 1.01 || reader.fitMode === 'width');
    els.stage.classList.toggle('is-zoomed', isZoomed);
  }

  function showLoading(title, subtitle = '', percent = null) {
    hideSelectionMenu();
    els.emptyState.classList.add('is-hidden');
    els.errorOverlay.classList.add('is-hidden');
    els.loadingOverlay.classList.remove('is-hidden');
    els.loadingTitle.textContent = title;
    els.loadingSubtitle.textContent = subtitle;
    els.progressFill.style.width = `${percent !== null ? Math.max(8, percent) : 25}%`;
  }

  function hideLoading() {
    els.loadingOverlay.classList.add('is-hidden');
  }

  function showError(title, message, { showReconnect = false, onRetry } = {}) {
    hideSelectionMenu();
    els.loadingOverlay.classList.add('is-hidden');
    els.emptyState.classList.add('is-hidden');
    els.errorOverlay.classList.remove('is-hidden');
    els.errorTitle.textContent = title;
    els.errorMessage.textContent = message;
    els.errorActions.innerHTML = '';

    if (showReconnect) {
      const reconnectBtn = document.createElement('button');
      reconnectBtn.type = 'button';
      reconnectBtn.className = 'gsi-material-button';
      reconnectBtn.innerHTML = `
        <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" class="gsi-icon" aria-hidden="true">
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
          <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
        </svg>
        <span>Reconectar Drive</span>
      `;
      reconnectBtn.addEventListener('click', () => callbacks.onReconnectDrive?.());
      els.errorActions.appendChild(reconnectBtn);
    }

    if (onRetry) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn--primary';
      retryBtn.textContent = 'Tentar novamente';
      retryBtn.addEventListener('click', onRetry);
      els.errorActions.appendChild(retryBtn);
    }

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'btn btn--secondary';
    backBtn.textContent = 'Voltar à Biblioteca';
    backBtn.addEventListener('click', () => callbacks.onBackToLibrary?.());
    els.errorActions.appendChild(backBtn);
  }

  // ---- Event Wiring ----
  els.btnBack.addEventListener('click', () => callbacks.onBackToLibrary?.());
  els.btnGoLibrary.addEventListener('click', () => callbacks.onBackToLibrary?.());

  els.btnModeOriginal.addEventListener('click', () => setDisplayMode('original'));
  els.btnModeReflow.addEventListener('click', () => setDisplayMode('reflow'));

  // Controles Refluxo (fonte e tema)
  els.btnFontDec.addEventListener('click', () => {
    reflowPrefs.fontSize = Math.max(14, reflowPrefs.fontSize - 2);
    saveReflowPrefs(reflowPrefs);
    syncThemeButtons();
    layoutReflowColumns({ keepSubPage: true });
  });

  els.btnFontInc.addEventListener('click', () => {
    reflowPrefs.fontSize = Math.min(26, reflowPrefs.fontSize + 2);
    saveReflowPrefs(reflowPrefs);
    syncThemeButtons();
    layoutReflowColumns({ keepSubPage: true });
  });

  container.querySelectorAll('[data-reflow-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      reflowPrefs.theme = btn.getAttribute('data-reflow-theme') || 'sepia';
      saveReflowPrefs(reflowPrefs);
      syncThemeButtons();
    });
  });

  // Botão de grifos da página atual
  els.btnPageHl.addEventListener('click', () => {
    const opening = els.pageHlDrawer.classList.contains('is-hidden');
    if (opening) {
      renderPageHighlightsDrawer(getHighlightsForCurrentPage());
    }
    els.pageHlDrawer.classList.toggle('is-hidden', !opening);
  });

  els.btnCloseDrawer.addEventListener('click', () => {
    els.pageHlDrawer.classList.add('is-hidden');
  });

  // Ações do Menu Contextual de Seleção
  els.selectionMenu.addEventListener('mousedown', (e) => {
    // Evita perder a seleção ao clicar nos botões do menu flutuante
    e.preventDefault();
  });

  els.selectionMenu.querySelectorAll('[data-quick-color]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!pendingSelectionDraft) return;
      const color = btn.getAttribute('data-quick-color');
      const draft = { ...pendingSelectionDraft, color };
      hideSelectionMenu();
      clearBrowserSelection();
      await callbacks.onQuickHighlight?.(draft);
    });
  });

  els.btnCtxHighlightNote.addEventListener('click', () => {
    if (!pendingSelectionDraft) return;
    const draft = { ...pendingSelectionDraft };
    hideSelectionMenu();
    clearBrowserSelection();
    callbacks.onOpenHighlightNoteModal?.(draft);
  });

  // Popover de Tradução Contextual (MyMemory + Fallback Google Tradutor)
  const trEls = {
    popover: container.querySelector('#translation-popover'),
    sourceText: container.querySelector('#translation-source-text'),
    resultBox: container.querySelector('#translation-result-box'),
    warningBox: container.querySelector('#translation-warning-box'),
    btnClose: container.querySelector('#btn-close-translation'),
    btnCopy: container.querySelector('#btn-copy-translation'),
    btnSaveNote: container.querySelector('#btn-save-translation-note'),
    googleLink: container.querySelector('#link-google-translate'),
  };

  let activeTranslationDraft = null;
  let activeTranslationText = '';
  let activeTranslationPair = 'en|pt-BR';
  let translationSerial = 0;

  function hideTranslationPopover() {
    trEls.popover?.classList.add('is-hidden');
    activeTranslationDraft = null;
    activeTranslationText = '';
  }

  function syncTranslationPairButtons(pairId) {
    container.querySelectorAll('[data-lang-pair]').forEach((btn) => {
      const active = btn.getAttribute('data-lang-pair') === pairId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  async function runContextualTranslation(draft, forcedPair = '') {
    if (!draft?.selectedText) return;

    const serial = ++translationSerial;
    activeTranslationDraft = draft;
    activeTranslationText = '';
    activeTranslationPair = forcedPair || guessLangPair(draft.selectedText);

    syncTranslationPairButtons(activeTranslationPair);
    trEls.popover.classList.remove('is-hidden');
    els.pageHlDrawer.classList.add('is-hidden');

    const previewSource =
      draft.selectedText.length > 220 ? `${draft.selectedText.slice(0, 220)}…` : draft.selectedText;
    trEls.sourceText.textContent = `“${previewSource}”`;
    trEls.googleLink.href = buildGoogleTranslateUrl(draft.selectedText, activeTranslationPair);
    trEls.btnCopy.disabled = true;
    trEls.btnSaveNote.disabled = true;
    trEls.warningBox.classList.add('is-hidden');
    trEls.resultBox.innerHTML = `
      <div class="spinner spinner--dark" style="width: 18px; height: 18px; border-width: 2.5px;" aria-hidden="true"></div>
      <span>Traduzindo via MyMemory...</span>
    `;

    const result = await translateWithMyMemory(draft.selectedText, activeTranslationPair);
    if (serial !== translationSerial) return;

    trEls.googleLink.href = result.googleTranslateUrl;

    if (result.translatedText) {
      activeTranslationText = result.translatedText;
      trEls.resultBox.textContent = result.translatedText;
      trEls.btnCopy.disabled = false;
      trEls.btnSaveNote.disabled = false;
    } else {
      activeTranslationText = '';
      trEls.resultBox.innerHTML = `<span style="color: var(--ink-muted);">Tradução automática indisponível neste momento.</span>`;
      trEls.btnSaveNote.disabled = false;
    }

    if (result.warning) {
      trEls.warningBox.textContent = result.warning;
      trEls.warningBox.classList.remove('is-hidden');
    } else {
      trEls.warningBox.classList.add('is-hidden');
    }
  }

  trEls.btnClose?.addEventListener('click', hideTranslationPopover);

  container.querySelectorAll('[data-lang-pair]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextPair = btn.getAttribute('data-lang-pair');
      if (activeTranslationDraft && nextPair) {
        runContextualTranslation(activeTranslationDraft, nextPair);
      }
    });
  });

  trEls.btnCopy?.addEventListener('click', async () => {
    if (!activeTranslationText) return;
    try {
      await navigator.clipboard.writeText(activeTranslationText);
      callbacks.onToast?.('Tradução copiada.', 'success');
    } catch {
      callbacks.onToast?.('Não foi possível copiar automaticamente.', 'error');
    }
  });

  trEls.btnSaveNote?.addEventListener('click', () => {
    if (!activeTranslationDraft) return;
    const draftWithTranslation = {
      ...activeTranslationDraft,
      initialNote: activeTranslationText ? `Tradução: ${activeTranslationText}` : '',
    };
    hideTranslationPopover();
    callbacks.onOpenHighlightNoteModal?.(draftWithTranslation);
  });

  els.btnCtxTranslate.addEventListener('click', () => {
    if (!pendingSelectionDraft) return;
    const draft = { ...pendingSelectionDraft };
    hideSelectionMenu();
    clearBrowserSelection();
    runContextualTranslation(draft);
  });

  // Clique em grifo existente (tanto no PDF quanto no Refluxo)
  function handleHighlightClick(e) {
    if (hasActiveTextSelection()) return;
    const mark = e.target?.closest?.('[data-highlight-id]');
    if (!mark) return;
    const hlId = mark.getAttribute('data-highlight-id');
    const target = currentFileHighlights.find((h) => h.id === hlId);
    if (target) {
      e.stopPropagation();
      hideSelectionMenu();
      callbacks.onEditHighlight?.(target, currentFile);
    }
  }

  els.textLayer.addEventListener('click', handleHighlightClick);
  els.reflowContent.addEventListener('click', handleHighlightClick);

  // Ouvintes de seleção de texto (desktop + mobile)
  els.stage.addEventListener('mouseup', scheduleSelectionCheck);
  els.stage.addEventListener('touchend', scheduleSelectionCheck, { passive: true });
  document.addEventListener('selectionchange', () => {
    if (!isActiveTab) return;
    scheduleSelectionCheck();
  });

  // Navegação horizontal por botões
  els.btnStagePrev.addEventListener('click', navigatePrevHorizontal);
  els.btnPagePrev.addEventListener('click', navigatePrevHorizontal);
  els.btnStageNext.addEventListener('click', navigateNextHorizontal);
  els.btnPageNext.addEventListener('click', navigateNextHorizontal);

  els.btnFitToggle.addEventListener('click', async () => {
    const nextMode = reader.fitMode === 'page' ? 'width' : 'page';
    await reader.setFitMode(nextMode);
    els.btnFitToggle.classList.toggle('is-active', nextMode === 'width');
    updateZoomState(reader.zoomFactor);
    callbacks.onToast?.(
      nextMode === 'width' ? 'Ajuste: Largura da tela' : 'Ajuste: Página inteira',
      'info'
    );
  });

  els.btnZoomIn.addEventListener('click', async () => {
    const z = await reader.setZoom(reader.zoomFactor + 0.25);
    updateZoomState(z);
  });

  els.btnZoomOut.addEventListener('click', async () => {
    const z = await reader.setZoom(reader.zoomFactor - 0.25);
    updateZoomState(z);
  });

  els.btnZoomReset.addEventListener('click', async () => {
    const z = await reader.setZoom(1);
    updateZoomState(z);
  });

  els.formPageJump.addEventListener('submit', (e) => {
    e.preventDefault();
    pendingReflowAlignEnd = false;
    reader.goToPage(Number(els.inputPageJump.value));
  });

  els.inputPageJump.addEventListener('change', () => {
    pendingReflowAlignEnd = false;
    reader.goToPage(Number(els.inputPageJump.value));
  });

  els.scrubber.addEventListener('input', () => {
    els.inputPageJump.value = els.scrubber.value;
  });

  els.scrubber.addEventListener('change', () => {
    pendingReflowAlignEnd = false;
    reader.goToPage(Number(els.scrubber.value));
  });

  els.inputLocalPdf.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      callbacks.onOpenLocalFile?.(file);
    }
    e.target.value = '';
  });

  // Navegação por teclado no PC
  window.addEventListener('keydown', (e) => {
    if (!isActiveTab || !reader.hasDocument()) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      navigateNextHorizontal();
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      navigatePrevHorizontal();
    } else if (e.key === 'Home') {
      e.preventDefault();
      pendingReflowAlignEnd = false;
      reader.goToPage(1);
    } else if (e.key === 'End') {
      e.preventDefault();
      pendingReflowAlignEnd = false;
      reader.goToPage(reader.totalPages);
    } else if (displayMode === 'original' && (e.key === '+' || e.key === '=')) {
      e.preventDefault();
      reader.setZoom(reader.zoomFactor + 0.25).then(updateZoomState);
    } else if (displayMode === 'original' && e.key === '-') {
      e.preventDefault();
      reader.setZoom(reader.zoomFactor - 0.25).then(updateZoomState);
    } else if (displayMode === 'original' && e.key === '0') {
      e.preventDefault();
      reader.setZoom(1).then(updateZoomState);
    }
  });

  // Navegação horizontal por toque (swipe lateral no celular — respeita seleção de texto ativa!)
  els.stage.addEventListener(
    'touchstart',
    (e) => {
      if (!reader.hasDocument() || e.touches.length !== 1) return;
      if (hasActiveTextSelection()) return;
      if (displayMode === 'original' && reader.zoomFactor > 1.01) return;
      if (e.target?.closest?.('#selection-context-menu, #page-hl-drawer, #translation-popover')) return;

      const touch = e.touches[0];
      swipe.tracking = true;
      swipe.startX = touch.clientX;
      swipe.startY = touch.clientY;
      swipe.deltaX = 0;
      swipe.lockedHorizontal = false;
    },
    { passive: true }
  );

  els.stage.addEventListener(
    'touchmove',
    (e) => {
      if (!swipe.tracking || e.touches.length !== 1) return;
      if (hasActiveTextSelection()) {
        swipe.tracking = false;
        return;
      }

      const touch = e.touches[0];
      const dx = touch.clientX - swipe.startX;
      const dy = touch.clientY - swipe.startY;

      if (!swipe.lockedHorizontal) {
        if (Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          swipe.lockedHorizontal = true;
          els.viewport.classList.add('is-swiping');
        } else if (Math.abs(dy) > 16) {
          swipe.tracking = false;
          return;
        }
      }

      if (swipe.lockedHorizontal) {
        e.preventDefault();
        swipe.deltaX = dx;
        if (displayMode === 'original') {
          const damped = Math.max(-110, Math.min(110, dx * 0.45));
          els.viewport.style.transform = `translateX(${damped}px)`;
        }
      }
    },
    { passive: false }
  );

  function finishSwipe() {
    if (!swipe.tracking) return;
    const dx = swipe.deltaX;
    const wasHorizontal = swipe.lockedHorizontal;

    swipe.tracking = false;
    swipe.deltaX = 0;
    swipe.lockedHorizontal = false;

    els.viewport.classList.remove('is-swiping');
    els.viewport.style.transform = 'translateX(0px)';

    if (!wasHorizontal || hasActiveTextSelection()) return;
    const SWIPE_THRESHOLD = 48;
    if (dx <= -SWIPE_THRESHOLD) {
      navigateNextHorizontal();
    } else if (dx >= SWIPE_THRESHOLD) {
      navigatePrevHorizontal();
    }
  }

  els.stage.addEventListener('touchend', finishSwipe, { passive: true });
  els.stage.addEventListener('touchcancel', finishSwipe, { passive: true });

  // Reajuste automático ao redimensionar ou rotacionar tela
  window.addEventListener('resize', () => {
    if (!isActiveTab || !reader.hasDocument()) return;
    hideSelectionMenu();
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (displayMode === 'reflow') {
        layoutReflowColumns({ keepSubPage: true });
      } else {
        reader.handleResize();
      }
    }, 150);
  });

  syncThemeButtons();

  return {
    setActive(active) {
      isActiveTab = active;
      if (!active) {
        hideSelectionMenu();
        hideTranslationPopover();
        els.pageHlDrawer.classList.add('is-hidden');
        return;
      }
      if (reader.hasDocument()) {
        window.requestAnimationFrame(() => {
          if (displayMode === 'reflow') {
            layoutReflowColumns({ keepSubPage: true });
          } else {
            reader.handleResize();
          }
        });
      }
    },

    getState() {
      return {
        file: currentFile,
        currentPage: reader.currentPage,
        totalPages: reader.totalPages,
        displayMode,
      };
    },

    /**
     * Atualiza os grifos sincronizados do documento atual em tempo real (PDF + Refluxo).
     */
    setHighlightsForCurrentFile(highlights = []) {
      currentFileHighlights = Array.isArray(highlights) ? highlights : [];
      if (!reader?.hasDocument()) return;

      const pageHls = getHighlightsForCurrentPage();
      reader.applyHighlightsToTextLayer(pageHls);
      updatePageHighlightsBadgeAndDrawer();
      if (displayMode === 'reflow') {
        renderReflowForCurrentPage({ keepSubPage: true });
      }
    },

    async jumpToPage(pageNumber) {
      if (!reader?.hasDocument()) return;
      pendingReflowAlignEnd = false;
      await reader.goToPage(pageNumber, { force: false });
    },

    setPendingFile(file, targetPage = 1) {
      currentFile = file;
      els.docTitle.textContent = file?.name || 'Documento';
      syncPaginationControls(targetPage, reader.totalPages || 0);
    },

    showLoading,
    hideLoading,
    showError,

    async loadBytes(file, uint8Bytes, initialPage = 1, fileHighlights = []) {
      currentFile = file;
      currentFileHighlights = Array.isArray(fileHighlights) ? fileHighlights : [];
      els.docTitle.textContent = file.name;
      els.emptyState.classList.add('is-hidden');
      els.errorOverlay.classList.add('is-hidden');
      els.pageHlDrawer.classList.add('is-hidden');
      showLoading('Abrindo documento...', 'Renderizando página inicial com PDF.js', 92);

      try {
        const result = await reader.loadDocument(uint8Bytes, initialPage);
        hideLoading();
        updateZoomState(reader.zoomFactor);
        updatePageHighlightsBadgeAndDrawer();
        return result;
      } catch (err) {
        console.error('[readerView] Erro ao abrir PDF:', err);
        showError(
          'Erro ao abrir o PDF',
          err?.message || 'O arquivo pode estar corrompido ou incompatível com PDF.js.'
        );
        throw err;
      }
    },
  };
}
