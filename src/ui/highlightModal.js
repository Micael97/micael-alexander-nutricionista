/**
 * Modais do Caderno de Notas e Grifos:
 * 1. openHighlightModal: criar/editar grifo (com escolha de Caderno) ou adicionar nota avulsa ao caderno.
 * 2. openNotebookEditorModal: criar, editar ou excluir Cadernos personalizados.
 */

import { HIGHLIGHT_COLORS, FOLDER_COLORS } from '../services/firebaseService.js';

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

export function getFolderColorMeta(colorId) {
  return FOLDER_COLORS.find((c) => c.id === colorId) || FOLDER_COLORS[0];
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

function buildFolderColorSwatchesHtml(selectedColor, attrName = 'data-color-choice') {
  return FOLDER_COLORS.map(
    (c) => `
      <button
        type="button"
        class="color-swatch-btn color-swatch-btn--${c.id} ${c.id === selectedColor ? 'is-selected' : ''}"
        ${attrName}="${c.id}"
        aria-pressed="${c.id === selectedColor ? 'true' : 'false'}"
        title="Cor fixa: ${escapeHtml(c.label)}"
      >
        <span class="color-dot color-dot--${c.id}" aria-hidden="true"></span>
        <span>${escapeHtml(c.label)}</span>
      </button>
    `
  ).join('');
}

export function buildHierarchicalFolderOptions(
  notebooks = [],
  selectedId = '',
  { emptyLabel = 'Sem pasta (Geral)' } = {}
) {
  const list = Array.isArray(notebooks) ? notebooks : [];
  const byId = new Map(list.map((n) => [n.id, n]));
  const roots = list
    .filter((n) => !n.parentId || !byId.has(n.parentId))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));

  const childrenMap = new Map();
  for (const nb of list) {
    if (nb.parentId && byId.has(nb.parentId)) {
      if (!childrenMap.has(nb.parentId)) childrenMap.set(nb.parentId, []);
      childrenMap.get(nb.parentId).push(nb);
    }
  }

  const options = [`<option value="" ${!selectedId ? 'selected' : ''}>${escapeHtml(emptyLabel)}</option>`];
  for (const root of roots) {
    options.push(
      `<option value="${escapeHtml(root.id)}" ${selectedId === root.id ? 'selected' : ''}>📁 ${escapeHtml(root.name)}</option>`
    );
    const children = (childrenMap.get(root.id) || []).sort((a, b) =>
      (a.name || '').localeCompare(b.name || '', 'pt-BR')
    );
    for (const child of children) {
      options.push(
        `<option value="${escapeHtml(child.id)}" ${selectedId === child.id ? 'selected' : ''}>   ↳ ${escapeHtml(child.name)}</option>`
      );
    }
  }
  return options.join('');
}

/**
 * Abre o modal de Grifar + Vincular Nota OU Adicionar Nota Manual à Pasta.
 */
export function openHighlightModal(
  modalRoot,
  { mode, highlight, draft, notebooks = [], onSave, onDelete, onCreateNotebook }
) {
  const isEdit = mode === 'edit' && Boolean(highlight);
  const isManual =
    mode === 'manual' ||
    (isEdit && (highlight.entryType === 'manual' || highlight.fileId === '__manual__'));

  const notebookList = Array.isArray(notebooks) ? [...notebooks] : [];
  const validHighlightColorIds = new Set(HIGHLIGHT_COLORS.map((c) => c.id));
  let selectedColor = (isEdit ? highlight.color : draft?.color) || (isManual ? 'green' : 'yellow');
  let selectedNotebookId = (isEdit ? highlight.notebookId : draft?.notebookId) || '';
  let newNbColor = selectedColor || 'green';
  let creatingNb = false;
  const quotedText = isEdit ? highlight.selectedText || '' : draft?.selectedText || '';
  const initialNote = isEdit ? highlight.note || '' : draft?.initialNote || '';
  const pageNumber = isEdit ? highlight.pageNumber : draft?.pageNumber || 1;
  const docLabel = draft?.fileName || '';
  let confirmingDelete = false;
  let saving = false;

  const buildNotebookOptions = () =>
    buildHierarchicalFolderOptions(notebookList, selectedNotebookId, {
      emptyLabel: 'Sem pasta (Geral)',
    });

  const modalTitle = isManual
    ? isEdit
      ? 'Editar nota'
      : 'Adicionar nota'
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
            <div class="form-label-row">
              <label for="select-hl-notebook">Pasta</label>
              ${
                onCreateNotebook
                  ? `<button type="button" class="btn-inline-link" id="btn-toggle-inline-nb">+ Criar pasta</button>`
                  : ''
              }
            </div>
            <select id="select-hl-notebook" class="form-control">
              ${buildNotebookOptions()}
            </select>
            <p class="form-hint is-hidden" id="hl-nb-linked-hint" style="color: var(--primary); font-weight: 600;"></p>

            ${
              onCreateNotebook
                ? `
              <div class="inline-nb-creator is-hidden" id="inline-nb-creator">
                <div class="inline-nb-creator__head">
                  <strong>Nova pasta + cor fixa</strong>
                  <button type="button" class="btn-inline-link" id="btn-cancel-inline-nb">Fechar</button>
                </div>
                <input
                  type="text"
                  id="input-inline-nb-name"
                  class="form-control"
                  maxlength="100"
                  placeholder="Ex.: Patologia, Bioquímica, Nutrição Clínica..."
                />
                <div class="color-swatch-row color-swatch-row--compact" role="group" aria-label="Cor fixa da nova pasta">
                  ${buildFolderColorSwatchesHtml(newNbColor, 'data-inline-nb-color')}
                </div>
                <div class="inline-nb-creator__footer">
                  <label class="notebook-toggle" style="font-size: 0.78rem;">
                    <input type="checkbox" id="chk-inline-nb-sync-color" checked />
                    <span>Aplicar cor ao grifo (quando compatível)</span>
                  </label>
                  <button type="button" class="btn btn--primary btn--sm" id="btn-confirm-inline-nb">
                    Criar e vincular
                  </button>
                </div>
              </div>
            `
                : ''
            }
          </div>

          <div class="form-group">
            <label>Cor do grifo</label>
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
    if (e.key === 'Escape' && !saving && !creatingNb) close();
  };
  window.addEventListener('keydown', onEsc);

  const quotePreview = modalRoot.querySelector('#hl-quote-preview');
  const titleInput = modalRoot.querySelector('#input-manual-title');
  const notebookSelect = modalRoot.querySelector('#select-hl-notebook');
  const nbLinkedHint = modalRoot.querySelector('#hl-nb-linked-hint');
  const inlineNbBox = modalRoot.querySelector('#inline-nb-creator');
  const btnToggleInlineNb = modalRoot.querySelector('#btn-toggle-inline-nb');
  const btnCancelInlineNb = modalRoot.querySelector('#btn-cancel-inline-nb');
  const inputInlineNbName = modalRoot.querySelector('#input-inline-nb-name');
  const chkInlineSyncColor = modalRoot.querySelector('#chk-inline-nb-sync-color');
  const btnConfirmInlineNb = modalRoot.querySelector('#btn-confirm-inline-nb');
  const meaningEl = modalRoot.querySelector('#hl-color-meaning');
  const noteInput = modalRoot.querySelector('#input-hl-note');
  const errorBox = modalRoot.querySelector('#hl-modal-error');
  const saveBtn = modalRoot.querySelector('#btn-save-hl');
  const deleteBtn = modalRoot.querySelector('#btn-delete-hl');

  const applySelectedHighlightColor = (nextColor) => {
    if (!nextColor || !validHighlightColorIds.has(nextColor)) return;
    selectedColor = nextColor;
    modalRoot.querySelectorAll('[data-color-choice]').forEach((b) => {
      const active = b.getAttribute('data-color-choice') === nextColor;
      b.classList.toggle('is-selected', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (quotePreview) {
      quotePreview.className = `hl-quote-preview hl-quote-preview--${nextColor}`;
    }
    if (meaningEl) {
      meaningEl.textContent = getHighlightColorMeta(nextColor).meaning;
    }
  };

  modalRoot.querySelector('#btn-close-hl-modal')?.addEventListener('click', close);
  modalRoot.querySelector('#btn-cancel-hl')?.addEventListener('click', close);
  modalRoot.querySelector('#hl-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'hl-modal-backdrop' && !saving && !creatingNb) close();
  });

  notebookSelect?.addEventListener('change', (e) => {
    selectedNotebookId = e.target.value;
    const picked = notebookList.find((n) => n.id === selectedNotebookId);
    if (picked?.color && validHighlightColorIds.has(picked.color) && !isEdit) {
      applySelectedHighlightColor(picked.color);
    }
  });

  // Criador inline de pasta + cor fixa dentro do modal de Grifar e Vincular Nota
  btnToggleInlineNb?.addEventListener('click', () => {
    if (!inlineNbBox) return;
    const opening = inlineNbBox.classList.contains('is-hidden');
    inlineNbBox.classList.toggle('is-hidden', !opening);
    if (opening) {
      newNbColor = selectedColor || 'green';
      modalRoot.querySelectorAll('[data-inline-nb-color]').forEach((b) => {
        const active = b.getAttribute('data-inline-nb-color') === newNbColor;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-pressed', String(active));
      });
      window.setTimeout(() => inputInlineNbName?.focus(), 30);
    }
  });

  btnCancelInlineNb?.addEventListener('click', () => {
    inlineNbBox?.classList.add('is-hidden');
  });

  modalRoot.querySelectorAll('[data-inline-nb-color]').forEach((btn) => {
    btn.addEventListener('click', () => {
      newNbColor = btn.getAttribute('data-inline-nb-color') || 'green';
      modalRoot.querySelectorAll('[data-inline-nb-color]').forEach((b) => {
        const active = b.getAttribute('data-inline-nb-color') === newNbColor;
        b.classList.toggle('is-selected', active);
        b.setAttribute('aria-pressed', String(active));
      });
    });
  });

  const handleConfirmInlineNotebook = async () => {
    if (creatingNb || !onCreateNotebook) return;
    const cleanName = inputInlineNbName?.value?.trim() || '';
    if (!cleanName) {
      errorBox.textContent = 'Digite o nome da nova pasta antes de vincular.';
      errorBox.classList.remove('is-hidden');
      inputInlineNbName?.focus();
      return;
    }

    creatingNb = true;
    errorBox.classList.add('is-hidden');
    if (btnConfirmInlineNb) {
      btnConfirmInlineNb.disabled = true;
      btnConfirmInlineNb.textContent = 'Criando...';
    }

    try {
      const created = await onCreateNotebook({
        name: cleanName,
        description: '',
        color: newNbColor,
        parentId: '',
      });

      if (created?.id) {
        notebookList.push(created);
        selectedNotebookId = created.id;
        if (notebookSelect) {
          notebookSelect.innerHTML = buildNotebookOptions();
          notebookSelect.value = created.id;
        }
        if (chkInlineSyncColor?.checked && validHighlightColorIds.has(created.color || newNbColor)) {
          applySelectedHighlightColor(created.color || newNbColor);
        }
        if (nbLinkedHint) {
          nbLinkedHint.textContent = `Pasta "${created.name}" criada e vinculada (${getFolderColorMeta(created.color || newNbColor).label}).`;
          nbLinkedHint.classList.remove('is-hidden');
        }
      }

      if (inputInlineNbName) inputInlineNbName.value = '';
      inlineNbBox?.classList.add('is-hidden');
    } catch (err) {
      errorBox.textContent = err?.message || 'Não foi possível criar a pasta.';
      errorBox.classList.remove('is-hidden');
    } finally {
      creatingNb = false;
      if (btnConfirmInlineNb) {
        btnConfirmInlineNb.disabled = false;
        btnConfirmInlineNb.textContent = 'Criar e vincular';
      }
    }
  };

  btnConfirmInlineNb?.addEventListener('click', handleConfirmInlineNotebook);
  inputInlineNbName?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleConfirmInlineNotebook();
    }
  });

  modalRoot.querySelectorAll('[data-color-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applySelectedHighlightColor(btn.getAttribute('data-color-choice'));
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
    if (saving || creatingNb) return;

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
 * Modal para Criar, Renomear, Personalizar Cor Fixa, Definir Pasta Mãe (Subpasta) ou Excluir uma Pasta.
 */
export function openNotebookEditorModal(
  modalRoot,
  { mode = 'create', notebook = null, notebooks = [], defaultParentId = '', onSave, onDelete }
) {
  const isEdit = mode === 'edit' && Boolean(notebook);
  const allNotebooks = Array.isArray(notebooks) ? notebooks : [];
  const hasChildren = isEdit && allNotebooks.some((n) => n.parentId === notebook.id);

  // Pastas elegíveis como Pasta mãe (apenas pastas raiz, excluindo a própria pasta em edição)
  const eligibleParents = allNotebooks
    .filter((n) => !n.parentId && (!isEdit || n.id !== notebook.id))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));

  let selectedParentId = isEdit ? notebook.parentId || '' : defaultParentId || '';
  if (selectedParentId && !eligibleParents.some((p) => p.id === selectedParentId)) {
    selectedParentId = '';
  }

  const parentMatch = eligibleParents.find((p) => p.id === selectedParentId);
  let selectedColor = (isEdit ? notebook.color : parentMatch?.color || 'green') || 'green';
  let confirmingDelete = false;
  let saving = false;

  const isSubfolder = Boolean(selectedParentId);
  const modalHeading = isEdit
    ? isSubfolder
      ? 'Editar subpasta'
      : 'Editar pasta'
    : isSubfolder
      ? 'Criar nova subpasta'
      : 'Criar nova pasta';

  const parentOptionsHtml = [
    `<option value="" ${!selectedParentId ? 'selected' : ''}>Nenhuma (Pasta mãe principal)</option>`,
    ...eligibleParents.map(
      (p) =>
        `<option value="${escapeHtml(p.id)}" ${selectedParentId === p.id ? 'selected' : ''}>📁 ${escapeHtml(p.name)}</option>`
    ),
  ].join('');

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="nb-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="nb-modal-title">
      <div class="modal-card modal-card--compact">
        <div class="modal-header">
          <h2 id="nb-modal-title">${modalHeading}</h2>
          <button type="button" class="icon-btn" id="btn-close-nb-modal" aria-label="Fechar">
            <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <form id="form-notebook-editor" class="modal-body">
          <div class="form-group">
            <label for="input-nb-name">Nome da pasta</label>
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
            <label for="select-nb-parent">Pasta mãe (para criar subpasta)</label>
            <select id="select-nb-parent" class="form-control" ${hasChildren ? 'disabled' : ''}>
              ${parentOptionsHtml}
            </select>
            <p class="form-hint">
              ${
                hasChildren
                  ? 'Esta pasta mãe já possui subpastas vinculadas e permanece no nível principal.'
                  : 'Deixe em "Nenhuma" para criar uma pasta mãe ou escolha uma pasta existente para criar uma subpasta dentro dela.'
              }
            </p>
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
            <label>Cor fixa da pasta</label>
            <div class="color-swatch-row color-swatch-row--folders" role="group" aria-label="Escolher cor fixa da pasta">
              ${buildFolderColorSwatchesHtml(selectedColor, 'data-color-choice')}
            </div>
            <p class="form-hint">Personalize a pasta mãe ou subpasta com uma das 10 cores fixas para reconhecimento rápido.</p>
          </div>

          <div id="nb-modal-error" class="alert-box alert-box--danger is-hidden" role="alert"></div>
        </form>

        <div class="modal-footer modal-footer--split">
          <div>
            ${
              isEdit
                ? `<button type="button" class="btn btn--danger-ghost btn--sm" id="btn-delete-nb">Excluir pasta</button>`
                : ''
            }
          </div>
          <div style="display: flex; gap: 8px; align-items: center;">
            <button type="button" class="btn btn--secondary" id="btn-cancel-nb">Cancelar</button>
            <button type="submit" form="form-notebook-editor" class="btn btn--primary" id="btn-save-nb">
              ${isEdit ? 'Salvar pasta' : isSubfolder ? 'Criar subpasta' : 'Criar pasta'}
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

  const titleEl = modalRoot.querySelector('#nb-modal-title');
  const nameInput = modalRoot.querySelector('#input-nb-name');
  const parentSelect = modalRoot.querySelector('#select-nb-parent');
  const descInput = modalRoot.querySelector('#input-nb-desc');
  const errorBox = modalRoot.querySelector('#nb-modal-error');
  const saveBtn = modalRoot.querySelector('#btn-save-nb');
  const deleteBtn = modalRoot.querySelector('#btn-delete-nb');

  modalRoot.querySelector('#btn-close-nb-modal')?.addEventListener('click', close);
  modalRoot.querySelector('#btn-cancel-nb')?.addEventListener('click', close);
  modalRoot.querySelector('#nb-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'nb-modal-backdrop' && !saving) close();
  });

  parentSelect?.addEventListener('change', (e) => {
    selectedParentId = e.target.value || '';
    const sub = Boolean(selectedParentId);
    if (!isEdit && titleEl && saveBtn) {
      titleEl.textContent = sub ? 'Criar nova subpasta' : 'Criar nova pasta';
      saveBtn.textContent = sub ? 'Criar subpasta' : 'Criar pasta';
    }
  });

  modalRoot.querySelectorAll('[data-color-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedColor = btn.getAttribute('data-color-choice') || 'green';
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
        errorBox.textContent = err?.message || 'Erro ao excluir pasta.';
        errorBox.classList.remove('is-hidden');
      }
    });
  }

  modalRoot.querySelector('#form-notebook-editor')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;

    const cleanName = nameInput.value.trim();
    if (!cleanName) {
      errorBox.textContent = 'Digite um nome para a pasta.';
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
        parentId: hasChildren ? '' : selectedParentId,
      });
      close();
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = isEdit ? 'Salvar pasta' : selectedParentId ? 'Criar subpasta' : 'Criar pasta';
      errorBox.textContent = err?.message || 'Erro ao salvar pasta.';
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
