/**
 * Motor de renderização PDF.js com Lazy Loading (página atual + adjacentes)
 * e liberação ativa de memória para suportar livros longos de Nutrição no celular.
 *
 * Usa PDF.js v4 via ES Modules CDN (100% compatível com GitHub Pages sem bundler).
 */

const PDFJS_VERSION = '4.10.38';
const PDFJS_MODULE_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`;
const PDFJS_WORKER_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;

let pdfjsLibPromise = null;

async function getPdfJs() {
  if (!pdfjsLibPromise) {
    pdfjsLibPromise = import(PDFJS_MODULE_URL).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
      return lib;
    });
  }
  return pdfjsLibPromise;
}

const MAX_DPR = 2;

export class LazyPdfReader {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   stageEl: HTMLElement,
   *   onPageChange?: (info: { page: number, totalPages: number }) => void,
   *   onRenderState?: (state: { rendering: boolean, error?: string }) => void,
   * }} options
   */
  constructor({ canvas, stageEl, onPageChange, onRenderState }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.stageEl = stageEl;
    this.onPageChange = onPageChange;
    this.onRenderState = onRenderState;

    this.pdfDoc = null;
    this.totalPages = 0;
    this.currentPage = 1;
    this.fitMode = 'page'; // 'page' | 'width'
    this.zoomFactor = 1;

    /** @type {Map<number, { canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number, key: string }>} */
    this.pageCache = new Map();
    this.activeRenderTask = null;
    this.renderSerial = 0;
    this.prefetchTimer = null;
    this.prefetchTasks = new Set();
  }

  /**
   * Carrega um PDF a partir de Uint8Array (vindo do Google Drive ou arquivo local).
   */
  async loadDocument(uint8Data, initialPage = 1) {
    await this.destroyDocument();

    const pdfjsLib = await getPdfJs();
    const loadingTask = pdfjsLib.getDocument({
      data: uint8Data,
      cMapUrl: `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/cmaps/`,
      cMapPacked: true,
      disableRange: false,
      disableStream: false,
    });

    this.pdfDoc = await loadingTask.promise;
    this.totalPages = this.pdfDoc.numPages;
    const safeInitial = Math.min(Math.max(1, Math.floor(Number(initialPage) || 1)), this.totalPages);
    this.currentPage = safeInitial;

    await this.goToPage(safeInitial, { force: true });
    return { totalPages: this.totalPages, currentPage: this.currentPage };
  }

  hasDocument() {
    return Boolean(this.pdfDoc);
  }

  getLayoutKey() {
    const rect = this.stageEl.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width - 24));
    const h = Math.max(240, Math.floor(rect.height - 24));
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR).toFixed(2);
    return `${this.fitMode}:${this.zoomFactor.toFixed(2)}:${w}x${h}@${dpr}`;
  }

  computeScale(baseViewport) {
    const rect = this.stageEl.getBoundingClientRect();
    const availW = Math.max(240, rect.width - 28);
    const availH = Math.max(240, rect.height - 28);

    const scaleX = availW / baseViewport.width;
    const scaleY = availH / baseViewport.height;

    const baseScale = this.fitMode === 'width' ? scaleX : Math.min(scaleX, scaleY);
    return Math.max(0.25, Math.min(4.5, baseScale * this.zoomFactor));
  }

  async goToPage(pageNumber, { force = false } = {}) {
    if (!this.pdfDoc) return;

    const clamped = Math.min(Math.max(1, Math.floor(Number(pageNumber) || 1)), this.totalPages);
    if (!force && clamped === this.currentPage && this.canvas.width > 0) {
      return;
    }

    this.currentPage = clamped;
    this.onPageChange?.({ page: this.currentPage, totalPages: this.totalPages });

    const serial = ++this.renderSerial;
    this.cancelActiveTasks();

    const layoutKey = this.getLayoutKey();
    const cached = this.pageCache.get(clamped);

    if (cached && cached.key === layoutKey) {
      this.paintFromOffscreen(cached);
      this.evictDistantPages(clamped);
      this.scheduleAdjacentPrefetch(clamped, layoutKey, serial);
      return;
    }

    this.onRenderState?.({ rendering: true });

    try {
      const rendered = await this.renderPageToOffscreen(clamped, layoutKey, true);
      if (serial !== this.renderSerial) {
        this.releaseOffscreen(rendered?.canvas);
        return;
      }

      if (rendered) {
        this.pageCache.set(clamped, rendered);
        this.paintFromOffscreen(rendered);
      }

      this.onRenderState?.({ rendering: false });
      this.evictDistantPages(clamped);
      this.scheduleAdjacentPrefetch(clamped, layoutKey, serial);
    } catch (err) {
      if (err?.name === 'RenderingCancelledException') return;
      console.error('[LazyPdfReader] Erro ao renderizar página:', err);
      this.onRenderState?.({ rendering: false, error: 'Não foi possível renderizar esta página.' });
    }
  }

  async nextPage() {
    if (!this.pdfDoc || this.currentPage >= this.totalPages) return false;
    await this.goToPage(this.currentPage + 1);
    return true;
  }

  async prevPage() {
    if (!this.pdfDoc || this.currentPage <= 1) return false;
    await this.goToPage(this.currentPage - 1);
    return true;
  }

  async setFitMode(mode) {
    if (mode !== 'page' && mode !== 'width') return;
    this.fitMode = mode;
    this.zoomFactor = 1;
    this.clearCache();
    if (this.pdfDoc) {
      await this.goToPage(this.currentPage, { force: true });
    }
  }

  async setZoom(nextZoom) {
    const clamped = Math.max(0.75, Math.min(2.5, Number(nextZoom) || 1));
    this.zoomFactor = Math.round(clamped * 100) / 100;
    this.clearCache();
    if (this.pdfDoc) {
      await this.goToPage(this.currentPage, { force: true });
    }
    return this.zoomFactor;
  }

  async handleResize() {
    if (!this.pdfDoc) return;
    const key = this.getLayoutKey();
    const cached = this.pageCache.get(this.currentPage);
    if (cached && cached.key === key) return;
    this.clearCache();
    await this.goToPage(this.currentPage, { force: true });
  }

  paintFromOffscreen(entry) {
    this.canvas.width = entry.canvas.width;
    this.canvas.height = entry.canvas.height;
    this.canvas.style.width = `${entry.cssWidth}px`;
    this.canvas.style.height = `${entry.cssHeight}px`;

    this.ctx.save();
    this.ctx.fillStyle = '#ffffff';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.drawImage(entry.canvas, 0, 0);
    this.ctx.restore();
  }

  async renderPageToOffscreen(pageNumber, layoutKey, isPrimary = false) {
    if (!this.pdfDoc) return null;

    const page = await this.pdfDoc.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const cssScale = this.computeScale(baseViewport);
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);

    const cssViewport = page.getViewport({ scale: cssScale });
    const outputViewport = page.getViewport({ scale: cssScale * dpr });

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.max(1, Math.floor(outputViewport.width));
    offscreen.height = Math.max(1, Math.floor(outputViewport.height));
    const offCtx = offscreen.getContext('2d', { alpha: false });

    offCtx.fillStyle = '#ffffff';
    offCtx.fillRect(0, 0, offscreen.width, offscreen.height);

    const renderTask = page.render({
      canvasContext: offCtx,
      viewport: outputViewport,
      intent: 'display',
    });

    if (isPrimary) {
      this.activeRenderTask = renderTask;
    } else {
      this.prefetchTasks.add(renderTask);
    }

    try {
      await renderTask.promise;
    } finally {
      if (isPrimary && this.activeRenderTask === renderTask) {
        this.activeRenderTask = null;
      }
      this.prefetchTasks.delete(renderTask);
      // Libera recursos internos pesados da página após desenhar no bitmap
      try {
        page.cleanup();
      } catch {
        // ignora se já limpo
      }
    }

    return {
      canvas: offscreen,
      cssWidth: Math.round(cssViewport.width),
      cssHeight: Math.round(cssViewport.height),
      key: layoutKey,
    };
  }

  /**
   * Pré-carrega apenas as páginas imediatamente adjacentes (N+1 e N-1) durante tempo ocioso.
   */
  scheduleAdjacentPrefetch(centerPage, layoutKey, serial) {
    if (this.prefetchTimer) {
      window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }

    const targets = [centerPage + 1, centerPage - 1].filter(
      (p) => p >= 1 && p <= this.totalPages
    );

    if (targets.length === 0) return;

    this.prefetchTimer = window.setTimeout(async () => {
      for (const pageNum of targets) {
        if (serial !== this.renderSerial || !this.pdfDoc) return;
        const existing = this.pageCache.get(pageNum);
        if (existing && existing.key === layoutKey) continue;

        try {
          const entry = await this.renderPageToOffscreen(pageNum, layoutKey, false);
          if (serial !== this.renderSerial || !entry) {
            this.releaseOffscreen(entry?.canvas);
            return;
          }
          // Mantém apenas páginas no raio [currentPage - 1, currentPage + 1]
          if (Math.abs(pageNum - this.currentPage) <= 1) {
            const old = this.pageCache.get(pageNum);
            if (old) this.releaseOffscreen(old.canvas);
            this.pageCache.set(pageNum, entry);
          } else {
            this.releaseOffscreen(entry.canvas);
          }
        } catch (err) {
          if (err?.name !== 'RenderingCancelledException') {
            console.warn(`[LazyPdfReader] Prefetch pág ${pageNum} ignorado:`, err?.message || err);
          }
        }
      }
    }, 120);
  }

  /**
   * Mantém estritamente no máximo 3 páginas em memória (atual - 1, atual, atual + 1).
   */
  evictDistantPages(centerPage) {
    for (const [pageNum, entry] of this.pageCache.entries()) {
      if (Math.abs(pageNum - centerPage) > 1) {
        this.releaseOffscreen(entry.canvas);
        this.pageCache.delete(pageNum);
      }
    }
  }

  releaseOffscreen(canvas) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  clearCache() {
    for (const entry of this.pageCache.values()) {
      this.releaseOffscreen(entry.canvas);
    }
    this.pageCache.clear();
  }

  cancelActiveTasks() {
    if (this.prefetchTimer) {
      window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (this.activeRenderTask) {
      try {
        this.activeRenderTask.cancel();
      } catch {
        // ignora
      }
      this.activeRenderTask = null;
    }
    for (const task of this.prefetchTasks) {
      try {
        task.cancel();
      } catch {
        // ignora
      }
    }
    this.prefetchTasks.clear();
  }

  async destroyDocument() {
    this.renderSerial += 1;
    this.cancelActiveTasks();
    this.clearCache();

    if (this.pdfDoc) {
      try {
        await this.pdfDoc.destroy();
      } catch {
        // ignora
      }
      this.pdfDoc = null;
    }

    this.totalPages = 0;
    this.currentPage = 1;
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.canvas.style.width = '0px';
    this.canvas.style.height = '0px';
  }
}
