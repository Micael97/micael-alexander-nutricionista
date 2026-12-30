/**
 * Aba 2 — Leitor Horizontal (Híbrido Kindle + Samsung Notes)
 *
 * Etapa 1:
 * - Renderização PDF.js em modo Original com lazy loading (página atual + adjacentes).
 * - Navegação horizontal obrigatória: swipe/toque lateral no celular, setas/teclado no PC,
 *   slider de páginas e salto direto para página.
 * - Preserva documento e página atual quando o token do Drive expira (com botão "Reconectar Drive").
 * - Suporte a abertura de PDF local para testes imediatos do leitor.
 */

import { LazyPdfReader } from '../reader/pdfReader.js';

export function createReaderView(container, callbacks) {
  let reader = null;
  let currentFile = null;
  let isActiveTab = false;
  let resizeTimer = null;

  // Estado de gesto de swipe horizontal
  const swipe = {
    tracking: false,
    startX: 0,
    startY: 0,
    deltaX: 0,
    lockedHorizontal: false,
  };

  container.innerHTML = `
    <div class="reader-shell" id="reader-shell">
      <div class="reader-topbar">
        <div class="reader-doc-meta">
          <button type="button" class="reader-icon-btn" id="btn-reader-back" title="Voltar à Biblioteca" aria-label="Voltar à Biblioteca">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
          </button>
          <h2 class="reader-doc-title" id="reader-doc-title">Nenhum documento aberto</h2>
        </div>

        <div class="reader-controls-group">
          <button type="button" class="reader-icon-btn is-active" id="btn-mode-original" title="Modo Original (PDF)">
            <span>PDF</span>
          </button>
          <button type="button" class="reader-icon-btn" id="btn-mode-reflow" title="Modo Leitura (Refluxo) — disponível na Etapa 2">
            <span>Refluxo</span>
          </button>
          <button type="button" class="reader-icon-btn" id="btn-fit-toggle" title="Alternar ajuste (Página inteira / Largura)" aria-label="Alternar ajuste da página">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
          </button>
          <button type="button" class="reader-icon-btn" id="btn-zoom-out" title="Diminuir zoom (-)" aria-label="Diminuir zoom">−</button>
          <button type="button" class="reader-icon-btn" id="btn-zoom-reset" title="Resetar zoom (100%)">100%</button>
          <button type="button" class="reader-icon-btn" id="btn-zoom-in" title="Aumentar zoom (+)" aria-label="Aumentar zoom">+</button>
        </div>
      </div>

      <div class="reader-stage" id="reader-stage" tabindex="0" aria-label="Área de leitura horizontal do PDF">
        <button type="button" class="stage-nav-arrow stage-nav-arrow--prev" id="btn-stage-prev" aria-label="Página anterior" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
        </button>

        <div class="reader-viewport" id="reader-viewport">
          <div class="pdf-page-frame" id="pdf-page-frame">
            <canvas id="pdf-canvas" class="pdf-page-canvas"></canvas>
          </div>
        </div>

        <button type="button" class="stage-nav-arrow stage-nav-arrow--next" id="btn-stage-next" aria-label="Próxima página" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
        </button>

        <!-- Empty State -->
        <div class="reader-overlay" id="reader-empty-state">
          <div class="state-surface__icon" style="background: rgba(137, 184, 163, 0.16); color: #89B8A3;">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
          </div>
          <h2>Pronto para começar a estudar</h2>
          <p>Escolha um PDF da sua pasta na aba Biblioteca ou abra um arquivo local para testar a leitura horizontal com PDF.js.</p>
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

        <!-- Error / Drive Reconnect Overlay (preserves current file & page!) -->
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

        <span class="swipe-hint">Setas ← → ou deslize</span>

        <button type="button" class="reader-icon-btn" id="btn-page-next" aria-label="Próxima página" disabled>
          <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>
        </button>
      </div>
    </div>
  `;

  const els = {
    docTitle: container.querySelector('#reader-doc-title'),
    stage: container.querySelector('#reader-stage'),
    viewport: container.querySelector('#reader-viewport'),
    canvas: container.querySelector('#pdf-canvas'),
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
    btnModeReflow: container.querySelector('#btn-mode-reflow'),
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

  reader = new LazyPdfReader({
    canvas: els.canvas,
    stageEl: els.stage,
    onPageChange: ({ page, totalPages }) => {
      syncPaginationControls(page, totalPages);
      if (currentFile) {
        callbacks.onPageChanged?.({
          file: currentFile,
          page,
          totalPages,
        });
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

    const disablePrev = !hasDoc || page <= 1;
    const disableNext = !hasDoc || page >= totalPages;
    els.btnStagePrev.disabled = disablePrev;
    els.btnPagePrev.disabled = disablePrev;
    els.btnStageNext.disabled = disableNext;
    els.btnPageNext.disabled = disableNext;
  }

  function updateZoomState(zoom) {
    els.btnZoomReset.textContent = `${Math.round(zoom * 100)}%`;
    const isZoomed = zoom > 1.01 || reader.fitMode === 'width';
    els.stage.classList.toggle('is-zoomed', isZoomed);
  }

  function showLoading(title, subtitle = '', percent = null) {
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

  // Navegação por botões
  els.btnBack.addEventListener('click', () => callbacks.onBackToLibrary?.());
  els.btnGoLibrary.addEventListener('click', () => callbacks.onBackToLibrary?.());

  els.btnModeReflow.addEventListener('click', () => {
    callbacks.onToast?.('Modo Leitura (Refluxo) será ativado na Etapa 2 junto com grifos e notas.', 'info');
  });

  els.btnStagePrev.addEventListener('click', () => reader.prevPage());
  els.btnPagePrev.addEventListener('click', () => reader.prevPage());
  els.btnStageNext.addEventListener('click', () => reader.nextPage());
  els.btnPageNext.addEventListener('click', () => reader.nextPage());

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
    reader.goToPage(Number(els.inputPageJump.value));
  });

  els.inputPageJump.addEventListener('change', () => {
    reader.goToPage(Number(els.inputPageJump.value));
  });

  els.scrubber.addEventListener('input', () => {
    els.inputPageJump.value = els.scrubber.value;
  });

  els.scrubber.addEventListener('change', () => {
    reader.goToPage(Number(els.scrubber.value));
  });

  els.inputLocalPdf.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) {
      callbacks.onOpenLocalFile?.(file);
    }
    e.target.value = '';
  });

  // Navegação por teclado no PC (apenas quando a aba Leitor está ativa)
  window.addEventListener('keydown', (e) => {
    if (!isActiveTab || !reader.hasDocument()) return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      reader.nextPage();
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      reader.prevPage();
    } else if (e.key === 'Home') {
      e.preventDefault();
      reader.goToPage(1);
    } else if (e.key === 'End') {
      e.preventDefault();
      reader.goToPage(reader.totalPages);
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      reader.setZoom(reader.zoomFactor + 0.25).then(updateZoomState);
    } else if (e.key === '-') {
      e.preventDefault();
      reader.setZoom(reader.zoomFactor - 0.25).then(updateZoomState);
    } else if (e.key === '0') {
      e.preventDefault();
      reader.setZoom(1).then(updateZoomState);
    }
  });

  // Navegação horizontal por toque (swipe lateral no celular / tablet)
  els.stage.addEventListener(
    'touchstart',
    (e) => {
      if (!reader.hasDocument() || e.touches.length !== 1) return;
      // Quando está com zoom maior que 100%, prioriza arraste interno do canvas
      if (reader.zoomFactor > 1.01) return;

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
      const touch = e.touches[0];
      const dx = touch.clientX - swipe.startX;
      const dy = touch.clientY - swipe.startY;

      if (!swipe.lockedHorizontal) {
        if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.15) {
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
        const damped = Math.max(-110, Math.min(110, dx * 0.45));
        els.viewport.style.transform = `translateX(${damped}px)`;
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

    if (!wasHorizontal) return;
    const SWIPE_THRESHOLD = 48;
    if (dx <= -SWIPE_THRESHOLD) {
      reader.nextPage();
    } else if (dx >= SWIPE_THRESHOLD) {
      reader.prevPage();
    }
  }

  els.stage.addEventListener('touchend', finishSwipe, { passive: true });
  els.stage.addEventListener('touchcancel', finishSwipe, { passive: true });

  // Reajuste automático ao rotacionar celular ou redimensionar janela
  window.addEventListener('resize', () => {
    if (!isActiveTab || !reader.hasDocument()) return;
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      reader.handleResize();
    }, 150);
  });

  return {
    setActive(active) {
      isActiveTab = active;
      if (active && reader.hasDocument()) {
        window.requestAnimationFrame(() => reader.handleResize());
      }
    },

    getState() {
      return {
        file: currentFile,
        currentPage: reader.currentPage,
        totalPages: reader.totalPages,
      };
    },

    setPendingFile(file, targetPage = 1) {
      currentFile = file;
      els.docTitle.textContent = file?.name || 'Documento';
      syncPaginationControls(targetPage, reader.totalPages || 0);
    },

    showLoading,
    hideLoading,
    showError,

    async loadBytes(file, uint8Bytes, initialPage = 1) {
      currentFile = file;
      els.docTitle.textContent = file.name;
      els.emptyState.classList.add('is-hidden');
      els.errorOverlay.classList.add('is-hidden');
      showLoading('Abrindo documento...', 'Renderizando página inicial com PDF.js', 92);

      try {
        const result = await reader.loadDocument(uint8Bytes, initialPage);
        hideLoading();
        updateZoomState(reader.zoomFactor);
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
