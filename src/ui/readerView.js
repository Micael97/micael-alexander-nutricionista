/**
 * Aba 2 — Leitor Híbrido em Tela Cheia (Estilo Kindle + Samsung Notes)
 *
 * Recursos:
 * - Tela toda 100dvh estilo Kindle (oculta cabeçalho e barra inferior do app; toque no centro alterna HUD).
 * - Modo Original (PDF) com lazy loading (atual ± 1), text layer com espaçamento corrigido e grifos visuais.
 * - Modo Leitura (Refluxo) paginado lateralmente com controle de fonte e temas Claro / Sépia / Escuro.
 * - Menu contextual ao selecionar texto:
 *   1. 5 cores de grifo rápido + "Grifar + Nota"
 *   2. "Dic. / Traduzir": Dicionário Português (PT), Dicionário Inglês → Português (EN-PT) e Tradutor de trecho (MyMemory + Google Tradutor).
 * - "Traduzir pág.": traduz a página inteira atual (ideal para artigos e estudos clínicos em inglês/espanhol).
 */

import { LazyPdfReader } from '../reader/pdfReader.js';
import {
  extractReflowBlocks,
  extractSelectionWithContext,
  renderHighlightedBlockHtml,
} from '../reader/reflowExtractor.js';
import { HIGHLIGHT_COLORS } from '../services/firebaseService.js';
import {
  guessLangPair,
  buildGoogleTranslateUrl,
  translateWithMyMemory,
  lookupPortugueseDictionary,
  lookupEnglishToPortugueseDictionary,
  translatePageBlocks,
} from '../services/translationService.js';

const REFLOW_PREFS_KEY = 'man_reflow_prefs_v1';

function loadReflowPrefs() {
  try {
    const raw = window.localStorage.getItem(REFLOW_PREFS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const fontSize = Math.max(14, Math.min(32, Number(parsed.fontSize) || 18));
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
    // ignora
  }
}

function hasActiveTextSelection() {
  const sel = window.getSelection?.();
  return Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createReaderView(container, callbacks) {
  let reader = null;
  let currentFile = null;
  let isActiveTab = false;
  let isImmersive = false;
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

  // Estado de swipe / toque Kindle
  const swipe = {
    tracking: false,
    startX: 0,
    startY: 0,
    deltaX: 0,
    lockedHorizontal: false,
  };

  // Estado do popover Dicionário / Tradução
  let activeLookupDraft = null;
  let activeLookupMode = 'dict-pt'; // 'dict-pt' | 'dict-en-pt' | 'en|pt-BR' | 'es|pt-BR' | 'pt-BR|en'
  let activeLookupCopyText = '';
  let lookupSerial = 0;

  // Estado de Tradução da Página Inteira
  let pageTranslateAbort = null;
  let pageTranslateLang = 'en|pt-BR';
  let pageTranslateShowOriginal = false;
  let pageTranslateLastResult = null;

  // Estado de Busca de Palavras e Frases dentro do PDF aberto
  let docSearchQuery = '';
  let docSearchHits = [];
  let docSearchIndex = -1;
  let docSearchAbort = null;
  let docSearchListOpen = false;
  let docSearchDebounce = null;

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
      <div class="reader-topbar" id="reader-topbar">
        <div class="reader-doc-meta">
          <button type="button" class="reader-icon-btn" id="btn-reader-back" title="Voltar à Biblioteca" aria-label="Voltar à Biblioteca">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
          </button>
          <h2 class="reader-doc-title" id="reader-doc-title">Nenhum documento aberto</h2>
          <div class="reader-doc-actions">
            <button type="button" class="reader-icon-btn" id="btn-reader-search" title="Buscar palavra ou frase neste livro (Ctrl+F)" aria-label="Buscar palavra ou frase no livro">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            </button>
            <button type="button" class="reader-page-hl-badge is-hidden" id="btn-page-highlights" title="Ver grifos desta página">
              <span id="page-hl-count">0</span> grifos
            </button>
            <button type="button" class="reader-icon-btn" id="btn-reader-go-notebook" title="Abrir Caderno de Notas" aria-label="Abrir Caderno de Notas">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
            </button>
            <button type="button" class="reader-icon-btn" id="btn-toggle-immersive" title="Modo foco tela cheia (Kindle)" aria-label="Alternar modo foco tela cheia">
              <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
            </button>
          </div>
        </div>

        <div class="reader-controls-group">
          <div class="reader-mode-switch" role="group" aria-label="Modo de leitura">
            <button type="button" class="reader-icon-btn is-active" id="btn-mode-original" title="Modo Original (PDF com tabelas e figuras)">
              <span>PDF</span>
            </button>
            <button type="button" class="reader-icon-btn" id="btn-mode-reflow" title="Modo Texto Ajustável (encaixe automático na tela)">
              <span>Texto</span>
            </button>
          </div>

          <!-- Zoom somente da letra (encaixa o texto perfeitamente na largura da tela) -->
          <div class="reader-mode-controls" id="controls-font-size" aria-label="Tamanho da letra">
            <button type="button" class="reader-icon-btn" id="btn-font-dec" title="Diminuir tamanho da letra" aria-label="Diminuir tamanho da letra">A−</button>
            <span class="reader-font-indicator" id="label-font-size">${reflowPrefs.fontSize}px</span>
            <button type="button" class="reader-icon-btn" id="btn-font-inc" title="Aumentar só a letra com encaixe na tela" aria-label="Aumentar tamanho da letra">A+</button>
          </div>

          <!-- Temas do Modo Texto (Refluxo) -->
          <div class="reader-mode-controls is-hidden" id="controls-reflow">
            <div class="theme-switcher" role="group" aria-label="Tema de leitura">
              <button type="button" class="theme-chip theme-chip--light" data-reflow-theme="light" title="Tema Claro" aria-label="Tema Claro"></button>
              <button type="button" class="theme-chip theme-chip--sepia" data-reflow-theme="sepia" title="Tema Sépia" aria-label="Tema Sépia"></button>
              <button type="button" class="theme-chip theme-chip--dark" data-reflow-theme="dark" title="Tema Escuro" aria-label="Tema Escuro"></button>
            </div>
          </div>

          <!-- Zoom da página inteira (para gráficos/tabelas no Modo PDF em telas maiores) -->
          <div class="reader-mode-controls" id="controls-original">
            <button type="button" class="reader-icon-btn" id="btn-fit-toggle" title="Alternar ajuste (Página inteira / Largura)" aria-label="Alternar ajuste da página">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
            </button>
            <button type="button" class="reader-icon-btn reader-desktop-only" id="btn-zoom-out" title="Diminuir zoom da página" aria-label="Diminuir zoom da página">−</button>
            <button type="button" class="reader-icon-btn reader-desktop-only" id="btn-zoom-reset" title="Resetar zoom da página (100%)">100%</button>
            <button type="button" class="reader-icon-btn reader-desktop-only" id="btn-zoom-in" title="Aumentar zoom da página (gráficos/tabelas)" aria-label="Aumentar zoom da página">+</button>
          </div>

          <button type="button" class="reader-icon-btn" id="btn-translate-page" title="Traduzir página inteira (estudos clínicos em inglês/espanhol)">
            <span>Traduzir</span>
          </button>
        </div>
      </div>

      <div class="reader-stage" id="reader-stage" tabindex="0" aria-label="Área de leitura horizontal">
        <!-- Barra flutuante de Busca por Palavra ou Frase no PDF atual -->
        <aside class="reader-search-bar is-hidden" id="reader-search-bar" role="search" aria-label="Buscar palavra ou frase neste documento">
          <form class="reader-search-bar__row" id="form-reader-search">
            <svg class="reader-search-bar__icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input
              type="search"
              id="input-reader-search"
              class="reader-search-bar__input"
              placeholder="Buscar palavra ou frase neste livro..."
              autocomplete="off"
              aria-label="Palavra ou frase para buscar"
            />
            <span class="reader-search-bar__counter" id="reader-search-counter"></span>
            <button type="button" class="reader-search-bar__btn" id="btn-search-prev" title="Ocorrência anterior" aria-label="Ocorrência anterior" disabled>‹</button>
            <button type="button" class="reader-search-bar__btn" id="btn-search-next" title="Próxima ocorrência" aria-label="Próxima ocorrência" disabled>›</button>
            <button type="button" class="reader-search-bar__btn" id="btn-search-toggle-list" title="Mostrar lista de ocorrências" aria-label="Mostrar lista de ocorrências" disabled>☰</button>
            <button type="button" class="reader-search-bar__btn" id="btn-search-close" title="Fechar busca (Esc)" aria-label="Fechar busca">×</button>
          </form>
          <div class="reader-search-results is-hidden" id="reader-search-results" role="region" aria-label="Lista de ocorrências encontradas"></div>
        </aside>

        <!-- Botão discreto para mostrar barras quando em modo foco Kindle -->
        <button type="button" class="immersive-exit-pill is-hidden" id="btn-exit-immersive" aria-label="Mostrar controles do leitor">
          Menu · Pág. <span id="immersive-page-label">1</span>
        </button>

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

        <!-- Modo 2: Leitura em Formato de Livro (Refluxo Editorial estilo Kindle) -->
        <div class="reflow-stage reflow-theme--${reflowPrefs.theme} is-hidden" id="reflow-stage">
          <div class="reflow-book-frame" id="reflow-book-frame">
            <header class="reflow-book-header" id="reflow-book-header" aria-hidden="true">
              <span class="reflow-book-header__title" id="reflow-book-title">Livro</span>
              <span class="reflow-book-header__badge">Modo Livro</span>
            </header>
            <div class="reflow-scroller" id="reflow-scroller">
              <article class="reflow-content" id="reflow-content" style="font-size: ${reflowPrefs.fontSize}px;"></article>
            </div>
            <footer class="reflow-book-footer" id="reflow-book-footer" aria-hidden="true">
              <span id="reflow-book-page-num">Página 1</span>
            </footer>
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
          <button type="button" class="selection-menu__btn" id="btn-ctx-dict-pt" title="Consultar Dicionário Português">
            <span>Dic. PT</span>
          </button>
          <button type="button" class="selection-menu__btn" id="btn-ctx-translate" title="Dicionário Inglês-Português e Tradução">
            <span>EN → PT</span>
          </button>
        </div>

        <!-- Popover de Dicionário PT / Dicionário EN-PT / Tradução de Trecho -->
        <aside class="translation-popover is-hidden" id="translation-popover" role="dialog" aria-label="Dicionário e tradução">
          <div class="translation-popover__head">
            <div class="translation-lang-group" role="group" aria-label="Modo de dicionário ou tradução">
              <button type="button" class="translation-lang-btn" data-lookup-mode="dict-pt">Dic. PT</button>
              <button type="button" class="translation-lang-btn" data-lookup-mode="dict-en-pt">Dic. EN-PT</button>
              <button type="button" class="translation-lang-btn" data-lookup-mode="en|pt-BR">EN → PT</button>
              <button type="button" class="translation-lang-btn" data-lookup-mode="es|pt-BR">ES → PT</button>
              <button type="button" class="translation-lang-btn" data-lookup-mode="pt-BR|en">PT → EN</button>
            </div>
            <button type="button" class="icon-btn" id="btn-close-translation" aria-label="Fechar dicionário/tradução">
              <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="translation-popover__body">
            <p class="translation-source" id="translation-source-text"></p>
            <div class="translation-result" id="translation-result-box">
              <div class="spinner spinner--dark" style="width: 18px; height: 18px; border-width: 2.5px;" aria-hidden="true"></div>
              <span>Consultando...</span>
            </div>
            <p class="translation-warning is-hidden" id="translation-warning-box" role="status"></p>
          </div>
          <div class="translation-popover__footer">
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              <button type="button" class="btn btn--ghost btn--sm" id="btn-copy-translation" disabled>Copiar</button>
              <button type="button" class="btn btn--secondary btn--sm" id="btn-save-translation-note" disabled>Grifar + Nota</button>
            </div>
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
              <a
                href="https://dicionario.priberam.org/"
                target="_blank"
                rel="noopener noreferrer"
                class="btn btn--secondary btn--sm is-hidden"
                id="link-external-dict"
              >
                Priberam ↗
              </a>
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
          </div>
        </aside>

        <!-- Painel de Tradução de Página Inteira (Estudos Clínicos em Inglês/Espanhol) -->
        <aside class="page-translate-panel is-hidden" id="page-translate-panel" role="dialog" aria-label="Tradução da página atual">
          <div class="page-translate-panel__head">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
              <strong>Página <span id="pt-page-num">1</span> traduzida</strong>
              <div class="translation-lang-group" role="group" aria-label="Idioma da página">
                <button type="button" class="translation-lang-btn is-active" data-page-tr-lang="en|pt-BR">EN → PT</button>
                <button type="button" class="translation-lang-btn" data-page-tr-lang="es|pt-BR">ES → PT</button>
              </div>
              <label class="notebook-toggle" style="font-size: 0.76rem;">
                <input type="checkbox" id="chk-pt-show-original" />
                <span>Original</span>
              </label>
            </div>
            <button type="button" class="icon-btn" id="btn-close-page-translate" aria-label="Fechar tradução da página">
              <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
          <div class="page-translate-panel__body" id="page-translate-body"></div>
          <div class="page-translate-panel__footer">
            <button type="button" class="btn btn--secondary btn--sm" id="btn-copy-page-translation" disabled>Copiar tradução</button>
            <a
              href="https://translate.google.com/"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn--primary btn--sm"
              id="link-page-google-translate"
            >
              Abrir página no Google Tradutor ↗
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
          <h2>Modo Leitor Kindle</h2>
          <p>Escolha um livro na Biblioteca ou abra um PDF local para ler em tela cheia com Dicionário PT/EN-PT, tradução de página e grifos sincronizados.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-reader-go-library">Ir para a Biblioteca</button>
            <label class="btn btn--secondary" for="input-local-pdf-reader">
              Abrir PDF local
              <input type="file" id="input-local-pdf-reader" accept="application/pdf" class="sr-only" />
            </label>
          </div>
        </div>

        <!-- Loading Overlay -->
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

      <div class="reader-bottombar" id="reader-bottombar">
        <button type="button" class="reader-icon-btn" id="btn-page-prev" aria-label="Página anterior" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
        </button>

        <form class="page-jump-form" id="form-page-jump">
          <label for="input-page-jump" class="sr-only">Ir para página</label>
          <input type="number" id="input-page-jump" class="page-jump-input" min="1" value="1" disabled />
          <span id="label-total-pages">/ 0</span>
        </form>

        <input type="range" id="range-page-scrubber" class="page-scrubber" min="1" max="1" value="1" aria-label="Navegar entre páginas" disabled />

        <span class="swipe-hint">← → ou toque no centro (foco)</span>

        <button type="button" class="reader-icon-btn" id="btn-page-next" aria-label="Próxima página" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>
    </div>
  `;

  const els = {
    shell: container.querySelector('#reader-shell'),
    docTitle: container.querySelector('#reader-doc-title'),
    btnPageHl: container.querySelector('#btn-page-highlights'),
    pageHlDrawer: container.querySelector('#page-hl-drawer'),
    drawerPageNum: container.querySelector('#drawer-page-num'),
    drawerList: container.querySelector('#page-hl-drawer-list'),
    btnCloseDrawer: container.querySelector('#btn-close-page-hl-drawer'),
    btnExitImmersive: container.querySelector('#btn-exit-immersive'),
    immersivePageLabel: container.querySelector('#immersive-page-label'),
    btnToggleImmersive: container.querySelector('#btn-toggle-immersive'),
    btnGoNotebook: container.querySelector('#btn-reader-go-notebook'),
    btnTranslatePage: container.querySelector('#btn-translate-page'),
    stage: container.querySelector('#reader-stage'),
    viewport: container.querySelector('#reader-viewport'),
    canvas: container.querySelector('#pdf-canvas'),
    textLayer: container.querySelector('#pdf-text-layer'),
    reflowStage: container.querySelector('#reflow-stage'),
    reflowBookTitle: container.querySelector('#reflow-book-title'),
    reflowBookPageNum: container.querySelector('#reflow-book-page-num'),
    reflowScroller: container.querySelector('#reflow-scroller'),
    reflowContent: container.querySelector('#reflow-content'),
    reflowSubpagePill: container.querySelector('#reflow-subpage-pill'),
    selectionMenu: container.querySelector('#selection-context-menu'),
    btnCtxHighlightNote: container.querySelector('#btn-ctx-highlight-note'),
    btnCtxDictPt: container.querySelector('#btn-ctx-dict-pt'),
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

  const trEls = {
    popover: container.querySelector('#translation-popover'),
    sourceText: container.querySelector('#translation-source-text'),
    resultBox: container.querySelector('#translation-result-box'),
    warningBox: container.querySelector('#translation-warning-box'),
    btnClose: container.querySelector('#btn-close-translation'),
    btnCopy: container.querySelector('#btn-copy-translation'),
    btnSaveNote: container.querySelector('#btn-save-translation-note'),
    externalDictLink: container.querySelector('#link-external-dict'),
    googleLink: container.querySelector('#link-google-translate'),
  };

  const ptEls = {
    panel: container.querySelector('#page-translate-panel'),
    pageNum: container.querySelector('#pt-page-num'),
    body: container.querySelector('#page-translate-body'),
    chkOriginal: container.querySelector('#chk-pt-show-original'),
    btnClose: container.querySelector('#btn-close-page-translate'),
    btnCopy: container.querySelector('#btn-copy-page-translation'),
    googleLink: container.querySelector('#link-page-google-translate'),
  };

  const searchEls = {
    btnOpen: container.querySelector('#btn-reader-search'),
    bar: container.querySelector('#reader-search-bar'),
    form: container.querySelector('#form-reader-search'),
    input: container.querySelector('#input-reader-search'),
    counter: container.querySelector('#reader-search-counter'),
    btnPrev: container.querySelector('#btn-search-prev'),
    btnNext: container.querySelector('#btn-search-next'),
    btnToggleList: container.querySelector('#btn-search-toggle-list'),
    btnClose: container.querySelector('#btn-search-close'),
    results: container.querySelector('#reader-search-results'),
  };

  function updateSearchControlsUi(statusText = '') {
    const total = docSearchHits.length;
    if (statusText) {
      searchEls.counter.textContent = statusText;
    } else if (!docSearchQuery) {
      searchEls.counter.textContent = '';
    } else if (total === 0) {
      searchEls.counter.textContent = '0';
    } else {
      const current = docSearchIndex >= 0 ? docSearchIndex + 1 : 1;
      searchEls.counter.textContent = `${current} / ${total}`;
    }

    const hasHits = total > 0;
    searchEls.btnPrev.disabled = !hasHits;
    searchEls.btnNext.disabled = !hasHits;
    searchEls.btnToggleList.disabled = !hasHits;
    searchEls.btnToggleList.classList.toggle('is-active', hasHits && docSearchListOpen);
    searchEls.results.classList.toggle('is-hidden', !hasHits || !docSearchListOpen);
  }

  function renderSearchResultsDropdown() {
    if (docSearchHits.length === 0) {
      searchEls.results.innerHTML = '';
      return;
    }

    searchEls.results.innerHTML = docSearchHits
      .map(
        (hit, i) => `
          <button
            type="button"
            class="reader-search-hit ${i === docSearchIndex ? 'is-active' : ''}"
            data-search-hit-idx="${i}"
          >
            <span class="reader-search-hit__page">Pág. ${hit.pageNumber}</span>
            <span class="reader-search-hit__snippet">${escapeHtml(hit.snippetBefore)}<mark class="pdf-search-mark">${escapeHtml(hit.matchText)}</mark>${escapeHtml(hit.snippetAfter)}</span>
          </button>
        `
      )
      .join('');

    searchEls.results.querySelectorAll('[data-search-hit-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-search-hit-idx'));
        goToSearchHit(idx, { closeListOnMobile: true });
      });
    });
  }

  async function goToSearchHit(index, { closeListOnMobile = false } = {}) {
    if (docSearchHits.length === 0) return;
    const total = docSearchHits.length;
    const nextIdx = ((index % total) + total) % total;
    docSearchIndex = nextIdx;
    const hit = docSearchHits[nextIdx];
    updateSearchControlsUi();
    renderSearchResultsDropdown();

    if (closeListOnMobile && window.matchMedia('(max-width: 760px)').matches) {
      docSearchListOpen = false;
      updateSearchControlsUi();
    }

    if (hit && reader?.hasDocument()) {
      pendingReflowAlignEnd = false;
      if (reader.currentPage !== hit.pageNumber) {
        await reader.goToPage(hit.pageNumber, { force: false });
      } else {
        reader.setSearchQuery(docSearchQuery);
        if (displayMode === 'reflow') {
          await renderReflowForCurrentPage({ keepSubPage: true });
        }
      }
      window.setTimeout(() => {
        const marks =
          displayMode === 'reflow'
            ? els.reflowContent.querySelectorAll('.pdf-search-mark')
            : els.textLayer.querySelectorAll('.pdf-search-mark');
        const targetMark = marks[hit.matchIndexOnPage] || marks[0];
        if (targetMark) {
          marks.forEach((m) => m.classList.remove('is-current-hit'));
          targetMark.classList.add('is-current-hit');
          targetMark.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        }
      }, 90);
    }
  }

  async function runDocumentSearch(rawQuery, { autoJump = true, jumpFromStart = false } = {}) {
    if (!reader?.hasDocument()) return;
    const clean = String(rawQuery || '').trim();
    docSearchQuery = clean;

    if (docSearchAbort) {
      docSearchAbort.abort();
      docSearchAbort = null;
    }

    if (clean.length < 2) {
      docSearchHits = [];
      docSearchIndex = -1;
      docSearchListOpen = false;
      reader.setSearchQuery('');
      if (displayMode === 'reflow') {
        renderReflowForCurrentPage({ keepSubPage: true });
      }
      updateSearchControlsUi(clean.length === 1 ? '2+ letras' : '');
      renderSearchResultsDropdown();
      return;
    }

    docSearchAbort = new AbortController();
    const signal = docSearchAbort.signal;
    docSearchHits = [];
    docSearchIndex = -1;
    let jumpedOnFirst = false;

    reader.setSearchQuery(clean);
    if (displayMode === 'reflow') {
      renderReflowForCurrentPage({ keepSubPage: true });
    }
    updateSearchControlsUi('Localizando...');

    try {
      const res = await reader.searchInDocument(clean, {
        signal,
        onFirstHit: (firstHit) => {
          if (signal.aborted || !autoJump || jumpedOnFirst) return;
          if (!jumpFromStart && firstHit.pageNumber < reader.currentPage) return;
          jumpedOnFirst = true;
          docSearchHits = [firstHit];
          docSearchIndex = 0;
          goToSearchHit(0);
        },
        onProgress: ({ currentPage, totalPages, found }) => {
          if (signal.aborted) return;
          const pct = Math.round((currentPage / Math.max(1, totalPages)) * 100);
          updateSearchControlsUi(`${found > 0 ? `${found} · ` : ''}${pct}%`);
        },
      });
      if (signal.aborted || res.aborted) return;

      docSearchHits = res.hits || [];
      if (docSearchHits.length === 0) {
        docSearchIndex = -1;
        docSearchListOpen = false;
        updateSearchControlsUi('0 resultados');
        renderSearchResultsDropdown();
        return;
      }

      if (jumpedOnFirst) {
        const curPageIdx = docSearchHits.findIndex((h) => h.pageNumber === reader.currentPage);
        docSearchIndex = curPageIdx >= 0 ? curPageIdx : 0;
        updateSearchControlsUi();
        renderSearchResultsDropdown();
        return;
      }

      const firstFromCurrent = jumpFromStart
        ? 0
        : docSearchHits.findIndex((h) => h.pageNumber >= reader.currentPage);
      const startIdx = firstFromCurrent >= 0 ? firstFromCurrent : 0;
      docSearchIndex = startIdx;
      updateSearchControlsUi();
      renderSearchResultsDropdown();

      if (autoJump) {
        await goToSearchHit(startIdx);
      }
    } catch (err) {
      if (!signal.aborted) {
        console.warn('[readerView] Erro na busca dentro do PDF:', err);
        updateSearchControlsUi('Erro');
      }
    }
  }

  function openReaderSearchBar() {
    if (!reader?.hasDocument()) {
      callbacks.onToast?.('Abra um livro primeiro para pesquisar palavras ou frases.', 'info');
      return;
    }
    setImmersiveMode(false);
    hideSelectionMenu();
    hideLookupPopover();
    hidePageTranslatePanel();
    els.pageHlDrawer.classList.add('is-hidden');
    searchEls.bar.classList.remove('is-hidden');
    searchEls.btnOpen.classList.add('is-active');
    window.setTimeout(() => {
      searchEls.input.focus();
      searchEls.input.select();
    }, 30);
  }

  async function searchAndJumpToTerm(query, { autoJump = true } = {}) {
    const clean = String(query || '').trim();
    if (!reader?.hasDocument() || clean.length < 2) return;
    setImmersiveMode(false);
    hideSelectionMenu();
    hideLookupPopover();
    hidePageTranslatePanel();
    els.pageHlDrawer.classList.add('is-hidden');
    searchEls.bar.classList.remove('is-hidden');
    searchEls.btnOpen.classList.add('is-active');
    searchEls.input.value = clean;
    await runDocumentSearch(clean, { autoJump, jumpFromStart: autoJump });
  }

  function closeReaderSearchBar({ clearMarks = true } = {}) {
    window.clearTimeout(docSearchDebounce);
    if (docSearchAbort) {
      docSearchAbort.abort();
      docSearchAbort = null;
    }
    searchEls.bar.classList.add('is-hidden');
    searchEls.btnOpen.classList.remove('is-active');
    docSearchListOpen = false;
    if (clearMarks) {
      docSearchQuery = '';
      docSearchHits = [];
      docSearchIndex = -1;
      searchEls.input.value = '';
      searchEls.results.innerHTML = '';
      reader?.setSearchQuery('');
      if (displayMode === 'reflow' && reader?.hasDocument()) {
        renderReflowForCurrentPage({ keepSubPage: true });
      }
    }
    updateSearchControlsUi();
  }

  function setImmersiveMode(next) {
    if (!reader?.hasDocument()) next = false;
    isImmersive = Boolean(next);
    els.shell.classList.toggle('is-immersive', isImmersive);
    els.btnExitImmersive.classList.toggle('is-hidden', !isImmersive);
    els.btnToggleImmersive.classList.toggle('is-active', isImmersive);
    if (reader?.hasDocument()) {
      window.requestAnimationFrame(() => {
        if (displayMode === 'reflow') {
          layoutReflowColumns({ keepSubPage: true });
        } else {
          reader.handleResize();
        }
      });
    }
  }

  function hideSelectionMenu() {
    els.selectionMenu.classList.add('is-hidden');
    pendingSelectionDraft = null;
  }

  function hideLookupPopover() {
    trEls.popover.classList.add('is-hidden');
    activeLookupDraft = null;
    activeLookupCopyText = '';
  }

  function hidePageTranslatePanel() {
    if (pageTranslateAbort) {
      pageTranslateAbort.abort();
      pageTranslateAbort = null;
    }
    ptEls.panel.classList.add('is-hidden');
  }

  function clearBrowserSelection() {
    try {
      window.getSelection?.()?.removeAllRanges();
    } catch {
      // ignora
    }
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

  function layoutReflowColumns({ alignEnd = false, keepSubPage = false } = {}) {
    if (displayMode !== 'reflow' || !reader?.hasDocument()) return;

    // Modo Texto responsivo em coluna única: 100% das linhas se encaixam na largura exata da tela
    // em qualquer tamanho de fonte (14px-32px) sem cortar letras nas bordas!
    els.reflowContent.style.width = '100%';
    els.reflowContent.style.height = 'auto';
    els.reflowContent.style.columnWidth = 'auto';
    els.reflowContent.style.columnGap = '0px';
    els.reflowContent.style.transform = 'none';

    reflowColumnStride = 0;
    reflowSubTotal = 1;
    reflowSubPage = 0;

    if (!keepSubPage) {
      els.reflowScroller.scrollTop = alignEnd ? els.reflowScroller.scrollHeight : 0;
    }

    applyReflowSubPageTransform();
  }

  function applyReflowSubPageTransform() {
    els.reflowContent.style.transform = 'none';
    els.reflowSubpagePill.classList.add('is-hidden');
    syncPaginationControls(reader.currentPage, reader.totalPages);
  }

  async function renderReflowForCurrentPage({ alignEnd = false, keepSubPage = false } = {}) {
    if (displayMode !== 'reflow' || !reader?.hasDocument()) return;

    const pageNum = reader.currentPage;
    if (els.reflowBookTitle) {
      els.reflowBookTitle.textContent = String(currentFile?.name || 'Livro').replace(/\.pdf$/i, '');
    }
    if (els.reflowBookPageNum) {
      els.reflowBookPageNum.textContent = `Página ${pageNum} de ${reader.totalPages || pageNum}`;
    }

    els.reflowContent.style.transform = 'translateX(0px)';
    els.reflowContent.innerHTML = `<p class="reflow-status">Formatando página ${pageNum} em modo livro...</p>`;

    try {
      const textContent = await reader.getPageTextContent(pageNum);
      if (pageNum !== reader.currentPage) return;

      const { blocks } = extractReflowBlocks(textContent);
      const pageHighlights = getHighlightsForCurrentPage();

      if (blocks.length === 0) {
        els.reflowContent.innerHTML = `
          <div class="reflow-empty">
            <h3>Página sem texto selecionável</h3>
            <p>Esta página parece ser uma imagem escaneada ou gráfico. Alterne para o <strong>Modo PDF</strong> acima para visualizar o layout original.</p>
          </div>
        `;
      } else {
        const blocksHtml = blocks
          .map((block) => {
            const inner = renderHighlightedBlockHtml(block.text, pageHighlights, docSearchQuery);
            if (block.type === 'heading') {
              return `<h3 class="reflow-heading">${inner}</h3>`;
            }
            if (block.type === 'list-item') {
              return `<p class="reflow-list-item">${inner}</p>`;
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

  // ---- Dicionário PT / Dicionário EN-PT / Tradutor Contextual ----
  function syncLookupModeButtons(modeId) {
    container.querySelectorAll('[data-lookup-mode]').forEach((btn) => {
      const active = btn.getAttribute('data-lookup-mode') === modeId;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
  }

  async function runLookup(draft, forcedMode = '') {
    if (!draft?.selectedText) return;

    const serial = ++lookupSerial;
    activeLookupDraft = draft;
    activeLookupCopyText = '';

    const wordCount = draft.selectedText.trim().split(/\s+/).length;
    const guessedPair = guessLangPair(draft.selectedText);
    activeLookupMode =
      forcedMode ||
      (wordCount <= 2
        ? guessedPair === 'pt-BR|en'
          ? 'dict-pt'
          : 'dict-en-pt'
        : guessedPair);

    syncLookupModeButtons(activeLookupMode);
    trEls.popover.classList.remove('is-hidden');
    els.pageHlDrawer.classList.add('is-hidden');
    hidePageTranslatePanel();

    const previewSource =
      draft.selectedText.length > 220 ? `${draft.selectedText.slice(0, 220)}…` : draft.selectedText;
    trEls.sourceText.textContent = `“${previewSource}”`;
    trEls.btnCopy.disabled = true;
    trEls.btnSaveNote.disabled = true;
    trEls.warningBox.classList.add('is-hidden');
    trEls.externalDictLink.classList.add('is-hidden');
    trEls.googleLink.href = buildGoogleTranslateUrl(
      draft.selectedText,
      activeLookupMode.includes('|') ? activeLookupMode : 'en|pt-BR'
    );

    trEls.resultBox.innerHTML = `
      <div class="spinner spinner--dark" style="width: 18px; height: 18px; border-width: 2.5px;" aria-hidden="true"></div>
      <span>${
        activeLookupMode === 'dict-pt'
          ? 'Consultando Dicionário Português...'
          : activeLookupMode === 'dict-en-pt'
            ? 'Consultando Dicionário Inglês → Português...'
            : 'Traduzindo via MyMemory...'
      }</span>
    `;

    if (activeLookupMode === 'dict-pt') {
      const res = await lookupPortugueseDictionary(draft.selectedText);
      if (serial !== lookupSerial) return;

      trEls.externalDictLink.href = res.externalUrl;
      trEls.externalDictLink.textContent = res.externalLabel;
      trEls.externalDictLink.classList.remove('is-hidden');
      trEls.googleLink.href = buildGoogleTranslateUrl(draft.selectedText, 'pt-BR|en');

      if (res.definitions.length > 0) {
        activeLookupCopyText = `${res.word}: ${res.definitions.join(' | ')}`;
        trEls.resultBox.innerHTML = `
          <div class="dict-result">
            <div class="dict-result__head">
              <strong>${escapeHtml(res.word)}</strong>
              <span class="stage-tag">${escapeHtml(res.source)}</span>
            </div>
            <ol class="dict-defs">
              ${res.definitions.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}
            </ol>
          </div>
        `;
        trEls.btnCopy.disabled = false;
      } else {
        trEls.resultBox.innerHTML = `<span style="color: var(--ink-muted);">Termo não encontrado na base automática.</span>`;
      }

      trEls.btnSaveNote.disabled = false;
      if (res.warning) {
        trEls.warningBox.textContent = res.warning;
        trEls.warningBox.classList.remove('is-hidden');
      }
      return;
    }

    if (activeLookupMode === 'dict-en-pt') {
      const res = await lookupEnglishToPortugueseDictionary(draft.selectedText);
      if (serial !== lookupSerial) return;

      trEls.externalDictLink.href = res.lingueeUrl;
      trEls.externalDictLink.textContent = 'Linguee EN-PT ↗';
      trEls.externalDictLink.classList.remove('is-hidden');
      trEls.googleLink.href = res.googleTranslateUrl;

      const summaryParts = [];
      if (res.ptTranslation) summaryParts.push(`PT: ${res.ptTranslation}`);
      if (res.enDefinitions.length) summaryParts.push(`EN: ${res.enDefinitions.join(' ')}`);
      activeLookupCopyText = summaryParts.join('\n');

      trEls.resultBox.innerHTML = `
        <div class="dict-result">
          <div class="dict-result__head">
            <strong>${escapeHtml(res.word)}</strong>
            ${res.phonetic ? `<span class="dict-phonetic">${escapeHtml(res.phonetic)}</span>` : ''}
          </div>
          ${
            res.ptTranslation
              ? `<p class="dict-pt-line"><strong>Português:</strong> ${escapeHtml(res.ptTranslation)}</p>`
              : ''
          }
          ${
            res.enDefinitions.length > 0
              ? `<ul class="dict-defs">${res.enDefinitions.map((d) => `<li>${escapeHtml(d)}</li>`).join('')}</ul>`
              : !res.ptTranslation
                ? '<span style="color: var(--ink-muted);">Consulte diretamente no Linguee ou Google Tradutor.</span>'
                : ''
          }
        </div>
      `;

      trEls.btnCopy.disabled = !activeLookupCopyText;
      trEls.btnSaveNote.disabled = false;
      if (res.warning) {
        trEls.warningBox.textContent = res.warning;
        trEls.warningBox.classList.remove('is-hidden');
      }
      return;
    }

    // Tradutor de trecho (MyMemory + Google Tradutor)
    const result = await translateWithMyMemory(draft.selectedText, activeLookupMode);
    if (serial !== lookupSerial) return;

    trEls.googleLink.href = result.googleTranslateUrl;
    if (result.translatedText) {
      activeLookupCopyText = result.translatedText;
      trEls.resultBox.textContent = result.translatedText;
      trEls.btnCopy.disabled = false;
    } else {
      trEls.resultBox.innerHTML = `<span style="color: var(--ink-muted);">Tradução automática indisponível neste momento.</span>`;
    }
    trEls.btnSaveNote.disabled = false;

    if (result.warning) {
      trEls.warningBox.textContent = result.warning;
      trEls.warningBox.classList.remove('is-hidden');
    }
  }

  // ---- Tradução de Página Inteira (para estudos clínicos em inglês/espanhol) ----
  function renderTranslatedPageContent() {
    if (!pageTranslateLastResult) return;
    const { segments, warning } = pageTranslateLastResult;

    const warnHtml = warning
      ? `<p class="translation-warning" style="margin-bottom: 12px;">${escapeHtml(warning)}</p>`
      : '';

    if (!segments || segments.length === 0) {
      ptEls.body.innerHTML = `${warnHtml}<p class="form-hint">Esta página não possui texto selecionável para traduzir.</p>`;
      return;
    }

    const blocksHtml = segments
      .map((seg) => {
        const origHtml = pageTranslateShowOriginal
          ? `<p class="pt-original-line">${escapeHtml(seg.original)}</p>`
          : '';
        const trText = seg.translated || seg.original;
        const cls = seg.type === 'heading' ? 'pt-translated-heading' : 'pt-translated-para';
        return `<div class="pt-block">${origHtml}<p class="${cls}">${escapeHtml(trText)}</p></div>`;
      })
      .join('');

    ptEls.body.innerHTML = `${warnHtml}${blocksHtml}`;
  }

  async function runTranslateCurrentPage(langPair = pageTranslateLang) {
    if (!reader?.hasDocument()) {
      callbacks.onToast?.('Abra um documento primeiro para traduzir a página.', 'info');
      return;
    }

    if (pageTranslateAbort) {
      pageTranslateAbort.abort();
    }
    pageTranslateAbort = new AbortController();
    const signal = pageTranslateAbort.signal;

    pageTranslateLang = langPair;
    pageTranslateLastResult = null;
    hideLookupPopover();
    hideSelectionMenu();
    els.pageHlDrawer.classList.add('is-hidden');

    container.querySelectorAll('[data-page-tr-lang]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.getAttribute('data-page-tr-lang') === langPair);
    });

    const pageNum = reader.currentPage;
    ptEls.pageNum.textContent = String(pageNum);
    ptEls.panel.classList.remove('is-hidden');
    ptEls.btnCopy.disabled = true;
    ptEls.body.innerHTML = `
      <div class="translation-result" style="padding: 12px 0;">
        <div class="spinner spinner--dark" style="width: 20px; height: 20px; border-width: 2.5px;" aria-hidden="true"></div>
        <span id="pt-progress-label">Extraindo texto da página ${pageNum}...</span>
      </div>
    `;

    try {
      const textContent = await reader.getPageTextContent(pageNum);
      if (signal.aborted) return;

      const { blocks, fullText } = extractReflowBlocks(textContent);
      ptEls.googleLink.href = buildGoogleTranslateUrl(fullText, langPair);

      if (blocks.length === 0) {
        ptEls.body.innerHTML = `<p class="form-hint">Esta página parece ser uma imagem ou gráfico sem camada de texto selecionável.</p>`;
        return;
      }

      const result = await translatePageBlocks(blocks, langPair, {
        signal,
        onProgress: ({ done, total }) => {
          const lbl = ptEls.body.querySelector('#pt-progress-label');
          if (lbl) {
            lbl.textContent = `Traduzindo página ${pageNum} (${done}/${total} blocos)...`;
          }
        },
      });

      if (signal.aborted) return;
      pageTranslateLastResult = result;
      ptEls.googleLink.href = result.googleTranslateUrl;
      ptEls.btnCopy.disabled = !result.segments.some((s) => s.translated);
      renderTranslatedPageContent();
    } catch (err) {
      if (signal.aborted) return;
      ptEls.body.innerHTML = `<p class="translation-warning">Erro ao traduzir página: ${escapeHtml(err?.message || 'tente pelo Google Tradutor abaixo.')}</p>`;
    }
  }

  // ---- Detecção de Seleção de Texto ----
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

    const stageRect = els.stage.getBoundingClientRect();
    const selRect = range.getBoundingClientRect();

    els.selectionMenu.classList.remove('is-hidden');
    const menuRect = els.selectionMenu.getBoundingClientRect();

    let left = selRect.left + selRect.width / 2 - stageRect.left - menuRect.width / 2;
    left = Math.max(10, Math.min(stageRect.width - menuRect.width - 10, left));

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
      hideLookupPopover();
      hidePageTranslatePanel();
      syncPaginationControls(page, totalPages);
      els.immersivePageLabel.textContent = `${page} / ${totalPages}`;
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
      if (error) callbacks.onToast?.(error, 'error');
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
    hideLookupPopover();
    hidePageTranslatePanel();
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
    hideLookupPopover();
    hidePageTranslatePanel();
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
  els.btnBack.addEventListener('click', () => {
    setImmersiveMode(false);
    callbacks.onBackToLibrary?.();
  });
  els.btnGoLibrary.addEventListener('click', () => {
    setImmersiveMode(false);
    callbacks.onBackToLibrary?.();
  });
  els.btnGoNotebook.addEventListener('click', () => {
    setImmersiveMode(false);
    callbacks.onGoToNotebook?.();
  });
  els.btnToggleImmersive.addEventListener('click', () => setImmersiveMode(!isImmersive));
  els.btnExitImmersive.addEventListener('click', () => setImmersiveMode(false));

  els.btnModeOriginal.addEventListener('click', () => setDisplayMode('original'));
  els.btnModeReflow.addEventListener('click', () => setDisplayMode('reflow'));
  els.btnTranslatePage.addEventListener('click', () => runTranslateCurrentPage(pageTranslateLang));

  // Controles de tamanho da letra (A- / A+): aumenta só a letra e encaixa o texto na tela
  let notifiedAutoReflow = false;
  async function adjustLetterSize(delta) {
    reflowPrefs.fontSize = Math.max(14, Math.min(32, reflowPrefs.fontSize + delta));
    saveReflowPrefs(reflowPrefs);
    syncThemeButtons();

    if (displayMode !== 'reflow') {
      if (reader?.hasDocument()) {
        await setDisplayMode('reflow');
        if (!notifiedAutoReflow) {
          notifiedAutoReflow = true;
          callbacks.onToast?.('Modo Texto ativado: só a letra aumenta e o texto se encaixa na tela. Toque em PDF para gráficos.', 'info');
        }
      } else {
        await setDisplayMode('reflow');
      }
      return;
    }

    window.requestAnimationFrame(() => {
      layoutReflowColumns({ keepSubPage: true });
    });
  }

  els.btnFontDec.addEventListener('click', () => adjustLetterSize(-2));
  els.btnFontInc.addEventListener('click', () => adjustLetterSize(2));

  container.querySelectorAll('[data-reflow-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      reflowPrefs.theme = btn.getAttribute('data-reflow-theme') || 'sepia';
      saveReflowPrefs(reflowPrefs);
      syncThemeButtons();
    });
  });

  // Drawer de grifos
  els.btnPageHl.addEventListener('click', () => {
    const opening = els.pageHlDrawer.classList.contains('is-hidden');
    if (opening) renderPageHighlightsDrawer(getHighlightsForCurrentPage());
    els.pageHlDrawer.classList.toggle('is-hidden', !opening);
  });
  els.btnCloseDrawer.addEventListener('click', () => els.pageHlDrawer.classList.add('is-hidden'));

  // Menu Contextual de Seleção
  els.selectionMenu.addEventListener('mousedown', (e) => e.preventDefault());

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

  els.btnCtxDictPt.addEventListener('click', () => {
    if (!pendingSelectionDraft) return;
    const draft = { ...pendingSelectionDraft };
    hideSelectionMenu();
    clearBrowserSelection();
    runLookup(draft, 'dict-pt');
  });

  els.btnCtxTranslate.addEventListener('click', () => {
    if (!pendingSelectionDraft) return;
    const draft = { ...pendingSelectionDraft };
    hideSelectionMenu();
    clearBrowserSelection();
    const wc = draft.selectedText.trim().split(/\s+/).length;
    runLookup(draft, wc <= 2 ? 'dict-en-pt' : 'en|pt-BR');
  });

  // Controles do Popover Dicionário / Tradução
  trEls.btnClose?.addEventListener('click', hideLookupPopover);
  container.querySelectorAll('[data-lookup-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextMode = btn.getAttribute('data-lookup-mode');
      if (activeLookupDraft && nextMode) {
        runLookup(activeLookupDraft, nextMode);
      }
    });
  });

  trEls.btnCopy?.addEventListener('click', async () => {
    if (!activeLookupCopyText) return;
    try {
      await navigator.clipboard.writeText(activeLookupCopyText);
      callbacks.onToast?.('Texto copiado.', 'success');
    } catch {
      callbacks.onToast?.('Não foi possível copiar automaticamente.', 'error');
    }
  });

  trEls.btnSaveNote?.addEventListener('click', () => {
    if (!activeLookupDraft) return;
    const prefix =
      activeLookupMode === 'dict-pt'
        ? 'Definição: '
        : activeLookupMode === 'dict-en-pt'
          ? 'Dicionário EN-PT:\n'
          : 'Tradução: ';
    const draftWithNote = {
      ...activeLookupDraft,
      initialNote: activeLookupCopyText ? `${prefix}${activeLookupCopyText}` : '',
    };
    hideLookupPopover();
    callbacks.onOpenHighlightNoteModal?.(draftWithNote);
  });

  // Controles de Tradução de Página Inteira
  ptEls.btnClose?.addEventListener('click', hidePageTranslatePanel);
  container.querySelectorAll('[data-page-tr-lang]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextLang = btn.getAttribute('data-page-tr-lang');
      if (nextLang) runTranslateCurrentPage(nextLang);
    });
  });
  ptEls.chkOriginal?.addEventListener('change', (e) => {
    pageTranslateShowOriginal = e.target.checked;
    renderTranslatedPageContent();
  });
  ptEls.btnCopy?.addEventListener('click', async () => {
    if (!pageTranslateLastResult?.segments) return;
    const fullPt = pageTranslateLastResult.segments.map((s) => s.translated || s.original).join('\n\n');
    try {
      await navigator.clipboard.writeText(fullPt);
      callbacks.onToast?.('Tradução da página copiada.', 'success');
    } catch {
      callbacks.onToast?.('Não foi possível copiar.', 'error');
    }
  });

  // Controles de Busca por Palavra e Frase no PDF aberto
  searchEls.btnOpen?.addEventListener('click', () => {
    if (searchEls.bar.classList.contains('is-hidden')) {
      openReaderSearchBar();
    } else {
      closeReaderSearchBar({ clearMarks: true });
    }
  });

  searchEls.btnClose?.addEventListener('click', () => closeReaderSearchBar({ clearMarks: true }));

  searchEls.form?.addEventListener('submit', (e) => {
    e.preventDefault();
    window.clearTimeout(docSearchDebounce);
    const val = searchEls.input.value.trim();
    if (val && val === docSearchQuery && docSearchHits.length > 0) {
      goToSearchHit(docSearchIndex + 1);
    } else {
      runDocumentSearch(val, { autoJump: true });
    }
  });

  searchEls.input?.addEventListener('input', () => {
    window.clearTimeout(docSearchDebounce);
    const val = searchEls.input.value;
    docSearchDebounce = window.setTimeout(() => {
      runDocumentSearch(val, { autoJump: true });
    }, 320);
  });

  searchEls.input?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeReaderSearchBar({ clearMarks: true });
    } else if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      if (docSearchHits.length > 0) goToSearchHit(docSearchIndex - 1);
    }
  });

  searchEls.btnPrev?.addEventListener('click', () => goToSearchHit(docSearchIndex - 1));
  searchEls.btnNext?.addEventListener('click', () => goToSearchHit(docSearchIndex + 1));
  searchEls.btnToggleList?.addEventListener('click', () => {
    if (docSearchHits.length === 0) return;
    docSearchListOpen = !docSearchListOpen;
    updateSearchControlsUi();
  });

  // Clique em grifo existente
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

  // Toque no centro do leitor alterna modo foco Kindle (apenas sem seleção e sem cliques em controles)
  els.stage.addEventListener('dblclick', (e) => {
    if (!reader.hasDocument() || hasActiveTextSelection()) return;
    if (
      e.target?.closest?.(
        'button, a, input, [data-highlight-id], #selection-context-menu, #translation-popover, #page-translate-panel, #page-hl-drawer, #reader-search-bar'
      )
    ) {
      return;
    }
    setImmersiveMode(!isImmersive);
  });

  // Seleção de texto
  els.stage.addEventListener('mouseup', scheduleSelectionCheck);
  els.stage.addEventListener('touchend', scheduleSelectionCheck, { passive: true });
  document.addEventListener('selectionchange', () => {
    if (!isActiveTab) return;
    scheduleSelectionCheck();
  });

  // Navegação horizontal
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
    if (file) callbacks.onOpenLocalFile?.(file);
    e.target.value = '';
  });

  // Teclado no PC (incluindo Ctrl+F / Cmd+F para busca de palavras e frases no livro)
  window.addEventListener('keydown', (e) => {
    if (!isActiveTab || !reader.hasDocument()) return;

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      openReaderSearchBar();
      return;
    }

    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'Escape' && !searchEls.bar.classList.contains('is-hidden')) {
      closeReaderSearchBar({ clearMarks: true });
    } else if (e.key === 'Escape' && isImmersive) {
      setImmersiveMode(false);
    } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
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

  // Swipe horizontal no celular
  els.stage.addEventListener(
    'touchstart',
    (e) => {
      if (!reader.hasDocument() || e.touches.length !== 1) return;
      if (hasActiveTextSelection()) return;
      if (displayMode === 'original' && reader.zoomFactor > 1.01) return;
      if (
        e.target?.closest?.(
          '#selection-context-menu, #page-hl-drawer, #translation-popover, #page-translate-panel, #btn-exit-immersive, #reader-search-bar'
        )
      ) {
        return;
      }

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

  const scheduleStageRefit = () => {
    if (!isActiveTab || !reader.hasDocument()) return;
    hideSelectionMenu();
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      if (displayMode === 'reflow') {
        layoutReflowColumns({ keepSubPage: true });
      } else {
        reader.handleResize();
      }
    }, 90);
  };

  window.addEventListener('resize', scheduleStageRefit);

  if (typeof ResizeObserver === 'function') {
    const stageObserver = new ResizeObserver(() => {
      scheduleStageRefit();
    });
    stageObserver.observe(els.stage);
  }

  syncThemeButtons();

  return {
    setActive(active) {
      isActiveTab = active;
      if (!active) {
        hideSelectionMenu();
        hideLookupPopover();
        hidePageTranslatePanel();
        setImmersiveMode(false);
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

    setCanAnnotate(allowed) {
      const can = Boolean(allowed);
      els.btnGoNotebook.classList.toggle('is-hidden', !can);
      els.btnCtxHighlightNote.classList.toggle('is-hidden', !can);
      els.selectionMenu.querySelector('.selection-menu__colors')?.classList.toggle('is-hidden', !can);
      els.selectionMenu.querySelector('.selection-menu__sep')?.classList.toggle('is-hidden', !can);
      trEls.btnSaveNote?.classList.toggle('is-hidden', !can);
      if (!can) {
        els.btnPageHl.classList.add('is-hidden');
        els.pageHlDrawer.classList.add('is-hidden');
      } else {
        updatePageHighlightsBadgeAndDrawer();
      }
    },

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

    searchAndJumpToTerm,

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
      hidePageTranslatePanel();
      closeReaderSearchBar({ clearMarks: true });
      showLoading('Abrindo documento...', 'Renderizando página inicial com PDF.js', 92);

      try {
        const result = await reader.loadDocument(uint8Bytes, initialPage);
        hideLoading();
        updateZoomState(reader.zoomFactor);
        els.immersivePageLabel.textContent = `${result.currentPage} / ${result.totalPages}`;
        updatePageHighlightsBadgeAndDrawer();

        // Captura e salva capa (Página 1) em segundo plano para exibir na Biblioteca
        reader
          .captureCoverDataUrl(220)
          .then((coverUrl) => {
            if (coverUrl) callbacks.onCoverCaptured?.(file.id, coverUrl);
          })
          .catch(() => {});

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
