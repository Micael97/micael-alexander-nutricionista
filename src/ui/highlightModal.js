/**
 * Modal para criar, visualizar, editar ou excluir um Grifo + Nota Vinculada.
 * Segue exatamente os 5 tons validados em firestore.rules:
 * yellow | green | blue | pink | orange
 */

import { HIGHLIGHT_COLORS } from '../services/firebaseService.js';

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getHighlightColorMeta(colorId) {
  return HIGHLIGHT_COLORS.find((c) => c.id === colorId) || HIGHLIGHT_COLORS[0];
}

/**
 * Abre o modal de Grifar + Vincular Nota (modo criação ou edição).
 * @param {HTMLElement} modalRoot
 * @param {{
 *   mode: 'create' | 'edit',
 *   highlight?: any,
 *   draft?: { fileId: string, fileName: string, pageNumber: number, selectedText: string, contextBefore: string, contextAfter: string, color?: string },
 *   onSave: (payload: { color: string, note: string }) => Promise<void>,
 *   onDelete?: (highlightId: string) => Promise<void>,
 * }} options
 */
export function openHighlightModal(modalRoot, { mode, highlight, draft, onSave, onDelete }) {
  const isEdit = mode === 'edit' && Boolean(highlight);
  let selectedColor = (isEdit ? highlight.color : draft?.color) || 'yellow';
  const quotedText = isEdit ? highlight.selectedText : draft?.selectedText || '';
  const initialNote = isEdit ? highlight.note || '' : '';
  const pageNumber = isEdit ? highlight.pageNumber : draft?.pageNumber || 1;
  const docLabel = draft?.fileName || '';
  let confirmingDelete = false;
  let saving = false;

  const swatchesHtml = HIGHLIGHT_COLORS.map(
    (c) => `
      <button
        type="button"
        class="color-swatch-btn color-swatch-btn--${c.id} ${c.id === selectedColor ? 'is-selected' : ''}"
        data-color-choice="${c.id}"
        aria-pressed="${c.id === selectedColor ? 'true' : 'false'}"
        title="${escapeHtml(c.label)} — ${escapeHtml(c.meaning)}"
      >
        <span class="color-dot color-dot--${c.id}" aria-hidden="true"></span>
        <span>${escapeHtml(c.label)}</span>
      </button>
    `
  ).join('');

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="hl-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="hl-modal-title">
      <div class="modal-card modal-card--compact">
        <div class="modal-header">
          <div>
            <h2 id="hl-modal-title">${isEdit ? 'Editar grifo e nota' : 'Grifar e vincular nota'}</h2>
            <p class="form-hint" style="margin-top: 2px;">
              ${docLabel ? `${escapeHtml(docLabel)} · ` : ''}Página ${pageNumber}
            </p>
          </div>
          <button type="button" class="icon-btn" id="btn-close-hl-modal" aria-label="Fechar">
            <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <form id="form-highlight-editor" class="modal-body">
          <blockquote class="hl-quote-preview hl-quote-preview--${escapeHtml(selectedColor)}" id="hl-quote-preview">
            “${escapeHtml(quotedText)}”
          </blockquote>

          <div class="form-group">
            <label>Cor do grifo</label>
            <div class="color-swatch-row" role="group" aria-label="Escolher cor do grifo">
              ${swatchesHtml}
            </div>
            <p class="form-hint" id="hl-color-meaning">${escapeHtml(getHighlightColorMeta(selectedColor).meaning)}</p>
          </div>

          <div class="form-group">
            <label for="input-hl-note">Nota vinculada (opcional)</label>
            <textarea
              id="input-hl-note"
              class="form-control form-control--note"
              maxlength="10000"
              placeholder="Escreva sua anotação clínica, resumo, dose de referência ou ponto de revisão..."
            >${escapeHtml(initialNote)}</textarea>
          </div>

          <div id="hl-modal-error" class="alert-box alert-box--danger is-hidden" role="alert"></div>
        </form>

        <div class="modal-footer modal-footer--split">
          <div>
            ${
              isEdit
                ? `<button type="button" class="btn btn--danger-ghost btn--sm" id="btn-delete-hl">Excluir grifo</button>`
                : ''
            }
          </div>
          <div style="display: flex; gap: 8px; align-items: center;">
            <button type="button" class="btn btn--secondary" id="btn-cancel-hl">Cancelar</button>
            <button type="submit" form="form-highlight-editor" class="btn btn--primary" id="btn-save-hl">
              ${isEdit ? 'Salvar alterações' : 'Salvar grifo'}
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  const close = () => {
    modalRoot.innerHTML = '';
    window.removeEventListener('keydown', onEsc);
  };

  const onEsc = (e) => {
    if (e.key === 'Escape' && !saving) close();
  };
  window.addEventListener('keydown', onEsc);

  const quotePreview = modalRoot.querySelector('#hl-quote-preview');
  const meaningEl = modalRoot.querySelector('#hl-color-meaning');
  const noteInput = modalRoot.querySelector('#input-hl-note');
  const errorBox = modalRoot.querySelector('#hl-modal-error');
  const saveBtn = modalRoot.querySelector('#btn-save-hl');
  const deleteBtn = modalRoot.querySelector('#btn-delete-hl');

  modalRoot.querySelector('#btn-close-hl-modal')?.addEventListener('click', close);
  modalRoot.querySelector('#btn-cancel-hl')?.addEventListener('click', close);
  modalRoot.querySelector('#hl-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'hl-modal-backdrop' && !saving) close();
  });

  modalRoot.querySelectorAll('[data-color-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextColor = btn.getAttribute('data-color-choice');
      selectedColor = nextColor;
      modalRoot.querySelectorAll('[data-color-choice]').forEach((b) => {
        const active = b.getAttribute('data-color-choice') === nextColor;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-pressed', String(active));
      });
      quotePreview.className = `hl-quote-preview hl-quote-preview--${nextColor}`;
      meaningEl.textContent = getHighlightColorMeta(nextColor).meaning;
    });
  });

  if (deleteBtn && isEdit) {
    deleteBtn.addEventListener('click', async () => {
      if (!confirmingDelete) {
        confirmingDelete = true;
        deleteBtn.textContent = 'Confirmar exclusão?';
        deleteBtn.classList.add('is-confirming');
        return;
      }

      saving = true;
      deleteBtn.disabled = true;
      saveBtn.disabled = true;
      try {
        await onDelete?.(highlight.id);
        close();
      } catch (err) {
        saving = false;
        deleteBtn.disabled = false;
        saveBtn.disabled = false;
        errorBox.textContent = err?.message || 'Erro ao excluir grifo.';
        errorBox.classList.remove('is-hidden');
      }
    });
  }

  modalRoot.querySelector('#form-highlight-editor')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;

    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';
    errorBox.classList.add('is-hidden');

    try {
      await onSave?.({
        color: selectedColor,
        note: noteInput.value,
      });
      close();
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit ? 'Salvar alterações' : 'Salvar grifo';
      errorBox.textContent = err?.message || 'Não foi possível salvar no Firestore.';
      errorBox.classList.remove('is-hidden');
    }
  });

  window.setTimeout(() => noteInput?.focus(), 40);
}
