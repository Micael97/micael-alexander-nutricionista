/**
 * Modais do Caderno de Notas e Grifos:
 * 1. openHighlightModal: criar/editar grifo (com escolha de Caderno) ou adicionar nota avulsa ao caderno.
 * 2. openNotebookEditorModal: criar, editar ou excluir Cadernos personalizados.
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

function buildSwatchesHtml(selectedColor) {
  return HIGHLIGHT_COLORS.map(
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
}

/**
 * Abre o modal de Grifar + Vincular Nota OU Adicionar Nota Manual ao Caderno.
 * @param {HTMLElement} modalRoot
 * @param {{
 *   mode: 'create' | 'edit' | 'manual',
 *   highlight?: any,
 *   draft?: { fileId?: string, fileName?: string, pageNumber?: number, selectedText?: string, contextBefore?: string, contextAfter?: string, color?: string, notebookId?: string },
 *   notebooks?: Array<{ id: string, name: string, color?: string }>,
 *   onSave: (payload: { color: string, note: string, notebookId: string, selectedText?: string }) => Promise<void>,
 *   onDelete?: (highlightId: string) => Promise<void>,
 * }} options
 */
export function openHighlightModal(
  modalRoot,
  { mode, highlight, draft, notebooks = [], onSave, onDelete }
) {
  const isEdit = mode === 'edit' && Boolean(highlight);
  const isManual =
    mode === 'manual' ||
    (isEdit && (highlight.entryType === 'manual' || highlight.fileId === '__manual__'));

  let selectedColor = (isEdit ? highlight.color : draft?.color) || (isManual ? 'green' : 'yellow');
  let selectedNotebookId = (isEdit ? highlight.notebookId : draft?.notebookId) || '';
  const quotedText = isEdit ? highlight.selectedText || '' : draft?.selectedText || '';
  const initialNote = isEdit ? highlight.note || '' : draft?.initialNote || '';
  const pageNumber = isEdit ? highlight.pageNumber : draft?.pageNumber || 1;
  const docLabel = draft?.fileName || '';
  let confirmingDelete = false;
  let saving = false;

  const notebookOptionsHtml = [
    `<option value="" ${!selectedNotebookId ? 'selected' : ''}>Sem caderno (Geral)</option>`,
    ...notebooks.map(
      (nb) =>
        `<option value="${escapeHtml(nb.id)}" ${selectedNotebookId === nb.id ? 'selected' : ''}>${escapeHtml(nb.name)}</option>`
    ),
  ].join('');

  const modalTitle = isManual
    ? isEdit
      ? 'Editar nota do caderno'
      : 'Adicionar nota ao caderno'
    : isEdit
      ? 'Editar grifo e nota'
      : 'Grifar e vincular nota';

  const modalSubtitle = isManual
    ? 'Anotação livre sincronizada no Firestore'
    : `${docLabel ? `${escapeHtml(docLabel)} · ` : ''}Página ${pageNumber}`;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="hl-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="hl-modal-title">
      <div class="modal-card modal-card--compact">
        <div class="modal-header">
          <div>
            <h2 id="hl-modal-title">${modalTitle}</h2>
            <p class="form-hint" style="margin-top: 2px;">${modalSubtitle}</p>
          </div>
          <button type="button" class="icon-btn" id="btn-close-hl-modal" aria-label="Fechar">
            <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <form id="form-highlight-editor" class="modal-body">
          ${
            isManual
              ? `
            <div class="form-group">
              <label for="input-manual-title">Título ou tema da anotação</label>
              <input
                type="text"
                id="input-manual-title"
                class="form-control"
                maxlength="500"
                required
                placeholder="Ex.: Recomendação proteica em idosos sarcopênicos"
                value="${escapeHtml(quotedText)}"
              />
            </div>
          `
              : `
            <blockquote class="hl-quote-preview hl-quote-preview--${escapeHtml(selectedColor)}" id="hl-quote-preview">
              “${escapeHtml(quotedText)}”
            </blockquote>
          `
          }

          <div class="form-group">
            <label for="select-hl-notebook">Caderno</label>
            <select id="select-hl-notebook" class="form-control">
              ${notebookOptionsHtml}
            </select>
          </div>

          <div class="form-group">
            <label>Cor</label>
            <div class="color-swatch-row" role="group" aria-label="Escolher cor">
              ${buildSwatchesHtml(selectedColor)}
            </div>
            <p class="form-hint" id="hl-color-meaning">${escapeHtml(getHighlightColorMeta(selectedColor).meaning)}</p>
          </div>

          <div class="form-group">
            <label for="input-hl-note">${isManual ? 'Conteúdo da nota' : 'Nota vinculada (opcional)'}</label>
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
                ? `<button type="button" class="btn btn--danger-ghost btn--sm" id="btn-delete-hl">Excluir</button>`
                : ''
            }
          </div>
          <div style="display: flex; gap: 8px; align-items: center;">
            <button type="button" class="btn btn--secondary" id="btn-cancel-hl">Cancelar</button>
            <button type="submit" form="form-highlight-editor" class="btn btn--primary" id="btn-save-hl">
              ${isEdit ? 'Salvar alterações' : isManual ? 'Salvar nota' : 'Salvar grifo'}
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
  const titleInput = modalRoot.querySelector('#input-manual-title');
  const notebookSelect = modalRoot.querySelector('#select-hl-notebook');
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

  notebookSelect?.addEventListener('change', (e) => {
    selectedNotebookId = e.target.value;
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
      if (quotePreview) {
        quotePreview.className = `hl-quote-preview hl-quote-preview--${nextColor}`;
      }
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
        errorBox.textContent = err?.message || 'Erro ao excluir item.';
        errorBox.classList.remove('is-hidden');
      }
    });
  }

  modalRoot.querySelector('#form-highlight-editor')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;

    const nextSelectedText = isManual ? titleInput?.value?.trim() || '' : undefined;
    if (isManual && !nextSelectedText) {
      errorBox.textContent = 'Digite um título ou resumo para a nota.';
      errorBox.classList.remove('is-hidden');
      return;
    }

    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';
    errorBox.classList.add('is-hidden');

    try {
      await onSave?.({
        color: selectedColor,
        note: noteInput.value,
        notebookId: selectedNotebookId,
        ...(isManual ? { selectedText: nextSelectedText } : {}),
      });
      close();
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit ? 'Salvar alterações' : isManual ? 'Salvar nota' : 'Salvar grifo';
      errorBox.textContent = err?.message || 'Não foi possível salvar no Firestore.';
      errorBox.classList.remove('is-hidden');
    }
  });

  window.setTimeout(() => (isManual ? titleInput : noteInput)?.focus(), 40);
}

/**
 * Modal para Criar, Renomear ou Excluir um Caderno personalizado.
 */
export function openNotebookEditorModal(modalRoot, { mode = 'create', notebook = null, onSave, onDelete }) {
  const isEdit = mode === 'edit' && Boolean(notebook);
  let selectedColor = (isEdit ? notebook.color : 'green') || 'green';
  let confirmingDelete = false;
  let saving = false;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="nb-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="nb-modal-title">
      <div class="modal-card modal-card--compact">
        <div class="modal-header">
          <h2 id="nb-modal-title">${isEdit ? 'Editar caderno' : 'Criar novo caderno'}</h2>
          <button type="button" class="icon-btn" id="btn-close-nb-modal" aria-label="Fechar">
            <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <form id="form-notebook-editor" class="modal-body">
          <div class="form-group">
            <label for="input-nb-name">Nome do caderno</label>
            <input
              type="text"
              id="input-nb-name"
              class="form-control"
              maxlength="100"
              required
              placeholder="Ex.: Nutrição Clínica, Bioquímica, Suplementação..."
              value="${escapeHtml(isEdit ? notebook.name || '' : '')}"
            />
          </div>

          <div class="form-group">
            <label for="input-nb-desc">Descrição (opcional)</label>
            <input
              type="text"
              id="input-nb-desc"
              class="form-control"
              maxlength="300"
              placeholder="Ex.: Protocolos ambulatoriais, diretrizes e cálculos"
              value="${escapeHtml(isEdit ? notebook.description || '' : '')}"
            />
          </div>

          <div class="form-group">
            <label>Cor do caderno</label>
            <div class="color-swatch-row" role="group" aria-label="Escolher cor do caderno">
              ${buildSwatchesHtml(selectedColor)}
            </div>
          </div>

          <div id="nb-modal-error" class="alert-box alert-box--danger is-hidden" role="alert"></div>
        </form>

        <div class="modal-footer modal-footer--split">
          <div>
            ${
              isEdit
                ? `<button type="button" class="btn btn--danger-ghost btn--sm" id="btn-delete-nb">Excluir caderno</button>`
                : ''
            }
          </div>
          <div style="display: flex; gap: 8px; align-items: center;">
            <button type="button" class="btn btn--secondary" id="btn-cancel-nb">Cancelar</button>
            <button type="submit" form="form-notebook-editor" class="btn btn--primary" id="btn-save-nb">
              ${isEdit ? 'Salvar caderno' : 'Criar caderno'}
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

  const nameInput = modalRoot.querySelector('#input-nb-name');
  const descInput = modalRoot.querySelector('#input-nb-desc');
  const errorBox = modalRoot.querySelector('#nb-modal-error');
  const saveBtn = modalRoot.querySelector('#btn-save-nb');
  const deleteBtn = modalRoot.querySelector('#btn-delete-nb');

  modalRoot.querySelector('#btn-close-nb-modal')?.addEventListener('click', close);
  modalRoot.querySelector('#btn-cancel-nb')?.addEventListener('click', close);
  modalRoot.querySelector('#nb-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'nb-modal-backdrop' && !saving) close();
  });

  modalRoot.querySelectorAll('[data-color-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedColor = btn.getAttribute('data-color-choice');
      modalRoot.querySelectorAll('[data-color-choice]').forEach((b) => {
        const active = b.getAttribute('data-color-choice') === selectedColor;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-pressed', String(active));
      });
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
        await onDelete?.(notebook.id);
        close();
      } catch (err) {
        saving = false;
        deleteBtn.disabled = false;
        saveBtn.disabled = false;
        errorBox.textContent = err?.message || 'Erro ao excluir caderno.';
        errorBox.classList.remove('is-hidden');
      }
    });
  }

  modalRoot.querySelector('#form-notebook-editor')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;

    const cleanName = nameInput.value.trim();
    if (!cleanName) {
      errorBox.textContent = 'Digite um nome para o caderno.';
      errorBox.classList.remove('is-hidden');
      return;
    }

    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';
    errorBox.classList.add('is-hidden');

    try {
      await onSave?.({
        name: cleanName,
        description: descInput.value.trim(),
        color: selectedColor,
      });
      close();
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit ? 'Salvar caderno' : 'Criar caderno';
      errorBox.textContent = err?.message || 'Erro ao salvar caderno.';
      errorBox.classList.remove('is-hidden');
    }
  });

  window.setTimeout(() => nameInput?.focus(), 40);
}

/**
 * Modal para gerenciar Tópicos / Tags personalizados de um PDF (sincronizados no Firestore).
 * Respeita firestore.rules: até 20 tags, cada uma com 1..60 caracteres.
 */
export function openDocumentTagsModal(modalRoot, { file, currentTags = [], onSave }) {
  let tags = Array.isArray(currentTags) ? [...currentTags] : [];
  let saving = false;

  const SUGGESTED_TAGS = [
    'Nutrição Clínica',
    'Esportiva',
    'Bioquímica',
    'Suplementação',
    'Exames',
    'Diabetes',
    'Obesidade',
    'Pediatria',
  ];

  function renderChips() {
    const listEl = modalRoot.querySelector('#tags-active-list');
    if (!listEl) return;
    if (tags.length === 0) {
      listEl.innerHTML = '<p class="form-hint">Nenhum tópico adicionado ainda.</p>';
      return;
    }
    listEl.innerHTML = tags
      .map(
        (tag, idx) => `
        <span class="topic-chip topic-chip--editable">
          <span>${escapeHtml(tag)}</span>
          <button type="button" class="topic-chip__remove" data-remove-tag-idx="${idx}" aria-label="Remover ${escapeHtml(tag)}">×</button>
        </span>
      `
      )
      .join('');

    listEl.querySelectorAll('[data-remove-tag-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-remove-tag-idx'));
        tags.splice(idx, 1);
        renderChips();
      });
    });
  }

  function addTag(raw) {
    const clean = String(raw || '').trim().slice(0, 60);
    if (!clean) return;
    if (tags.length >= 20) return;
    if (tags.some((t) => t.toLowerCase() === clean.toLowerCase())) return;
    tags.push(clean);
    renderChips();
  }

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="tags-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="tags-modal-title">
      <div class="modal-card modal-card--compact">
        <div class="modal-header">
          <div>
            <h2 id="tags-modal-title">Tópicos e Tags</h2>
            <p class="form-hint" style="margin-top: 2px;">${escapeHtml(file?.name || 'Documento')}</p>
          </div>
          <button type="button" class="icon-btn" id="btn-close-tags-modal" aria-label="Fechar">
            <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <div class="modal-body">
          <div class="form-group">
            <label for="input-new-tag">Adicionar tópico personalizado</label>
            <div class="tag-input-row">
              <input
                type="text"
                id="input-new-tag"
                class="form-control"
                maxlength="60"
                placeholder="Ex.: Microbiota, Hipertrofia, Renal..."
              />
              <button type="button" class="btn btn--secondary" id="btn-add-tag">Adicionar</button>
            </div>
            <p class="form-hint">Até 20 tópicos por documento. Sincronizado no Firestore e pesquisável na Biblioteca.</p>
          </div>

          <div class="form-group">
            <label>Tópicos neste PDF</label>
            <div id="tags-active-list" class="topic-chips-wrap"></div>
          </div>

          <div class="form-group">
            <label>Sugestões rápidas</label>
            <div class="topic-chips-wrap">
              ${SUGGESTED_TAGS.map(
                (t) => `<button type="button" class="topic-suggestion-btn" data-suggest-tag="${escapeHtml(t)}">+ ${escapeHtml(t)}</button>`
              ).join('')}
            </div>
          </div>

          <div id="tags-modal-error" class="alert-box alert-box--danger is-hidden" role="alert"></div>
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn--secondary" id="btn-cancel-tags">Cancelar</button>
          <button type="button" class="btn btn--primary" id="btn-save-tags">Salvar tópicos</button>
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

  const tagInput = modalRoot.querySelector('#input-new-tag');
  const saveBtn = modalRoot.querySelector('#btn-save-tags');
  const errorBox = modalRoot.querySelector('#tags-modal-error');

  renderChips();

  modalRoot.querySelector('#btn-close-tags-modal')?.addEventListener('click', close);
  modalRoot.querySelector('#btn-cancel-tags')?.addEventListener('click', close);
  modalRoot.querySelector('#tags-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'tags-modal-backdrop' && !saving) close();
  });

  modalRoot.querySelector('#btn-add-tag')?.addEventListener('click', () => {
    addTag(tagInput.value);
    tagInput.value = '';
    tagInput.focus();
  });

  tagInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addTag(tagInput.value);
      tagInput.value = '';
    }
  });

  modalRoot.querySelectorAll('[data-suggest-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      addTag(btn.getAttribute('data-suggest-tag'));
    });
  });

  saveBtn?.addEventListener('click', async () => {
    if (saving) return;
    if (tagInput.value.trim()) {
      addTag(tagInput.value);
      tagInput.value = '';
    }

    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';
    errorBox.classList.add('is-hidden');

    try {
      await onSave?.(tags);
      close();
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Salvar tópicos';
      errorBox.textContent = err?.message || 'Erro ao salvar tópicos.';
      errorBox.classList.remove('is-hidden');
    }
  });

  window.setTimeout(() => tagInput?.focus(), 40);
}
