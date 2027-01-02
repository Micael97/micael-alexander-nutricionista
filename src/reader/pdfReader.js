/**
 * Motor de renderização PDF.js com Lazy Loading (página atual + adjacentes),
 * camada de texto selecionável alinhada ao canvas, destaque visual de grifos
 * e extração de texto sob demanda para o Modo Refluxo.
 *
 * Usa PDF.js v4 via ES Modules CDN (100% compatível com GitHub Pages sem bundler).
 */

import {
  extractReflowBlocks,
  findHighlightSpan,
  findAllSearchMatches,
} from './reflowExtractor.js';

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

function scoreCoverCanvas(canvas) {
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const { width, height } = canvas;
    if (!width || !height) return { score: 0, nonWhite: 0, colorful: 0 };
    const data = ctx.getImageData(0, 0, width, height).data;
    const totalPixels = Math.max(1, width * height);
    let nonWhite = 0;
    let colorful = 0;

    // Amostra a cada 2 pixels para ser instantâneo mesmo no celular
    let sampled = 0;
    for (let i = 0; i < data.length; i += 8) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      sampled += 1;
      if (r < 242 || g < 242 || b < 242) {
        nonWhite += 1;
      }
      const maxCh = Math.max(r, g, b);
      const minCh = Math.min(r, g, b);
      if (maxCh - minCh > 22) {
        colorful += 1;
      }
    }

    const denom = Math.max(1, sampled || totalPixels);
    const nonWhiteRatio = nonWhite / denom;
    const colorfulRatio = colorful / denom;
    const score = colorfulRatio * 3.2 + Math.min(nonWhiteRatio, 0.88) * 1.4;
    return { score, nonWhite: nonWhiteRatio, colorful: colorfulRatio };
  } catch {
    return { score: 0, nonWhite: 0, colorful: 0 };
  }
}

async function renderPdfPageToCanvas(pdfDoc, pageNum, maxWidth) {
  const page = await pdfDoc.getPage(pageNum);
  try {
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(1.2, maxWidth / Math.max(1, baseViewport.width));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport, intent: 'display' }).promise;
    return canvas;
  } finally {
    try {
      page.cleanup();
    } catch {
      // ignora
    }
  }
}

/**
 * Localiza e captura a capa real do PDF analisando até a 10ª página quando a página 1
 * está em branco ou contém apenas texto simples (folha de rosto/ficha catalográfica).
 */
export async function extractBestCoverFromPdfDoc(pdfDoc, { maxWidth = 220, maxPagesToScan = 10 } = {}) {
  if (!pdfDoc) return '';
  const limit = Math.min(Math.max(1, Number(maxPagesToScan) || 10), pdfDoc.numPages || 1);

  let bestPage = 1;
  let bestScore = -1;

  try {
    for (let p = 1; p <= limit; p += 1) {
      const probeCanvas = await renderPdfPageToCanvas(pdfDoc, p, 110);
      const metrics = scoreCoverCanvas(probeCanvas);
      probeCanvas.width = 0;
      probeCanvas.height = 0;

      // Leve preferência para a página 1 quando já tem aparência clara de capa ilustrada
      const adjustedScore = metrics.score + (p === 1 ? 0.14 : 0);
      if (adjustedScore > bestScore) {
        bestScore = adjustedScore;
        bestPage = p;
      }

      // Saída rápida: se a página 1 já é claramente uma capa ilustrada/colorida, não gasta bateria nas próximas
      if (p === 1 && (metrics.colorful >= 0.12 || metrics.nonWhite >= 0.36)) {
        break;
      }

      // Se encontrou uma página super rica/ilustrada nas páginas 2..10, já é a capa do livro
      if (p > 1 && (metrics.colorful >= 0.22 || metrics.nonWhite >= 0.55)) {
        break;
      }
    }

    const finalCanvas = await renderPdfPageToCanvas(pdfDoc, bestPage, maxWidth);
    const dataUrl = finalCanvas.toDataURL('image/jpeg', 0.8);
    finalCanvas.width = 0;
    finalCanvas.height = 0;
    return dataUrl;
  } catch {
    return '';
  }
}

export class LazyPdfReader {
  /**
   * @param {{
   *   canvas: HTMLCanvasElement,
   *   textLayerEl?: HTMLElement | null,
   *   stageEl: HTMLElement,
   *   onPageChange?: (info: { page: number, totalPages: number }) => void,
   *   onPageRendered?: (info: { page: number, totalPages: number }) => void,
   *   onRenderState?: (state: { rendering: boolean, error?: string }) => void,
   * }} options
   */
  constructor({ canvas, textLayerEl = null, stageEl, onPageChange, onPageRendered, onRenderState }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.textLayerEl = textLayerEl;
    this.stageEl = stageEl;
    this.onPageChange = onPageChange;
    this.onPageRendered = onPageRendered;
    this.onRenderState = onRenderState;

    this.pdfDoc = null;
    this.pdfjsLib = null;
    this.totalPages = 0;
    this.currentPage = 1;
    this.fitMode = 'page'; // 'page' | 'width'
    this.zoomFactor = 1;

    /** @type {Map<number, { canvas: HTMLCanvasElement, cssWidth: number, cssHeight: number, cssViewport: any, key: string }>} */
    this.pageCache = new Map();
    /** @type {Map<number, any>} */
    this.textCache = new Map();
    /** @type {Map<number, string>} */
    this.searchTextCache = new Map();
    this.activeSearchQuery = '';
    this.currentHighlights = [];
    this.renderedTextSpans = [];

    this.measureCanvas = document.createElement('canvas');
    this.measureCtx = this.measureCanvas.getContext('2d');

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

    this.pdfjsLib = await getPdfJs();
    const loadingTask = this.pdfjsLib.getDocument({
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

  /**
   * Gera miniatura leve (JPEG ~15KB) da capa do PDF para exibir na Biblioteca.
   * Se a página 1 não parecer capa (em branco, folha de rosto simples ou só texto),
   * verifica automaticamente até a 10ª página para localizar a capa real do livro.
   */
  async captureCoverDataUrl(maxWidth = 220, maxPagesToScan = 10) {
    if (!this.pdfDoc) return '';
    return extractBestCoverFromPdfDoc(this.pdfDoc, { maxWidth, maxPagesToScan });
  }

  /**
   * Retorna o TextContent de uma página sob demanda (com cache limitado às páginas adjacentes).
   */
  async getPageTextContent(pageNumber = this.currentPage) {
    if (!this.pdfDoc) return { items: [] };
    const safePage = Math.min(Math.max(1, Math.floor(Number(pageNumber) || 1)), this.totalPages);
    if (this.textCache.has(safePage)) {
      return this.textCache.get(safePage);
    }

    const page = await this.pdfDoc.getPage(safePage);
    const textContent = await page.getTextContent({ includeMarkedContent: false });
    this.textCache.set(safePage, textContent);
    this.evictDistantText(this.currentPage);
    return textContent;
  }

  getAvailableBox() {
    const rect = this.stageEl.getBoundingClientRect();
    const isDesktop = rect.width >= 760;
    const padX = isDesktop ? (this.fitMode === 'page' ? 116 : 32) : 10;
    const padY = isDesktop ? 22 : 10;
    return {
      availW: Math.max(220, Math.floor(rect.width - padX)),
      availH: Math.max(220, Math.floor(rect.height - padY)),
    };
  }

  getLayoutKey() {
    const { availW, availH } = this.getAvailableBox();
    const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR).toFixed(2);
    return `${this.fitMode}:${this.zoomFactor.toFixed(2)}:${availW}x${availH}@${dpr}`;
  }

  computeScale(baseViewport) {
    const { availW, availH } = this.getAvailableBox();
    const scaleX = availW / Math.max(1, baseViewport.width);
    const scaleY = availH / Math.max(1, baseViewport.height);

    const baseScale = this.fitMode === 'width' ? scaleX : Math.min(scaleX, scaleY);
    return Math.max(0.2, Math.min(4.5, baseScale * this.zoomFactor));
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
      await this.renderTextLayerForEntry(clamped, cached, serial);
      if (serial !== this.renderSerial) return;
      this.evictDistantPages(clamped);
      this.evictDistantText(clamped);
      this.onPageRendered?.({ page: clamped, totalPages: this.totalPages });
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
        await this.renderTextLayerForEntry(clamped, rendered, serial);
      }

      if (serial !== this.renderSerial) return;
      this.onRenderState?.({ rendering: false });
      this.evictDistantPages(clamped);
      this.evictDistantText(clamped);
      this.onPageRendered?.({ page: clamped, totalPages: this.totalPages });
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

    if (this.canvas.parentElement) {
      this.canvas.parentElement.style.width = `${entry.cssWidth}px`;
      this.canvas.parentElement.style.height = `${entry.cssHeight}px`;
    }

    this.ctx.save();
    this.ctx.fillStyle = '#ffffff';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.drawImage(entry.canvas, 0, 0);
    this.ctx.restore();
  }

  /**
   * Renderiza a camada de texto transparente selecionável alinhada ao canvas da página atual.
   */
  async renderTextLayerForEntry(pageNumber, entry, serial) {
    if (!this.textLayerEl || !this.pdfjsLib) return;

    this.textLayerEl.innerHTML = '';
    this.textLayerEl.style.width = `${entry.cssWidth}px`;
    this.textLayerEl.style.height = `${entry.cssHeight}px`;
    this.renderedTextSpans = [];

    let textContent;
    try {
      textContent = await this.getPageTextContent(pageNumber);
    } catch (err) {
      console.warn('[LazyPdfReader] TextLayer indisponível nesta página:', err?.message || err);
      return;
    }

    if (serial !== this.renderSerial) return;

    const Util = this.pdfjsLib.Util;
    const viewport = entry.cssViewport;
    const styles = textContent.styles || {};
    const frag = document.createDocumentFragment();
    const spanRecords = [];
    let prevGeom = null;

    for (const item of textContent.items || []) {
      if (!item || typeof item.str !== 'string' || item.str.length === 0) continue;

      const tx = Util.transform(viewport.transform, item.transform);
      const angle = Math.atan2(tx[1], tx[0]);
      const fontHeight = Math.hypot(tx[2], tx[3]);
      if (fontHeight < 2) continue;

      const styleInfo = styles[item.fontName];
      const fontFamily = styleInfo?.fontFamily || 'sans-serif';

      const top = tx[5] - fontHeight * 0.88;
      const left = tx[4];
      const targetWidth = (item.width || 0) * viewport.scale;

      // Insere separador de espaço real entre spans separados por quebra de linha ou espaçamento horizontal
      // para evitar palavras coladas ("alimentaradquiridos", "umaforte", etc.) na seleção de texto.
      if (prevGeom) {
        const lineChanged = Math.abs(top - prevGeom.top) > Math.max(3, fontHeight * 0.42);
        const horizontalGap = left - prevGeom.right;
        const hasWordGap = horizontalGap > fontHeight * 0.12;
        const prevEndsWithSpace = /\s$/.test(prevGeom.str);
        const curStartsWithSpace = /^\s/.test(item.str);
        const prevEndsWithHyphen = /[a-zA-Záàâãéêíóôõúç]-$/.test(prevGeom.str);

        if (!prevEndsWithSpace && !curStartsWithSpace && (lineChanged || hasWordGap || prevGeom.hasEOL)) {
          if (!(lineChanged && prevEndsWithHyphen)) {
            frag.appendChild(document.createTextNode(' '));
          }
        }
      }

      const span = document.createElement('span');
      span.className = 'pdf-text-span';
      span.textContent = item.str;
      span.dataset.top = top.toFixed(1);
      span.dataset.left = left.toFixed(1);
      span.dataset.right = (left + targetWidth).toFixed(1);
      span.dataset.fh = fontHeight.toFixed(1);
      if (item.hasEOL) span.dataset.eol = '1';

      span.style.left = `${left}px`;
      span.style.top = `${top}px`;
      span.style.fontSize = `${fontHeight}px`;
      span.style.fontFamily = fontFamily;

      // Calibra largura horizontal para que a seleção acompanhe os glifos reais do PDF
      const transforms = [];
      if (Math.abs(angle) > 0.001) {
        transforms.push(`rotate(${angle}rad)`);
      }

      if (targetWidth > 0 && this.measureCtx) {
        this.measureCtx.font = `${fontHeight}px ${fontFamily}`;
        const measured = this.measureCtx.measureText(item.str).width;
        if (measured > 0) {
          const scaleX = Math.max(0.4, Math.min(2.6, targetWidth / measured));
          transforms.push(`scaleX(${scaleX.toFixed(4)})`);
        }
      }

      if (transforms.length > 0) {
        span.style.transform = transforms.join(' ');
      }

      frag.appendChild(span);
      spanRecords.push({
        span,
        rawText: item.str,
        top,
        left,
        right: left + targetWidth,
        fh: fontHeight,
        hasEOL: Boolean(item.hasEOL),
      });
      prevGeom = {
        top,
        left,
        right: left + targetWidth,
        str: item.str,
        hasEOL: Boolean(item.hasEOL),
      };
    }

    this.textLayerEl.appendChild(frag);
    this.renderedTextSpans = spanRecords;
    this.applyHighlightsToTextLayer(this.currentHighlights);
  }

  setSearchQuery(query = '') {
    const clean = String(query || '').trim();
    this.activeSearchQuery = clean.length >= 2 ? clean : '';
    this.applyHighlightsToTextLayer(this.currentHighlights);
  }

  /**
   * Pesquisa palavras ou frases em todas as páginas do PDF aberto atualmente,
   * processando em lotes leves para não travar a interface em livros extensos.
   * Dispara `onFirstHit(hit)` assim que a primeira ocorrência é encontrada para salto imediato de página.
   */
  async searchInDocument(query, { signal, onProgress, onFirstHit, maxHits = 300 } = {}) {
    const cleanQuery = String(query || '').trim();
    if (!this.pdfDoc || cleanQuery.length < 2) {
      return { totalMatches: 0, pagesWithMatches: 0, hits: [], truncated: false };
    }

    const total = this.totalPages || this.pdfDoc.numPages || 0;
    const hits = [];
    let pagesWithMatches = 0;
    let truncated = false;
    let firstHitNotified = false;
    const BATCH_SIZE = 6;

    for (let pageNum = 1; pageNum <= total; pageNum += 1) {
      if (signal?.aborted) {
        return { totalMatches: hits.length, pagesWithMatches, hits, truncated, aborted: true };
      }

      let pageText = this.searchTextCache.get(pageNum);
      if (pageText === undefined) {
        try {
          const page = await this.pdfDoc.getPage(pageNum);
          const tc = await page.getTextContent({ includeMarkedContent: false });
          pageText = extractReflowBlocks(tc).fullText || '';
          try {
            page.cleanup();
          } catch {
            // ignora
          }
          this.searchTextCache.set(pageNum, pageText);
        } catch {
          pageText = '';
        }
      }

      if (pageText) {
        const matches = findAllSearchMatches(pageText, cleanQuery);
        if (matches.length > 0) {
          pagesWithMatches += 1;
          for (let idx = 0; idx < matches.length; idx += 1) {
            if (hits.length >= maxHits) {
              truncated = true;
              break;
            }
            const m = matches[idx];
            const ctxStart = Math.max(0, m.start - 52);
            const ctxEnd = Math.min(pageText.length, m.end + 68);
            const snippetBefore = (ctxStart > 0 ? '…' : '') + pageText.slice(ctxStart, m.start).replace(/\s+/g, ' ');
            const matchText = pageText.slice(m.start, m.end).replace(/\s+/g, ' ');
            const snippetAfter = pageText.slice(m.end, ctxEnd).replace(/\s+/g, ' ') + (ctxEnd < pageText.length ? '…' : '');
            const hitObj = {
              pageNumber: pageNum,
              matchIndexOnPage: idx,
              snippetBefore,
              matchText,
              snippetAfter,
            };
            hits.push(hitObj);

            if (!firstHitNotified) {
              firstHitNotified = true;
              onFirstHit?.(hitObj);
            }
          }
        }
      }

      if (truncated) break;

      if (pageNum % BATCH_SIZE === 0 || pageNum === total) {
        onProgress?.({ currentPage: pageNum, totalPages: total, found: hits.length });
        await new Promise((r) => window.setTimeout(r, 0));
      }
    }

    return { totalMatches: hits.length, pagesWithMatches, hits, truncated };
  }

  /**
   * Pinta os grifos salvos e eventuais resultados da busca ativa diretamente sobre a camada de texto do PDF.
   */
  applyHighlightsToTextLayer(pageHighlights = []) {
    this.currentHighlights = Array.isArray(pageHighlights) ? pageHighlights : [];
    if (!this.textLayerEl || this.renderedTextSpans.length === 0) return;

    // Restaura texto puro antes de reaplicar marcas
    for (const rec of this.renderedTextSpans) {
      if (rec.span.firstChild?.nodeType !== Node.TEXT_NODE || rec.span.childNodes.length > 1) {
        rec.span.textContent = rec.rawText;
      }
    }

    const hasSearch = this.activeSearchQuery.length >= 2;
    if (this.currentHighlights.length === 0 && !hasSearch) return;

    // Constrói índice contínuo de caracteres usando a MESMA geometria de espaço da seleção
    let joined = '';
    const segments = [];
    for (let i = 0; i < this.renderedTextSpans.length; i++) {
      const rec = this.renderedTextSpans[i];
      const prev = this.renderedTextSpans[i - 1];
      if (prev && joined.length > 0 && !joined.endsWith(' ') && !rec.rawText.startsWith(' ')) {
        const lineChanged = Math.abs((rec.top || 0) - (prev.top || 0)) > Math.max(3, (rec.fh || 12) * 0.42);
        const horizontalGap = (rec.left || 0) - (prev.right || 0);
        const hasWordGap = horizontalGap > (rec.fh || 12) * 0.12;
        if (lineChanged || hasWordGap || prev.hasEOL) {
          joined += ' ';
        }
      }
      const start = joined.length;
      joined += rec.rawText;
      const end = joined.length;
      segments.push({ rec, start, end });
    }

    // Mapeia marcas por span
    /** @type {Map<HTMLElement, Array<{ localStart: number, localEnd: number, kind: 'highlight' | 'search', hl?: any }>>} */
    const spanMarks = new Map();

    const addRangeToSpans = (found, meta) => {
      for (const seg of segments) {
        if (seg.end <= found.start || seg.start >= found.end) continue;
        const localStart = Math.max(0, found.start - seg.start);
        const localEnd = Math.min(seg.rec.rawText.length, found.end - seg.start);
        if (localEnd <= localStart) continue;

        if (!spanMarks.has(seg.rec.span)) {
          spanMarks.set(seg.rec.span, []);
        }
        spanMarks.get(seg.rec.span).push({ localStart, localEnd, ...meta });
      }
    };

    if (hasSearch) {
      const searchHits = findAllSearchMatches(joined, this.activeSearchQuery);
      for (const hit of searchHits) {
        addRangeToSpans(hit, { kind: 'search' });
      }
    }

    for (const hl of this.currentHighlights) {
      const found = findHighlightSpan(joined, hl);
      if (!found) continue;
      addRangeToSpans(found, { kind: 'highlight', hl });
    }

    // Aplica <mark> em cada span afetado
    for (const [span, marks] of spanMarks.entries()) {
      const raw = span.textContent || '';
      marks.sort((a, b) => a.localStart - b.localStart || (a.kind === 'search' ? -1 : 1));

      const frag = document.createDocumentFragment();
      let cursor = 0;
      for (const m of marks) {
        if (m.localStart < cursor) continue;
        if (m.localStart > cursor) {
          frag.appendChild(document.createTextNode(raw.slice(cursor, m.localStart)));
        }
        const markEl = document.createElement('mark');
        if (m.kind === 'search') {
          markEl.className = 'pdf-search-mark';
        } else {
          const color = m.hl.color || 'yellow';
          const hasNote = Boolean(m.hl.note && m.hl.note.trim());
          markEl.className = `pdf-hl-mark pdf-hl-mark--${color}${hasNote ? ' pdf-hl-mark--has-note' : ''}`;
          markEl.dataset.highlightId = m.hl.id;
          markEl.title = hasNote ? 'Clique para ver/editar nota vinculada' : 'Clique para editar grifo';
        }
        markEl.textContent = raw.slice(m.localStart, m.localEnd);
        frag.appendChild(markEl);
        cursor = m.localEnd;
      }

      if (cursor < raw.length) {
        frag.appendChild(document.createTextNode(raw.slice(cursor)));
      }

      span.textContent = '';
      span.appendChild(frag);
    }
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
      cssWidth: Math.max(1, Math.floor(cssViewport.width)),
      cssHeight: Math.max(1, Math.floor(cssViewport.height)),
      cssViewport,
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

  evictDistantText(centerPage) {
    for (const pageNum of this.textCache.keys()) {
      if (Math.abs(pageNum - centerPage) > 1) {
        this.textCache.delete(pageNum);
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
    this.textCache.clear();
    this.searchTextCache.clear();
    this.activeSearchQuery = '';
    this.renderedTextSpans = [];
    if (this.textLayerEl) {
      this.textLayerEl.innerHTML = '';
    }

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
