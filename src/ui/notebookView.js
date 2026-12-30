/**
 * Aba 3 — Caderno de Notas Consolidado com Cadernos Personalizados
 *
 * Funcionalidades:
 * - Criar, editar e excluir Cadernos temáticos (ex.: Bioquímica, Clínica, Esportiva).
 * - Adicionar nova nota livre diretamente ao caderno selecionado ("+ Nova nota").
 * - Adicionar/mover qualquer grifo ou nota para um caderno diretamente no card.
 * - Excluir qualquer grifo/nota diretamente no card (com confirmação segura em 2 cliques).
 * - Filtrar por Caderno, Documento, Cor, Só com nota e Palavra-chave.
 * - Retorno direto para a página exata do PDF no leitor.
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

function formatTimestamp(ts) {
  if (!ts) return '';
  let ms = 0;
  if (typeof ts.toMillis === 'function') {
    ms = ts.toMillis();
  } else if (typeof ts.seconds === 'number') {
    ms = ts.seconds * 1000;
  } else if (typeof ts === 'number') {
    ms = ts;
  }
  if (!ms) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return '';
  }
}

function getColorInfo(colorId) {
  return HIGHLIGHT_COLORS.find((c) => c.id === colorId) || HIGHLIGHT_COLORS[0];
}

function highlightMatchText(text, query) {
  const safe = escapeHtml(text || '');
  const trimmed = String(query || '').trim();
  if (!trimmed) return safe;
  const escapedQuery = escapeHtml(trimmed).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    const regex = new RegExp(`(${escapedQuery})`, 'gi');
    return safe.replace(regex, '<mark class="search-hit">$1</mark>');
  } catch {
    return safe;
  }
}

export function createNotebookView(container, callbacks) {
  let selectedNotebookId = 'all'; // 'all' | 'unassigned' | <notebookId>
  let selectedDocId = 'all';
  let selectedColor = 'all';
  let keyword = '';
  let onlyWithNotes = false;
  let confirmingDeleteId = null;

  function resolveDocName(fileId, state) {
    if (fileId === '__manual__') return 'Nota do caderno';
    const fromDrive = (state.files || []).find((f) => f.id === fileId);
    if (fromDrive?.name) return fromDrive.name;
    const fromProgress = state.progressMap?.[fileId];
    if (fromProgress?.fileName) return fromProgress.fileName;
    if (fileId?.startsWith('local_')) {
      return fileId.replace(/^local_/, '').replace(/_\d+$/, '');
    }
    return `Documento (${String(fileId || '').slice(0, 10)})`;
  }

  function buildCardsMarkup(filtered, state) {
    const notebooks = Array.isArray(state.notebooks) ? state.notebooks : [];
    const totalCount = (state.highlights || []).length;

    if (totalCount === 0) {
      return `
        <div class="state-surface">
          <div class="state-surface__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          </div>
          <h2>Seu caderno ainda está vazio</h2>
          <p>Crie um caderno temático, adicione notas livres ou selecione trechos de um PDF no <strong>Leitor</strong> para grifar e vincular anotações.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-empty-add-note">+ Nova nota</button>
            <button type="button" class="btn btn--secondary" id="btn-notebook-library">Ir para a Biblioteca</button>
          </div>
        </div>
      `;
    }

    if (filtered.length === 0) {
      return `
        <div class="state-surface">
          <h2>Nenhum item corresponde aos filtros</h2>
          <p>Tente trocar de caderno, limpar a busca ou adicionar uma nova nota neste caderno.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-empty-add-note">+ Adicionar nota aqui</button>
            <button type="button" class="btn btn--secondary" id="btn-reset-notebook-filters">Limpar filtros</button>
          </div>
        </div>
      `;
    }

    return `<div class="notebook-list">${filtered
      .map((hl) => {
        const colorInfo = getColorInfo(hl.color);
        const isManual = hl.entryType === 'manual' || hl.fileId === '__manual__';
        const docName = resolveDocName(hl.fileId, state);
        const dateStr = formatTimestamp(hl.updatedAt || hl.createdAt);
        const isLocal = String(hl.fileId || '').startsWith('local_');
        const assignedNbId = hl.notebookId || '';
        const isConfirming = confirmingDeleteId === hl.id;

        const assignOptions = [
          `<option value="" ${!assignedNbId ? 'selected' : ''}>+ Adicionar ao caderno...</option>`,
          ...notebooks.map(
            (nb) =>
              `<option value="${escapeHtml(nb.id)}" ${assignedNbId === nb.id ? 'selected' : ''}>Caderno: ${escapeHtml(nb.name)}</option>`
          ),
        ].join('');

        return `
          <article class="notebook-card notebook-card--${escapeHtml(colorInfo.id)}">
            <header class="notebook-card__header">
              <div class="notebook-card__source">
                <span class="color-dot color-dot--${escapeHtml(colorInfo.id)}" aria-hidden="true"></span>
                <span class="notebook-card__doc" title="${escapeHtml(docName)}">${highlightMatchText(docName, keyword)}</span>
              </div>
              <div class="notebook-card__badges">
                ${
                  isManual
                    ? '<span class="page-pill">Nota livre</span>'
                    : `<span class="page-pill">Pág. ${Number(hl.pageNumber) || 1}</span>`
                }
                ${isLocal ? '<span class="stage-tag">Local</span>' : ''}
              </div>
            </header>

            <blockquote class="notebook-card__quote">
              ${isManual ? highlightMatchText(hl.selectedText, keyword) : `“${highlightMatchText(hl.selectedText, keyword)}”`}
            </blockquote>

            ${
              hl.note && hl.note.trim()
                ? `
              <div class="notebook-card__note">
                <span class="notebook-card__note-label">${isManual ? 'Anotação' : 'Nota vinculada'}</span>
                <p>${highlightMatchText(hl.note, keyword)}</p>
              </div>
            `
                : ''
            }

            <div class="notebook-card__assign-row">
              <label class="sr-only" for="assign-nb-${escapeHtml(hl.id)}">Caderno deste item</label>
              <select
                id="assign-nb-${escapeHtml(hl.id)}"
                class="notebook-assign-select"
                data-assign-hl-id="${escapeHtml(hl.id)}"
                title="Adicionar ou mover para um caderno"
              >
                ${assignOptions}
              </select>
            </div>

            <footer class="notebook-card__footer">
              <span class="notebook-card__meta">
                ${escapeHtml(colorInfo.label)}${dateStr ? ` · ${escapeHtml(dateStr)}` : ''}
              </span>
              <div class="notebook-card__actions">
                <button
                  type="button"
                  class="btn btn--danger-ghost btn--sm ${isConfirming ? 'is-confirming' : ''}"
                  data-delete-hl-id="${escapeHtml(hl.id)}"
                >
                  ${isConfirming ? 'Confirmar?' : 'Excluir'}
                </button>
                <button type="button" class="btn btn--ghost btn--sm" data-edit-hl-id="${escapeHtml(hl.id)}">
                  ${hl.note && hl.note.trim() ? 'Editar' : '+ Nota'}
                </button>
                ${
                  !isManual
                    ? `<button type="button" class="btn btn--primary btn--sm" data-jump-hl-id="${escapeHtml(hl.id)}">Ir para pág. ${Number(hl.pageNumber) || 1}</button>`
                    : ''
                }
              </div>
            </footer>
          </article>
        `;
      })
      .join('')}</div>`;
  }

  function filterHighlights(state) {
    const allHighlights = Array.isArray(state.highlights) ? state.highlights : [];
    const notebooks = Array.isArray(state.notebooks) ? state.notebooks : [];
    const validNbIds = new Set(notebooks.map((n) => n.id));
    const q = keyword.trim().toLowerCase();

    return allHighlights.filter((hl) => {
      const nbId = hl.notebookId && validNbIds.has(hl.notebookId) ? hl.notebookId : '';
      if (selectedNotebookId === 'unassigned' && nbId) return false;
      if (selectedNotebookId !== 'all' && selectedNotebookId !== 'unassigned' && nbId !== selectedNotebookId) {
        return false;
      }
      if (selectedDocId !== 'all' && hl.fileId !== selectedDocId) return false;
      if (selectedColor !== 'all' && (hl.color || 'yellow') !== selectedColor) return false;
      if (onlyWithNotes && !(hl.note && hl.note.trim())) return false;
      if (q) {
        const docName = resolveDocName(hl.fileId, state).toLowerCase();
        const textMatch = (hl.selectedText || '').toLowerCase().includes(q);
        const noteMatch = (hl.note || '').toLowerCase().includes(q);
        if (!textMatch && !noteMatch && !docName.includes(q)) return false;
      }
      return true;
    });
  }

  function render(state) {
    const allHighlights = Array.isArray(state.highlights) ? state.highlights : [];
    const notebooks = Array.isArray(state.notebooks) ? state.notebooks : [];
    const validNbIds = new Set(notebooks.map((n) => n.id));

    if (
      selectedNotebookId !== 'all' &&
      selectedNotebookId !== 'unassigned' &&
      !validNbIds.has(selectedNotebookId)
    ) {
      selectedNotebookId = 'all';
    }

    const totalCount = allHighlights.length;
    const notesCount = allHighlights.filter((h) => h.note && h.note.trim().length > 0).length;
    const unassignedCount = allHighlights.filter((h) => !h.notebookId || !validNbIds.has(h.notebookId)).length;

    const nbCounts = new Map();
    for (const hl of allHighlights) {
      if (hl.notebookId && validNbIds.has(hl.notebookId)) {
        nbCounts.set(hl.notebookId, (nbCounts.get(hl.notebookId) || 0) + 1);
      }
    }

    const docMap = new Map();
    for (const hl of allHighlights) {
      if (!hl.fileId || hl.fileId === '__manual__') continue;
      if (!docMap.has(hl.fileId)) {
        docMap.set(hl.fileId, resolveDocName(hl.fileId, state));
      }
    }
    if (selectedDocId !== 'all' && !docMap.has(selectedDocId)) {
      selectedDocId = 'all';
    }

    const filtered = filterHighlights(state);
    const activeNotebook = notebooks.find((n) => n.id === selectedNotebookId) || null;

    const shelfPillsHtml = [
      `<button type="button" class="notebook-shelf-pill ${selectedNotebookId === 'all' ? 'is-active' : ''}" data-select-nb="all">Todos <span>${totalCount}</span></button>`,
      `<button type="button" class="notebook-shelf-pill ${selectedNotebookId === 'unassigned' ? 'is-active' : ''}" data-select-nb="unassigned">Sem caderno <span>${unassignedCount}</span></button>`,
      ...notebooks.map((nb) => {
        const count = nbCounts.get(nb.id) || 0;
        return `
          <button type="button" class="notebook-shelf-pill ${selectedNotebookId === nb.id ? 'is-active' : ''}" data-select-nb="${escapeHtml(nb.id)}">
            <span class="color-dot color-dot--${escapeHtml(nb.color || 'green')}" aria-hidden="true"></span>
            ${escapeHtml(nb.name)}
            <span>${count}</span>
          </button>
        `;
      }),
    ].join('');

    const docOptionsHtml = Array.from(docMap.entries())
      .sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'))
      .map(
        ([id, name]) =>
          `<option value="${escapeHtml(id)}" ${selectedDocId === id ? 'selected' : ''}>${escapeHtml(name)}</option>`
      )
      .join('');

    const colorFilterPillsHtml = [
      `<button type="button" class="filter-pill ${selectedColor === 'all' ? 'is-active' : ''}" data-filter-color="all">Todas</button>`,
      ...HIGHLIGHT_COLORS.map(
        (c) => `
        <button type="button" class="filter-pill ${selectedColor === c.id ? 'is-active' : ''}" data-filter-color="${c.id}" title="${escapeHtml(c.meaning)}">
          <span class="color-dot color-dot--${c.id}" aria-hidden="true"></span>
          <span>${escapeHtml(c.label)}</span>
        </button>
      `
      ),
    ].join('');

    container.innerHTML = `
      <div class="page-container">
        <div class="library-hero">
          <div class="library-hero__top">
            <div>
              <h2 class="section-heading">Caderno de Notas</h2>
              <p class="section-lead">Organize seus grifos e anotações em cadernos temáticos sincronizados.</p>
            </div>
            <div class="notebook-top-actions">
              <button type="button" class="btn btn--secondary btn--sm" id="btn-create-notebook">
                + Criar caderno
              </button>
              <button type="button" class="btn btn--primary btn--sm" id="btn-add-manual-note">
                + Nova nota
              </button>
            </div>
          </div>
          <div class="status-row">
            <span class="status-pill ${state.user ? 'status-pill--ok' : ''}">
              <span class="status-pill__dot" aria-hidden="true"></span>
              ${notebooks.length} ${notebooks.length === 1 ? 'caderno' : 'cadernos'} · ${totalCount} ${totalCount === 1 ? 'item' : 'itens'} · ${notesCount} ${notesCount === 1 ? 'nota' : 'notas'}
            </span>
          </div>
        </div>

        <!-- Prateleira de Cadernos -->
        <div class="notebook-shelf" role="tablist" aria-label="Cadernos temáticos">
          ${shelfPillsHtml}
        </div>

        ${
          activeNotebook
            ? `
          <div class="active-notebook-bar">
            <div class="active-notebook-bar__info">
              <span class="color-dot color-dot--${escapeHtml(activeNotebook.color || 'green')}" aria-hidden="true"></span>
              <strong>${escapeHtml(activeNotebook.name)}</strong>
              ${activeNotebook.description ? `<span class="active-notebook-bar__desc">— ${escapeHtml(activeNotebook.description)}</span>` : ''}
            </div>
            <button type="button" class="btn btn--ghost btn--sm" id="btn-edit-active-notebook">Editar / Excluir caderno</button>
          </div>
        `
            : ''
        }

        <div class="notebook-filters">
          <div class="notebook-filters__row">
            <div class="search-field">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              <input
                type="search"
                id="filter-notebook-query"
                placeholder="Buscar nos grifos, notas ou nome do documento..."
                value="${escapeHtml(keyword)}"
                aria-label="Buscar por palavra-chave no Caderno"
              />
            </div>

            <select id="filter-notebook-doc" class="form-control notebook-doc-select" aria-label="Filtrar por documento">
              <option value="all" ${selectedDocId === 'all' ? 'selected' : ''}>Todos os documentos (${docMap.size})</option>
              ${docOptionsHtml}
            </select>

            <label class="notebook-toggle">
              <input type="checkbox" id="filter-notebook-only-notes" ${onlyWithNotes ? 'checked' : ''} />
              <span>Só com nota</span>
            </label>
          </div>

          <div class="filter-pills-row" role="group" aria-label="Filtrar por cor do grifo">
            ${colorFilterPillsHtml}
          </div>
        </div>

        <div id="notebook-results-root">${buildCardsMarkup(filtered, state)}</div>
      </div>
    `;

    function bindResultButtons(rootEl) {
      rootEl.querySelector('#btn-reset-notebook-filters')?.addEventListener('click', () => {
        selectedNotebookId = 'all';
        selectedDocId = 'all';
        selectedColor = 'all';
        keyword = '';
        onlyWithNotes = false;
        confirmingDeleteId = null;
        render(state);
      });

      rootEl.querySelector('#btn-notebook-library')?.addEventListener('click', () => {
        callbacks.onGoToLibrary?.();
      });

      rootEl.querySelector('#btn-empty-add-note')?.addEventListener('click', () => {
        const defaultNb =
          selectedNotebookId !== 'all' && selectedNotebookId !== 'unassigned' ? selectedNotebookId : '';
        callbacks.onCreateManualNote?.(defaultNb);
      });

      rootEl.querySelectorAll('[data-assign-hl-id]').forEach((selectEl) => {
        selectEl.addEventListener('change', async (e) => {
          const id = selectEl.getAttribute('data-assign-hl-id');
          const nextNbId = e.target.value;
          const target = allHighlights.find((h) => h.id === id);
          if (target) {
            await callbacks.onAssignHighlightToNotebook?.(target, nextNbId);
          }
        });
      });

      rootEl.querySelectorAll('[data-delete-hl-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-delete-hl-id');
          if (confirmingDeleteId !== id) {
            // Reseta qualquer outro botão que estivesse em modo de confirmação
            rootEl.querySelectorAll('[data-delete-hl-id].is-confirming').forEach((other) => {
              other.classList.remove('is-confirming');
              other.textContent = 'Excluir';
            });
            confirmingDeleteId = id;
            btn.classList.add('is-confirming');
            btn.textContent = 'Confirmar?';
            return;
          }
          confirmingDeleteId = null;
          btn.disabled = true;
          btn.textContent = 'Excluindo...';
          await callbacks.onDeleteHighlight?.(id);
        });
      });

      rootEl.querySelectorAll('[data-edit-hl-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-edit-hl-id');
          const target = allHighlights.find((h) => h.id === id);
          if (target) {
            callbacks.onEditHighlight?.(target, {
              id: target.fileId,
              name: resolveDocName(target.fileId, state),
            });
          }
        });
      });

      rootEl.querySelectorAll('[data-jump-hl-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-jump-hl-id');
          const target = allHighlights.find((h) => h.id === id);
          if (target) {
            callbacks.onJumpToHighlight?.(target, resolveDocName(target.fileId, state));
          }
        });
      });
    }

    const resultsRoot = container.querySelector('#notebook-results-root');
    if (resultsRoot) bindResultButtons(resultsRoot);

    container.querySelector('#btn-create-notebook')?.addEventListener('click', () => {
      callbacks.onCreateNotebook?.();
    });

    container.querySelector('#btn-add-manual-note')?.addEventListener('click', () => {
      const defaultNb =
        selectedNotebookId !== 'all' && selectedNotebookId !== 'unassigned' ? selectedNotebookId : '';
      callbacks.onCreateManualNote?.(defaultNb);
    });

    container.querySelector('#btn-edit-active-notebook')?.addEventListener('click', () => {
      if (activeNotebook) callbacks.onEditNotebook?.(activeNotebook);
    });

    container.querySelectorAll('[data-select-nb]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedNotebookId = btn.getAttribute('data-select-nb') || 'all';
        confirmingDeleteId = null;
        render(state);
      });
    });

    const searchInput = container.querySelector('#filter-notebook-query');
    if (searchInput && resultsRoot) {
      searchInput.addEventListener('input', (e) => {
        keyword = e.target.value;
        confirmingDeleteId = null;
        resultsRoot.innerHTML = buildCardsMarkup(filterHighlights(state), state);
        bindResultButtons(resultsRoot);
      });
    }

    container.querySelector('#filter-notebook-doc')?.addEventListener('change', (e) => {
      selectedDocId = e.target.value;
      confirmingDeleteId = null;
      render(state);
    });

    container.querySelector('#filter-notebook-only-notes')?.addEventListener('change', (e) => {
      onlyWithNotes = e.target.checked;
      confirmingDeleteId = null;
      render(state);
    });

    container.querySelectorAll('[data-filter-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedColor = btn.getAttribute('data-filter-color') || 'all';
        confirmingDeleteId = null;
        render(state);
      });
    });
  }

  return {
    render,
    selectNotebook(notebookId) {
      selectedNotebookId = notebookId || 'all';
    },
  };
}
