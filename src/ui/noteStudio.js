/**
 * Studio de Notas estilo Samsung Notes + Suporte a Caneta S-Pen (Tablet)
 *
 * Recursos:
 * - Edição rica de texto (título, tamanho da fonte, Negrito/Itálico/Sublinhado/Tachado,
 *   cor da fonte, marca-texto, checklist interativo, listas com marcadores/numeradas,
 *   alinhamento, desfazer/refazer, estilo de papel: liso/pautado/quadriculado, tela cheia, imprimir/PDF).
 * - Camada de escrita/desenho com suporte nativo à Caneta S-Pen / Stylus (PointerEvent):
 *   • Sensibilidade à pressão (e.pressure) com traços suaves em curvas quadráticas.
 *   • Detecção automática de caneta stylus (pointerType === 'pen'): encostar a S-Pen já escreve!
 *   • Modo "Só Caneta (rejeitar palma)" para apoiar a mão no tablet sem riscar a folha.
 *   • Caneta, Marca-texto translúcido, Borracha de traço, paleta de cores, espessura e Desfazer/Refazer.
 */

import { HIGHLIGHT_COLORS } from '../services/firebaseService.js';
import { buildHierarchicalFolderOptions } from './highlightModal.js';

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeRichHtml(rawHtml = '') {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(rawHtml || '');
  const blocked = tpl.content.querySelectorAll('script, style, iframe, object, embed, link, meta');
  blocked.forEach((el) => el.remove());

  const all = tpl.content.querySelectorAll('*');
  all.forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || val.startsWith('javascript:')) {
        el.removeAttribute(attr.name);
      }
    }
    if (el.tagName === 'IMG') {
      const src = (el.getAttribute('src') || '').trim();
      if (!/^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(src)) {
        el.remove();
      }
    }
  });
  return tpl.innerHTML;
}

function compressImageFileToDataUrl(file, maxWidth = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    if (!file || !String(file.type || '').startsWith('image/')) {
      reject(new Error('Selecione um arquivo de imagem válido (JPG, PNG ou WebP).'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem selecionada.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Formato de imagem não suportado pelo navegador.'));
      img.onload = () => {
        try {
          const origW = img.naturalWidth || img.width || 1;
          const origH = img.naturalHeight || img.height || 1;
          const scale = origW > maxWidth ? maxWidth / origW : 1;
          const targetW = Math.max(1, Math.round(origW * scale));
          const targetH = Math.max(1, Math.round(origH * scale));

          const off = document.createElement('canvas');
          off.width = targetW;
          off.height = targetH;
          const octx = off.getContext('2d', { alpha: false });
          octx.fillStyle = '#ffffff';
          octx.fillRect(0, 0, targetW, targetH);
          octx.drawImage(img, 0, 0, targetW, targetH);
          const dataUrl = off.toDataURL('image/jpeg', quality);
          off.width = 0;
          off.height = 0;
          resolve(dataUrl);
        } catch (err) {
          reject(err);
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function plainTextToHtml(text = '') {
  const clean = String(text || '').trim();
  if (!clean) return '<p><br></p>';
  return clean
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

const PEN_COLORS = [
  { id: '#1c2320', label: 'Preto' },
  { id: '#1e5644', label: 'Verde Nutrição' },
  { id: '#1d68c4', label: 'Azul' },
  { id: '#c63b3b', label: 'Vermelho' },
  { id: '#d9721f', label: 'Laranja' },
  { id: '#7d3eb8', label: 'Roxo' },
];

const TEXT_BG_COLORS = [
  { id: 'transparent', label: 'Sem destaque' },
  { id: '#fef08a', label: 'Amarelo' },
  { id: '#bbf7d0', label: 'Verde' },
  { id: '#bfdbfe', label: 'Azul' },
  { id: '#fbcfe8', label: 'Rosa' },
  { id: '#fed7aa', label: 'Laranja' },
];

/**
 * Abre o Studio de Notas estilo Samsung Notes + Fotos + S-Pen.
 */
export function openNoteStudioModal(
  modalRoot,
  {
    mode = 'create',
    note = null,
    richData = null,
    defaultNotebookId = '',
    notebooks = [],
    onSave,
    onDelete,
    onCreateNotebook,
  }
) {
  const isEdit = mode === 'edit' && Boolean(note);
  const notebookList = Array.isArray(notebooks) ? [...notebooks] : [];
  const validNoteColors = new Set(HIGHLIGHT_COLORS.map((c) => c.id));

  let selectedNotebookId = (isEdit ? note.notebookId : defaultNotebookId) || '';
  const folderColor = notebookList.find((n) => n.id === selectedNotebookId)?.color;
  let selectedColor =
    (isEdit ? note.color : '') || (folderColor && validNoteColors.has(folderColor) ? folderColor : 'green');
  let paperStyle = richData?.paperStyle || 'ruled'; // 'plain' | 'ruled' | 'grid'
  let activeTool = 'text'; // 'text' | 'pen' | 'highlighter' | 'eraser'
  let penColor = '#1c2320';
  let penSize = 3;
  let palmRejection = false; // quando true, ignora 'touch' e aceita 'pen' e 'mouse'
  let isFullscreen = false;
  let fontSizePx = 16;
  let saving = false;
  let confirmingDelete = false;

  // Traços normalizados (coordenadas 0..1 relativas ao canvas para manter proporção entre tablet e PC)
  let strokes = Array.isArray(richData?.inkStrokes) ? JSON.parse(JSON.stringify(richData.inkStrokes)) : [];
  let redoStrokes = [];
  let activeStroke = null;
  let activePointerId = null;

  const initialTitle = isEdit ? note.selectedText || '' : '';
  const initialHtml = richData?.htmlContent
    ? sanitizeRichHtml(richData.htmlContent)
    : plainTextToHtml(isEdit ? note.note || '' : '');

  const buildNotebookOptions = () =>
    buildHierarchicalFolderOptions(notebookList, selectedNotebookId, {
      emptyLabel: 'Sem pasta (solta)',
    });

  modalRoot.innerHTML = `
    <div class="note-studio-backdrop" id="note-studio-backdrop" role="dialog" aria-modal="true" aria-label="Editor de Notas estilo Samsung Notes">
      <div class="note-studio" id="note-studio">
        <!-- Barra Superior do Studio -->
        <header class="note-studio__header">
          <div class="note-studio__header-left">
            <button type="button" class="btn btn--ghost btn--sm" id="btn-studio-back" title="Voltar ao Caderno">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5"/><path d="M12 19l-7-7 7-7"/></svg>
              <span>Voltar</span>
            </button>
            <select id="studio-notebook-select" class="note-studio__nb-select" aria-label="Pasta da nota">
              ${buildNotebookOptions()}
            </select>
            ${
              onCreateNotebook
                ? `<button type="button" class="btn btn--ghost btn--sm" id="btn-studio-quick-nb" title="Criar nova pasta">+ Pasta</button>`
                : ''
            }
          </div>

          <div class="note-studio__header-right">
            <div class="note-studio__color-dots" role="group" aria-label="Cor da nota">
              ${HIGHLIGHT_COLORS.map(
                (c) => `
                  <button
                    type="button"
                    class="studio-card-color ${c.id === selectedColor ? 'is-active' : ''}"
                    data-studio-card-color="${c.id}"
                    title="Cor da nota: ${escapeHtml(c.label)}"
                    aria-label="Cor ${escapeHtml(c.label)}"
                  ><span class="color-dot color-dot--${c.id}"></span></button>
                `
              ).join('')}
            </div>

            <button type="button" class="icon-btn" id="btn-studio-fullscreen" title="Tela cheia" aria-label="Alternar tela cheia">
              <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
            </button>
            <button type="button" class="icon-btn" id="btn-studio-print" title="Imprimir ou Salvar em PDF" aria-label="Imprimir nota">
              <svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
            </button>
            ${
              isEdit && onDelete
                ? `<button type="button" class="btn btn--danger-ghost btn--sm" id="btn-studio-delete">Excluir</button>`
                : ''
            }
            <button type="button" class="btn btn--primary btn--sm" id="btn-studio-save">
              Salvar nota
            </button>
          </div>
        </header>

        <!-- Barra de Ferramentas estilo Samsung Notes (Modo Texto + Fotos + Caneta S-Pen) -->
        <div class="note-studio__toolbar" id="note-studio-toolbar">
          <div class="studio-mode-group" role="group" aria-label="Modo de entrada">
            <button type="button" class="studio-tool-btn is-active" data-studio-tool="text" title="Modo Teclado e Formatação">
              <span>⌨️</span><span>Texto</span>
            </button>
            <button type="button" class="studio-tool-btn" data-studio-tool="pen" title="Caneta S-Pen / Escrita à mão (sensível à pressão)">
              <span>✏️</span><span>Caneta S-Pen</span>
            </button>
            <button type="button" class="studio-tool-btn" data-studio-tool="highlighter" title="Marca-texto à mão livre">
              <span>🖍️</span><span>Marcador</span>
            </button>
            <button type="button" class="studio-tool-btn" data-studio-tool="eraser" title="Borracha de tinta">
              <span>🧹</span><span>Borracha</span>
            </button>
            <label class="studio-tool-btn studio-tool-btn--photo" for="input-studio-photo" title="Adicionar foto da galeria ou câmera na nota">
              <span>📷</span><span>Foto</span>
              <input type="file" id="input-studio-photo" accept="image/*" multiple class="sr-only" />
            </label>
          </div>

          <span class="studio-toolbar-sep" aria-hidden="true"></span>

          <!-- Ferramentas de Formatação Rica (Modo Texto) -->
          <div class="studio-format-group" id="studio-text-tools">
            <select id="studio-font-size" class="studio-mini-select" aria-label="Tamanho da fonte" title="Tamanho da fonte">
              ${[12, 14, 16, 18, 20, 24, 28, 32]
                .map((sz) => `<option value="${sz}" ${sz === fontSizePx ? 'selected' : ''}>${sz}px</option>`)
                .join('')}
            </select>

            <button type="button" class="studio-fmt-btn" data-fmt-cmd="bold" title="Negrito"><strong>B</strong></button>
            <button type="button" class="studio-fmt-btn" data-fmt-cmd="italic" title="Itálico"><em>I</em></button>
            <button type="button" class="studio-fmt-btn" data-fmt-cmd="underline" title="Sublinhado"><u>U</u></button>
            <button type="button" class="studio-fmt-btn" data-fmt-cmd="strikeThrough" title="Tachado"><s>S</s></button>

            <span class="studio-toolbar-sep" aria-hidden="true"></span>

            <button type="button" class="studio-fmt-btn" id="btn-fmt-checklist" title="Inserir lista de tarefas (Checklist)">☑</button>
            <button type="button" class="studio-fmt-btn" data-fmt-cmd="insertUnorderedList" title="Lista com marcadores">•≡</button>
            <button type="button" class="studio-fmt-btn" data-fmt-cmd="insertOrderedList" title="Lista numerada">1.</button>

            <span class="studio-toolbar-sep" aria-hidden="true"></span>

            <button type="button" class="studio-fmt-btn" data-fmt-cmd="justifyLeft" title="Alinhar à esquerda">⯇</button>
            <button type="button" class="studio-fmt-btn" data-fmt-cmd="justifyCenter" title="Centralizar">≡</button>
            <button type="button" class="studio-fmt-btn" data-fmt-cmd="justifyRight" title="Alinhar à direita">⯈</button>

            <span class="studio-toolbar-sep" aria-hidden="true"></span>

            <div class="studio-palette" title="Cor do texto">
              <span class="studio-palette__lbl">A</span>
              ${PEN_COLORS.map(
                (c) =>
                  `<button type="button" class="studio-swatch" data-text-color="${c.id}" style="background:${c.id};" title="Cor do texto: ${c.label}" aria-label="Cor do texto ${c.label}"></button>`
              ).join('')}
            </div>

            <div class="studio-palette" title="Cor de fundo do texto">
              <span class="studio-palette__lbl">🖍</span>
              ${TEXT_BG_COLORS.map(
                (c) =>
                  `<button type="button" class="studio-swatch ${c.id === 'transparent' ? 'studio-swatch--none' : ''}" data-text-bg="${c.id}" style="background:${c.id};" title="Destaque: ${c.label}" aria-label="Destaque ${c.label}"></button>`
              ).join('')}
            </div>

            <span class="studio-toolbar-sep" aria-hidden="true"></span>

            <button type="button" class="studio-fmt-btn" data-fmt-cmd="undo" title="Desfazer texto">↶</button>
            <button type="button" class="studio-fmt-btn" data-fmt-cmd="redo" title="Refazer texto">↷</button>
          </div>

          <!-- Ferramentas da Caneta S-Pen / Marca-texto / Borracha -->
          <div class="studio-format-group is-hidden" id="studio-pen-tools">
            <div class="studio-palette" title="Cor da caneta S-Pen">
              ${PEN_COLORS.map(
                (c) =>
                  `<button type="button" class="studio-swatch ${c.id === penColor ? 'is-active' : ''}" data-pen-color="${c.id}" style="background:${c.id};" title="Cor da caneta: ${c.label}" aria-label="Cor ${c.label}"></button>`
              ).join('')}
            </div>

            <label class="studio-size-slider" title="Espessura do traço">
              <span>Traço</span>
              <input type="range" id="studio-pen-size" min="1" max="16" value="${penSize}" />
              <span id="studio-pen-size-val">${penSize}px</span>
            </label>

            <label class="studio-palm-toggle" title="Quando ativado, ignora toque com dedo/palma da mão e aceita apenas Caneta S-Pen ou Mouse">
              <input type="checkbox" id="chk-palm-rejection" ${palmRejection ? 'checked' : ''} />
              <span>Só Caneta (rejeitar palma)</span>
            </label>

            <button type="button" class="studio-fmt-btn" id="btn-ink-undo" title="Desfazer último traço">↶ Traço</button>
            <button type="button" class="studio-fmt-btn" id="btn-ink-redo" title="Refazer traço">↷</button>
            <button type="button" class="studio-fmt-btn studio-fmt-btn--danger" id="btn-ink-clear" title="Limpar escrita à mão">Limpar tinta</button>
          </div>

          <!-- Estilo de Papel -->
          <div class="studio-paper-group">
            <select id="studio-paper-style" class="studio-mini-select" aria-label="Estilo da folha" title="Estilo da folha">
              <option value="ruled" ${paperStyle === 'ruled' ? 'selected' : ''}>Papel pautado</option>
              <option value="grid" ${paperStyle === 'grid' ? 'selected' : ''}>Quadriculado</option>
              <option value="plain" ${paperStyle === 'plain' ? 'selected' : ''}>Folha lisa</option>
            </select>
          </div>
        </div>

        <!-- Criador rápido de pasta dentro do Studio -->
        <div class="studio-quick-nb-bar is-hidden" id="studio-quick-nb-bar">
          <input type="text" id="input-studio-quick-nb" class="form-control" maxlength="100" placeholder="Nome da nova pasta (ex.: Dietoterapia)..." />
          <button type="button" class="btn btn--primary btn--sm" id="btn-studio-confirm-nb">Criar pasta</button>
          <button type="button" class="btn btn--ghost btn--sm" id="btn-studio-cancel-nb">Cancelar</button>
        </div>

        <!-- Folha de Estudo (Texto Rico + Camada S-Pen Integrada) -->
        <div class="note-studio__workspace" id="note-studio-workspace">
          <div class="note-sheet note-sheet--${escapeHtml(paperStyle)} note-sheet--accent-${escapeHtml(selectedColor)}" id="note-sheet">
            <input
              type="text"
              id="studio-note-title"
              class="note-sheet__title"
              maxlength="500"
              placeholder="Título da nota (ex.: Protocolo Nutricional na DRC)..."
              value="${escapeHtml(initialTitle)}"
            />

            <div class="note-sheet__status-bar">
              <span id="studio-stylus-status">Dica: no tablet, basta encostar a Caneta S-Pen na folha para escrever à mão.</span>
              <span id="studio-ink-count" class="stage-tag">${strokes.length} ${strokes.length === 1 ? 'traço' : 'traços'}</span>
            </div>

            <div class="note-sheet__body-wrap" id="note-sheet-body-wrap">
              <div
                id="studio-editor"
                class="note-sheet__editor"
                contenteditable="true"
                spellcheck="true"
                data-placeholder="Comece a digitar seu resumo, checklist clínico ou alterne para Caneta S-Pen para escrever à mão no tablet..."
                style="font-size: ${fontSizePx}px;"
              >${initialHtml}</div>
              <canvas id="studio-ink-canvas" class="note-sheet__canvas" aria-label="Camada de escrita S-Pen"></canvas>
            </div>
          </div>
        </div>

        <div id="studio-error-bar" class="alert-box alert-box--danger is-hidden" style="margin: 0 14px 10px;" role="alert"></div>
      </div>
    </div>
  `;

  const studioEl = modalRoot.querySelector('#note-studio');
  const titleInput = modalRoot.querySelector('#studio-note-title');
  const nbSelect = modalRoot.querySelector('#studio-notebook-select');
  const editorEl = modalRoot.querySelector('#studio-editor');
  const bodyWrap = modalRoot.querySelector('#note-sheet-body-wrap');
  const sheetEl = modalRoot.querySelector('#note-sheet');
  const canvas = modalRoot.querySelector('#studio-ink-canvas');
  const ctx = canvas.getContext('2d');
  const textToolsEl = modalRoot.querySelector('#studio-text-tools');
  const penToolsEl = modalRoot.querySelector('#studio-pen-tools');
  const penSizeInput = modalRoot.querySelector('#studio-pen-size');
  const penSizeVal = modalRoot.querySelector('#studio-pen-size-val');
  const chkPalm = modalRoot.querySelector('#chk-palm-rejection');
  const stylusStatus = modalRoot.querySelector('#studio-stylus-status');
  const inkCountEl = modalRoot.querySelector('#studio-ink-count');
  const paperSelect = modalRoot.querySelector('#studio-paper-style');
  const fontSizeSelect = modalRoot.querySelector('#studio-font-size');
  const saveBtn = modalRoot.querySelector('#btn-studio-save');
  const deleteBtn = modalRoot.querySelector('#btn-studio-delete');
  const errorBar = modalRoot.querySelector('#studio-error-bar');
  const quickNbBar = modalRoot.querySelector('#studio-quick-nb-bar');
  const quickNbInput = modalRoot.querySelector('#input-studio-quick-nb');

  let canvasLogicalW = 720;
  let canvasLogicalH = 560;
  let resizeObserver = null;

  const updateInkBadge = () => {
    if (!inkCountEl) return;
    inkCountEl.textContent = `${strokes.length} ${strokes.length === 1 ? 'traço' : 'traços'}`;
  };

  function resizeInkCanvas() {
    if (!bodyWrap || !canvas) return;
    const rect = bodyWrap.getBoundingClientRect();
    const w = Math.max(280, Math.floor(rect.width));
    const h = Math.max(460, Math.floor(Math.max(rect.height, editorEl.scrollHeight + 120)));
    if (w === canvasLogicalW && h === canvasLogicalH && canvas.width > 0) return;

    canvasLogicalW = w;
    canvasLogicalH = h;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    redrawAllStrokes();
  }

  function drawStrokeSegment(stroke) {
    if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) return;
    const dpr = canvas.width / Math.max(1, canvasLogicalW);
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (stroke.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
      ctx.globalAlpha = 1;
    } else if (stroke.tool === 'highlighter') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.strokeStyle = stroke.color || '#facc15';
      ctx.globalAlpha = 0.36;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = stroke.color || '#1c2320';
      ctx.globalAlpha = 1;
    }

    const baseWidth = Number(stroke.size) || 3;
    const pts = stroke.points;

    if (pts.length === 1) {
      const p0 = pts[0];
      const rad = Math.max(0.8, (baseWidth * (0.45 + (p0.p || 0.5) * 0.9)) / 2);
      ctx.beginPath();
      ctx.arc(p0.x * canvasLogicalW, p0.y * canvasLogicalH, rad, 0, Math.PI * 2);
      ctx.fillStyle = stroke.tool === 'eraser' ? 'rgba(0,0,0,1)' : stroke.color || '#1c2320';
      ctx.fill();
      ctx.restore();
      return;
    }

    // Traço suave sensível à pressão (curvas quadráticas)
    for (let i = 1; i < pts.length; i++) {
      const pPrev = pts[i - 1];
      const pCur = pts[i];
      const x1 = pPrev.x * canvasLogicalW;
      const y1 = pPrev.y * canvasLogicalH;
      const x2 = pCur.x * canvasLogicalW;
      const y2 = pCur.y * canvasLogicalH;
      const midX = (x1 + x2) / 2;
      const midY = (y1 + y2) / 2;
      const pressure = Math.max(0.15, Math.min(1, ((pPrev.p || 0.5) + (pCur.p || 0.5)) / 2));
      const mult = stroke.tool === 'highlighter' ? 4.2 : stroke.tool === 'eraser' ? 5.0 : 0.45 + pressure * 1.15;

      ctx.beginPath();
      ctx.lineWidth = Math.max(1, baseWidth * mult);
      ctx.moveTo(x1, y1);
      ctx.quadraticCurveTo(x1, y1, midX, midY);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    ctx.restore();
  }

  function redrawAllStrokes() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const s of strokes) {
      drawStrokeSegment(s);
    }
    if (activeStroke) {
      drawStrokeSegment(activeStroke);
    }
    updateInkBadge();
  }

  function setTool(nextTool) {
    activeTool = nextTool;
    const isInkMode = activeTool !== 'text';

    modalRoot.querySelectorAll('[data-studio-tool]').forEach((btn) => {
      const active = btn.getAttribute('data-studio-tool') === nextTool;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    textToolsEl.classList.toggle('is-hidden', isInkMode);
    penToolsEl.classList.toggle('is-hidden', !isInkMode);
    canvas.classList.toggle('is-drawing-active', isInkMode);
    sheetEl.classList.toggle('is-ink-mode', isInkMode);

    if (isInkMode) {
      resizeInkCanvas();
      stylusStatus.textContent =
        nextTool === 'eraser'
          ? 'Modo Borracha ativo — passe a caneta ou dedo sobre o traço para apagar.'
          : palmRejection
            ? 'Modo S-Pen ativo (rejeição de palma ligada): apoie a mão e escreva com a caneta.'
            : 'Modo Caneta ativo — suporte à pressão S-Pen, mouse ou toque.';
    } else {
      stylusStatus.textContent =
        'Modo Texto ativo — no tablet, encostar a Caneta S-Pen na folha ativa a escrita automaticamente.';
    }
  }

  // ---- Eventos PointerEvent para Tablet S-Pen / Stylus ----
  function getNormalizedPoint(e) {
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    // PointerEvent.pressure em S-Pen retorna 0.0..1.0; mouse geralmente retorna 0.5
    const p = e.pointerType === 'pen' ? Math.max(0.1, e.pressure || 0.5) : 0.55;
    return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)), p: Number(p.toFixed(3)) };
  }

  function startDrawingStroke(e) {
    // Rejeição de palma no tablet: se palmRejection ligado, ignora toque com dedo/palma
    if (palmRejection && e.pointerType === 'touch') {
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    // Auto-ativa Caneta S-Pen se encostar stylus mesmo estando no modo Texto!
    if (activeTool === 'text' && e.pointerType === 'pen') {
      setTool('pen');
    }
    if (activeTool === 'text') return;

    e.preventDefault();
    resizeInkCanvas();
    activePointerId = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // ignora
    }

    const strokeTool =
      e.pointerType === 'pen' && e.buttons === 32 ? 'eraser' : activeTool;

    activeStroke = {
      tool: strokeTool,
      color: strokeTool === 'highlighter' ? '#facc15' : penColor,
      size: penSize,
      points: [getNormalizedPoint(e)],
    };
    redoStrokes = [];
    drawStrokeSegment(activeStroke);
  }

  function moveDrawingStroke(e) {
    if (!activeStroke || e.pointerId !== activePointerId) return;
    if (palmRejection && e.pointerType === 'touch') return;
    e.preventDefault();

    const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [e];
    for (const ev of coalesced) {
      const pt = getNormalizedPoint(ev);
      const last = activeStroke.points[activeStroke.points.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 0.0018) {
        activeStroke.points.push(pt);
      }
    }
    redrawAllStrokes();
  }

  function endDrawingStroke(e) {
    if (!activeStroke || (e && e.pointerId !== activePointerId)) return;
    strokes.push(activeStroke);
    activeStroke = null;
    activePointerId = null;
    redrawAllStrokes();
  }

  canvas.addEventListener('pointerdown', startDrawingStroke);
  canvas.addEventListener('pointermove', moveDrawingStroke);
  canvas.addEventListener('pointerup', endDrawingStroke);
  canvas.addEventListener('pointercancel', endDrawingStroke);

  // Auto-detecção S-Pen quando a caneta toca a folha mesmo no modo Texto
  bodyWrap.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'pen' && activeTool === 'text') {
        setTool('pen');
        startDrawingStroke(e);
      }
    },
    true
  );

  // ---- Formatação Rica (Modo Texto) ----
  function runFormatCmd(cmd, value = null) {
    editorEl.focus();
    try {
      document.execCommand(cmd, false, value);
    } catch {
      // ignora
    }
  }

  modalRoot.querySelectorAll('[data-fmt-cmd]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      runFormatCmd(btn.getAttribute('data-fmt-cmd'));
    });
  });

  modalRoot.querySelectorAll('[data-text-color]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      runFormatCmd('foreColor', btn.getAttribute('data-text-color'));
    });
  });

  modalRoot.querySelectorAll('[data-text-bg]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      const col = btn.getAttribute('data-text-bg');
      runFormatCmd('hiliteColor', col === 'transparent' ? 'transparent' : col);
    });
  });

  fontSizeSelect?.addEventListener('change', (e) => {
    fontSizePx = Number(e.target.value) || 16;
    editorEl.style.fontSize = `${fontSizePx}px`;
    resizeInkCanvas();
  });

  // Checklist interativo (igual ao Samsung Notes)
  modalRoot.querySelector('#btn-fmt-checklist')?.addEventListener('mousedown', (e) => e.preventDefault());
  modalRoot.querySelector('#btn-fmt-checklist')?.addEventListener('click', () => {
    editorEl.focus();
    const html = `<div class="studio-check-item"><input type="checkbox" class="studio-check-box" /><span>Item da lista...</span></div><p><br></p>`;
    try {
      document.execCommand('insertHTML', false, html);
    } catch {
      editorEl.insertAdjacentHTML('beforeend', html);
    }
    resizeInkCanvas();
  });

  // Persistir atributo checked no HTML ao marcar checkboxes no editor
  editorEl.addEventListener('change', (e) => {
    if (e.target?.classList?.contains('studio-check-box')) {
      if (e.target.checked) {
        e.target.setAttribute('checked', 'checked');
        e.target.closest('.studio-check-item')?.classList.add('is-checked');
      } else {
        e.target.removeAttribute('checked');
        e.target.closest('.studio-check-item')?.classList.remove('is-checked');
      }
    }
  });

  editorEl.addEventListener('input', () => {
    window.requestAnimationFrame(resizeInkCanvas);
  });

  // ---- Controles da Barra S-Pen ----
  modalRoot.querySelectorAll('[data-studio-tool]').forEach((btn) => {
    btn.addEventListener('click', () => setTool(btn.getAttribute('data-studio-tool')));
  });

  modalRoot.querySelectorAll('[data-pen-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      penColor = btn.getAttribute('data-pen-color') || '#1c2320';
      modalRoot.querySelectorAll('[data-pen-color]').forEach((b) => {
        b.classList.toggle('is-active', b.getAttribute('data-pen-color') === penColor);
      });
    });
  });

  penSizeInput?.addEventListener('input', (e) => {
    penSize = Number(e.target.value) || 3;
    if (penSizeVal) penSizeVal.textContent = `${penSize}px`;
  });

  chkPalm?.addEventListener('change', (e) => {
    palmRejection = Boolean(e.target.checked);
    setTool(activeTool);
  });

  modalRoot.querySelector('#btn-ink-undo')?.addEventListener('click', () => {
    if (strokes.length === 0) return;
    redoStrokes.push(strokes.pop());
    redrawAllStrokes();
  });

  modalRoot.querySelector('#btn-ink-redo')?.addEventListener('click', () => {
    if (redoStrokes.length === 0) return;
    strokes.push(redoStrokes.pop());
    redrawAllStrokes();
  });

  modalRoot.querySelector('#btn-ink-clear')?.addEventListener('click', () => {
    if (strokes.length === 0) return;
    redoStrokes = [...strokes];
    strokes = [];
    redrawAllStrokes();
  });

  // ---- Fotos anexadas na nota (Galeria / Câmera / Colar imagem) ----
  const photoInput = modalRoot.querySelector('#input-studio-photo');

  function insertPhotoDataUrl(dataUrl, altLabel = 'Foto anexada na nota') {
    if (!dataUrl) return;
    if (activeTool !== 'text') {
      setTool('text');
    }
    const figHtml = `
      <figure class="studio-photo-block" contenteditable="false">
        <img src="${dataUrl}" alt="${escapeHtml(altLabel)}" />
        <button type="button" class="studio-photo-del" title="Remover foto" aria-label="Remover foto">×</button>
        <figcaption class="studio-photo-caption" contenteditable="true" data-placeholder="Adicionar legenda (opcional)..."></figcaption>
      </figure>
      <p><br></p>
    `;
    editorEl.focus();
    try {
      const sel = window.getSelection?.();
      if (sel && sel.rangeCount > 0 && editorEl.contains(sel.anchorNode)) {
        document.execCommand('insertHTML', false, figHtml);
      } else {
        editorEl.insertAdjacentHTML('beforeend', figHtml);
      }
    } catch {
      editorEl.insertAdjacentHTML('beforeend', figHtml);
    }
    window.requestAnimationFrame(resizeInkCanvas);
  }

  async function handlePhotoFiles(filesList) {
    const files = Array.from(filesList || []).filter((f) => f && String(f.type || '').startsWith('image/'));
    if (files.length === 0) return;

    errorBar.classList.add('is-hidden');
    stylusStatus.textContent = files.length > 1 ? `Otimizando ${files.length} fotos...` : 'Otimizando foto...';

    try {
      for (const file of files.slice(0, 8)) {
        const dataUrl = await compressImageFileToDataUrl(file, 1280, 0.82);
        insertPhotoDataUrl(dataUrl, file.name || 'Foto da nota');
      }
      stylusStatus.textContent =
        files.length > 1
          ? `${Math.min(files.length, 8)} fotos adicionadas à nota.`
          : 'Foto adicionada à nota (você pode escrever legenda ou anotar por cima com S-Pen).';
    } catch (err) {
      errorBar.textContent = err?.message || 'Não foi possível adicionar a foto.';
      errorBar.classList.remove('is-hidden');
    }
  }

  photoInput?.addEventListener('change', async (e) => {
    await handlePhotoFiles(e.target.files);
    e.target.value = '';
  });

  // Permite colar prints ou fotos direto na folha (Ctrl+V / colar do celular)
  editorEl.addEventListener('paste', async (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles = items
      .filter((it) => it.kind === 'file' && String(it.type || '').startsWith('image/'))
      .map((it) => it.getAsFile())
      .filter(Boolean);
    if (imageFiles.length > 0) {
      e.preventDefault();
      await handlePhotoFiles(imageFiles);
    }
  });

  // Remover foto anexada ao clicar no botão ×
  editorEl.addEventListener('click', (e) => {
    const delBtn = e.target?.closest?.('.studio-photo-del');
    if (!delBtn) return;
    e.preventDefault();
    e.stopPropagation();
    delBtn.closest('.studio-photo-block')?.remove();
    window.requestAnimationFrame(resizeInkCanvas);
  });

  // ---- Estilo do Papel, Cor da Nota, Pasta, Tela Cheia e Impressão ----
  paperSelect?.addEventListener('change', (e) => {
    paperStyle = e.target.value || 'ruled';
    sheetEl.classList.remove('note-sheet--plain', 'note-sheet--ruled', 'note-sheet--grid');
    sheetEl.classList.add(`note-sheet--${paperStyle}`);
  });

  nbSelect?.addEventListener('change', (e) => {
    selectedNotebookId = e.target.value;
    const picked = notebookList.find((n) => n.id === selectedNotebookId);
    if (picked?.color && validNoteColors.has(picked.color) && !isEdit) {
      selectedColor = picked.color;
      syncCardColorDots();
    }
  });

  function syncCardColorDots() {
    modalRoot.querySelectorAll('[data-studio-card-color]').forEach((b) => {
      b.classList.toggle('is-active', b.getAttribute('data-studio-card-color') === selectedColor);
    });
    sheetEl.classList.remove(
      'note-sheet--accent-yellow',
      'note-sheet--accent-green',
      'note-sheet--accent-blue',
      'note-sheet--accent-pink',
      'note-sheet--accent-orange'
    );
    sheetEl.classList.add(`note-sheet--accent-${selectedColor}`);
  }

  modalRoot.querySelectorAll('[data-studio-card-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedColor = btn.getAttribute('data-studio-card-color') || 'green';
      syncCardColorDots();
    });
  });

  modalRoot.querySelector('#btn-studio-quick-nb')?.addEventListener('click', () => {
    quickNbBar?.classList.toggle('is-hidden');
    if (!quickNbBar?.classList.contains('is-hidden')) {
      window.setTimeout(() => quickNbInput?.focus(), 30);
    }
  });

  modalRoot.querySelector('#btn-studio-cancel-nb')?.addEventListener('click', () => {
    quickNbBar?.classList.add('is-hidden');
  });

  const confirmStudioQuickNb = async () => {
    if (!onCreateNotebook) return;
    const cleanName = quickNbInput?.value?.trim() || '';
    if (!cleanName) return;
    try {
      const created = await onCreateNotebook({
        name: cleanName,
        description: '',
        color: selectedColor,
        parentId: '',
      });
      if (created?.id) {
        notebookList.push(created);
        selectedNotebookId = created.id;
        nbSelect.innerHTML = buildNotebookOptions();
        nbSelect.value = created.id;
      }
      if (quickNbInput) quickNbInput.value = '';
      quickNbBar?.classList.add('is-hidden');
    } catch (err) {
      errorBar.textContent = err?.message || 'Erro ao criar pasta.';
      errorBar.classList.remove('is-hidden');
    }
  };

  modalRoot.querySelector('#btn-studio-confirm-nb')?.addEventListener('click', confirmStudioQuickNb);
  quickNbInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      confirmStudioQuickNb();
    }
  });

  modalRoot.querySelector('#btn-studio-fullscreen')?.addEventListener('click', () => {
    isFullscreen = !isFullscreen;
    studioEl.classList.toggle('is-fullscreen', isFullscreen);
    window.requestAnimationFrame(resizeInkCanvas);
  });

  modalRoot.querySelector('#btn-studio-print')?.addEventListener('click', () => {
    const win = window.open('', '_blank', 'width=900,height=720');
    if (!win) {
      window.print();
      return;
    }
    const inkImg = strokes.length > 0 ? canvas.toDataURL('image/png') : '';
    const safeTitle = escapeHtml(titleInput.value.trim() || 'Nota de Estudo');
    win.document.write(`
      <!doctype html>
      <html lang="pt-BR">
      <head>
        <meta charset="utf-8" />
        <title>${safeTitle}</title>
        <style>
          body { font-family: Georgia, serif; max-width: 760px; margin: 28px auto; padding: 0 20px; color: #1b221e; line-height: 1.65; }
          h1 { font-size: 1.6rem; border-bottom: 2px solid #1e5644; padding-bottom: 8px; }
          .sheet-wrap { position: relative; min-height: 480px; }
          .ink-overlay { position: absolute; top: 0; left: 0; width: 100%; pointer-events: none; }
          .studio-photo-block { margin: 14px 0; }
          .studio-photo-block img { max-width: 100%; height: auto; border-radius: 8px; display: block; }
          .studio-photo-del { display: none !important; }
          .studio-photo-caption { font-size: 0.85rem; color: #555; margin-top: 4px; font-style: italic; }
        </style>
      </head>
      <body>
        <h1>${safeTitle}</h1>
        <div class="sheet-wrap">
          <div>${sanitizeRichHtml(editorEl.innerHTML)}</div>
          ${inkImg ? `<img src="${inkImg}" class="ink-overlay" alt="Anotações S-Pen" />` : ''}
        </div>
        <script>window.onload = () => { window.print(); };</script>
      </body>
      </html>
    `);
    win.document.close();
  });

  // ---- Fechar, Excluir e Salvar ----
  const close = () => {
    if (resizeObserver) resizeObserver.disconnect();
    window.removeEventListener('keydown', onKeyDown);
    modalRoot.innerHTML = '';
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && !saving) {
      close();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      handleSave();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  modalRoot.querySelector('#btn-studio-back')?.addEventListener('click', () => {
    if (!saving) close();
  });

  if (deleteBtn && isEdit && onDelete) {
    deleteBtn.addEventListener('click', async () => {
      if (!confirmingDelete) {
        confirmingDelete = true;
        deleteBtn.textContent = 'Confirmar?';
        deleteBtn.classList.add('is-confirming');
        return;
      }
      saving = true;
      deleteBtn.disabled = true;
      saveBtn.disabled = true;
      try {
        await onDelete(note.id);
        close();
      } catch (err) {
        saving = false;
        deleteBtn.disabled = false;
        saveBtn.disabled = false;
        errorBar.textContent = err?.message || 'Erro ao excluir nota.';
        errorBar.classList.remove('is-hidden');
      }
    });
  }

  async function handleSave() {
    if (saving) return;
    const cleanTitle = titleInput.value.trim();
    const plainText = (editorEl.innerText || '').replace(/\u00A0/g, ' ').replace(/×/g, '').trim();
    const hasInk = strokes.length > 0;
    const photoCount = editorEl.querySelectorAll('img').length;
    const hasPhotos = photoCount > 0;

    if (!cleanTitle && !plainText && !hasInk && !hasPhotos) {
      errorBar.textContent = 'Digite um título, texto, anexe uma foto ou escreva com a caneta antes de salvar.';
      errorBar.classList.remove('is-hidden');
      titleInput.focus();
      return;
    }

    const finalTitle =
      cleanTitle ||
      plainText.split('\n')[0].slice(0, 90) ||
      (hasPhotos ? `Nota com ${photoCount === 1 ? 'foto' : `${photoCount} fotos`}` : 'Nota escrita à mão (S-Pen)');
    const finalHtml = sanitizeRichHtml(editorEl.innerHTML);
    let inkDataUrl = '';
    if (hasInk) {
      try {
        // Exporta prévia otimizada PNG para exibir nos cards e reabrir rápido
        inkDataUrl = canvas.toDataURL('image/png');
      } catch {
        inkDataUrl = '';
      }
    }

    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';
    errorBar.classList.add('is-hidden');

    try {
      await onSave?.({
        title: finalTitle,
        plainText: plainText.slice(0, 9800),
        htmlContent: finalHtml,
        color: selectedColor,
        notebookId: selectedNotebookId,
        inkStrokes: strokes,
        inkDataUrl,
        paperStyle,
        canvasWidth: canvasLogicalW,
        canvasHeight: canvasLogicalH,
      });
      close();
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Salvar nota';
      errorBar.textContent = err?.message || 'Não foi possível salvar a nota.';
      errorBar.classList.remove('is-hidden');
    }
  }

  saveBtn?.addEventListener('click', handleSave);

  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => resizeInkCanvas());
    resizeObserver.observe(bodyWrap);
  }

  window.requestAnimationFrame(() => {
    resizeInkCanvas();
    if (!initialTitle) {
      titleInput?.focus();
    } else {
      editorEl?.focus();
    }
  });
}
