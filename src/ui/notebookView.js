/**
 * Aba 3 — Caderno de Notas estilo Samsung Notes
 *
 * Funcionalidades:
 * - Menu lateral estilo Samsung Notes (drawer deslizante com ☰ no celular, sidebar fixa no PC/tablet):
 *   • Todas as notas, Sem aba, Lixeira (com restaurar / excluir definitivo)
 *   • Seção expansível "Pastas / Abas" com ícones de pasta coloridos, contador, "+ Nova aba" e "Excluir aba"
 *   • Atalho de "Configurações" no rodapé do menu
 * - Dentro de cada aba: sub-abas internas ("Tudo" | "Notas" | "Grifos de PDF"),
 *   botão "+ Nova nota" já vinculado à aba aberta, editar/excluir aba e excluir qualquer nota/grifo.
 * - Retorno direto para a página exata do PDF no leitor.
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

const FOLDER_ICON_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`;
const NOTEBOOK_ICON_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>`;
const TRASH_ICON_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>`;
const MENU_ICON_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>`;
const GEAR_ICON_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

export function createNotebookView(container, callbacks) {
  let selectedNotebookId = 'all'; // 'all' | 'unassigned' | 'trash' | <notebookId>
  let innerSubTab = 'all'; // 'all' | 'notes' | 'highlights'
  let selectedDocId = 'all';
  let selectedColor = 'all';
  let keyword = '';
  let sidebarOpenMobile = false;
  let sidebarCollapsedDesktop = false;
  let foldersExpanded = true;
  const collapsedParents = new Set();
  let confirmingDeleteId = null;
  let confirmingDeleteNbId = null;
  let confirmingEmptyTrash = false;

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

  function buildFolderTree(notebooks = []) {
    const byId = new Map(notebooks.map((n) => [n.id, n]));
    const roots = [];
    const childrenByParent = new Map();

    for (const nb of notebooks) {
      if (nb.parentId && byId.has(nb.parentId) && nb.parentId !== nb.id) {
        if (!childrenByParent.has(nb.parentId)) {
          childrenByParent.set(nb.parentId, []);
        }
        childrenByParent.get(nb.parentId).push(nb);
      } else {
        roots.push(nb);
      }
    }

    roots.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
    }

    return { byId, roots, childrenByParent };
  }

  function buildTrashMarkup(trashItems, state) {
    if (!trashItems || trashItems.length === 0) {
      return `
        <div class="state-surface">
          <div class="state-surface__icon">${TRASH_ICON_SVG}</div>
          <h2>A Lixeira está vazia</h2>
          <p>Notas e grifos excluídos aparecem aqui para você restaurar se precisar ou apagar definitivamente.</p>
        </div>
      `;
    }

    return `<div class="notebook-list">${trashItems
      .map((item) => {
        const colorInfo = getColorInfo(item.color);
        const isManual = item.entryType === 'manual' || item.fileId === '__manual__';
        const docName = resolveDocName(item.fileId, state);
        const deletedStr = formatTimestamp(item.deletedAt || item.updatedAt);

        return `
          <article class="notebook-card notebook-card--${escapeHtml(colorInfo.id)} notebook-card--trashed">
            <header class="notebook-card__header">
              <div class="notebook-card__source">
                <span class="color-dot color-dot--${escapeHtml(colorInfo.id)}" aria-hidden="true"></span>
                <span class="notebook-card__doc">${escapeHtml(docName)}</span>
              </div>
              <div class="notebook-card__badges">
                <span class="stage-tag">Na Lixeira</span>
              </div>
            </header>

            <blockquote class="notebook-card__quote">
              ${isManual ? escapeHtml(item.selectedText) : `“${escapeHtml(item.selectedText)}”`}
            </blockquote>

            ${
              item.note && item.note.trim()
                ? `<div class="notebook-card__note"><span class="notebook-card__note-label">Anotação</span><p>${escapeHtml(item.note)}</p></div>`
                : ''
            }

            <footer class="notebook-card__footer">
              <span class="notebook-card__meta">Excluído${deletedStr ? ` · ${escapeHtml(deletedStr)}` : ''}</span>
              <div class="notebook-card__actions">
                <button type="button" class="btn btn--danger-ghost btn--sm" data-perm-delete-trash="${escapeHtml(item.id)}">
                  Apagar de vez
                </button>
                <button type="button" class="btn btn--primary btn--sm" data-restore-trash="${escapeHtml(item.id)}">
                  Restaurar
                </button>
              </div>
            </footer>
          </article>
        `;
      })
      .join('')}</div>`;
  }

  function buildCardsMarkup(filtered, state) {
    const notebooks = Array.isArray(state.notebooks) ? state.notebooks : [];
    const nbById = new Map(notebooks.map((n) => [n.id, n]));
    const totalCount = (state.highlights || []).length;

    if (selectedNotebookId === 'trash') {
      return buildTrashMarkup(state.trashItems || [], state);
    }

    if (totalCount === 0) {
      return `
        <div class="state-surface">
          <div class="state-surface__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          </div>
          <h2>Seu caderno ainda está vazio</h2>
          <p>Crie pastas e subpastas coloridas no menu lateral (ex.: <strong>Patologia</strong>, <strong>Farmacologia</strong>, <strong>Nutrição Clínica</strong>), adicione notas com fotos/S-Pen ou grife trechos no <strong>Leitor</strong>.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-empty-add-note">+ Nova nota</button>
            <button type="button" class="btn btn--secondary" id="btn-empty-create-tab">+ Criar pasta</button>
          </div>
        </div>
      `;
    }

    if (filtered.length === 0) {
      return `
        <div class="state-surface">
          <h2>Nenhuma nota nesta visualização</h2>
          <p>Adicione uma nova nota diretamente nesta pasta ou limpe os filtros de busca.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-empty-add-note">+ Adicionar nota nesta pasta</button>
            <button type="button" class="btn btn--secondary" id="btn-reset-notebook-filters">Limpar filtros</button>
          </div>
        </div>
      `;
    }

    const richMetaMap = state.richNoteMeta || {};

    return `<div class="notebook-list">${filtered
      .map((hl) => {
        const colorInfo = getColorInfo(hl.color);
        const isManual = hl.entryType === 'manual' || hl.fileId === '__manual__';
        const docName = resolveDocName(hl.fileId, state);
        const dateStr = formatTimestamp(hl.updatedAt || hl.createdAt);
        const isLocal = String(hl.fileId || '').startsWith('local_');
        const assignedNbId = hl.notebookId || '';
        const assignedNb = assignedNbId ? nbById.get(assignedNbId) : null;
        const isConfirming = confirmingDeleteId === hl.id;
        const richMeta = richMetaMap[hl.id] || null;

        const assignOptions = buildHierarchicalFolderOptions(notebooks, assignedNbId, {
          emptyLabel: 'Sem pasta (solta)',
        });

        const showSubfolderPill =
          assignedNb &&
          selectedNotebookId !== assignedNb.id &&
          assignedNb.parentId === selectedNotebookId;

        return `
          <article class="notebook-card notebook-card--${escapeHtml(colorInfo.id)} ${isManual ? 'notebook-card--manual' : ''}">
            <header class="notebook-card__header">
              <div class="notebook-card__source">
                <span class="color-dot color-dot--${escapeHtml(colorInfo.id)}" aria-hidden="true"></span>
                <span class="notebook-card__doc" title="${escapeHtml(docName)}">${highlightMatchText(docName, keyword)}</span>
              </div>
              <div class="notebook-card__badges">
                ${showSubfolderPill ? `<span class="stage-tag">↳ ${escapeHtml(assignedNb.name)}</span>` : ''}
                ${richMeta?.photoCount > 0 ? `<span class="stage-tag stage-tag--cached">📷 ${richMeta.photoCount}</span>` : ''}
                ${richMeta?.hasInk ? '<span class="stage-tag stage-tag--cached">✏️ S-Pen</span>' : ''}
                ${
                  isManual
                    ? '<span class="page-pill">Nota</span>'
                    : `<span class="page-pill">Pág. ${Number(hl.pageNumber) || 1}</span>`
                }
                ${isLocal ? '<span class="stage-tag">Local</span>' : ''}
              </div>
            </header>

            <blockquote class="notebook-card__quote" ${isManual ? `data-open-manual-id="${escapeHtml(hl.id)}" style="cursor:pointer;"` : ''}>
              ${isManual ? highlightMatchText(hl.selectedText, keyword) : `“${highlightMatchText(hl.selectedText, keyword)}”`}
            </blockquote>

            ${
              hl.note && hl.note.trim()
                ? `
              <div class="notebook-card__note" ${isManual ? `data-open-manual-id="${escapeHtml(hl.id)}" style="cursor:pointer;"` : ''}>
                <span class="notebook-card__note-label">${isManual ? 'Anotação' : 'Nota vinculada'}</span>
                <p>${highlightMatchText(hl.note, keyword)}</p>
              </div>
            `
                : ''
            }

            ${
              richMeta?.firstPhotoUrl
                ? `
              <button type="button" class="notebook-card__ink-preview notebook-card__photo-preview" data-open-manual-id="${escapeHtml(hl.id)}" title="Abrir nota com foto anexada">
                <img src="${escapeHtml(richMeta.firstPhotoUrl)}" alt="Foto anexada na nota" loading="lazy" />
              </button>
            `
                : ''
            }

            ${
              richMeta?.inkDataUrl
                ? `
              <button type="button" class="notebook-card__ink-preview" data-open-manual-id="${escapeHtml(hl.id)}" title="Abrir nota com escrita S-Pen">
                <img src="${escapeHtml(richMeta.inkDataUrl)}" alt="Prévia da escrita S-Pen" loading="lazy" />
              </button>
            `
                : ''
            }

            <div class="notebook-card__assign-row">
              <label class="sr-only" for="assign-nb-${escapeHtml(hl.id)}">Mover para pasta</label>
              <select
                id="assign-nb-${escapeHtml(hl.id)}"
                class="notebook-assign-select"
                data-assign-hl-id="${escapeHtml(hl.id)}"
                title="Mover nota ou grifo para outra pasta"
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
                  ${isManual ? 'Abrir / Editar' : hl.note && hl.note.trim() ? 'Editar' : '+ Nota'}
                </button>
                ${
                  !isManual
                    ? `<button type="button" class="btn btn--primary btn--sm" data-jump-hl-id="${escapeHtml(hl.id)}">Pág. ${Number(hl.pageNumber) || 1}</button>`
                    : ''
                }
              </div>
            </footer>
          </article>
        `;
      })
      .join('')}</div>`;
  }

  function getScopeHighlights(state) {
    const allHighlights = Array.isArray(state.highlights) ? state.highlights : [];
    const notebooks = Array.isArray(state.notebooks) ? state.notebooks : [];
    const validNbIds = new Set(notebooks.map((n) => n.id));
    const descendantIds = new Set();

    if (selectedNotebookId !== 'all' && selectedNotebookId !== 'unassigned' && selectedNotebookId !== 'trash') {
      descendantIds.add(selectedNotebookId);
      for (const nb of notebooks) {
        if (nb.parentId === selectedNotebookId) {
          descendantIds.add(nb.id);
        }
      }
    }

    return allHighlights.filter((hl) => {
      const nbId = hl.notebookId && validNbIds.has(hl.notebookId) ? hl.notebookId : '';
      if (selectedNotebookId === 'unassigned') return !nbId;
      if (selectedNotebookId !== 'all' && selectedNotebookId !== 'trash') {
        return descendantIds.has(nbId);
      }
      return true;
    });
  }

  function filterHighlights(state) {
    if (selectedNotebookId === 'trash') return [];
    const scoped = getScopeHighlights(state);
    const q = keyword.trim().toLowerCase();

    return scoped.filter((hl) => {
      const isManual = hl.entryType === 'manual' || hl.fileId === '__manual__';
      const hasNote = Boolean(hl.note && hl.note.trim());
      if (innerSubTab === 'notes' && !(isManual || hasNote)) return false;
      if (innerSubTab === 'highlights' && isManual) return false;
      if (selectedDocId !== 'all' && hl.fileId !== selectedDocId) return false;
      if (selectedColor !== 'all' && (hl.color || 'yellow') !== selectedColor) return false;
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
    const trashItems = Array.isArray(state.trashItems) ? state.trashItems : [];
    const { byId: nbById, roots, childrenByParent } = buildFolderTree(notebooks);
    const validNbIds = new Set(notebooks.map((n) => n.id));

    if (
      selectedNotebookId !== 'all' &&
      selectedNotebookId !== 'unassigned' &&
      selectedNotebookId !== 'trash' &&
      !validNbIds.has(selectedNotebookId)
    ) {
      selectedNotebookId = 'all';
    }

    const totalCount = allHighlights.length;
    const unassignedCount = allHighlights.filter((h) => !h.notebookId || !validNbIds.has(h.notebookId)).length;
    const inFoldersCount = totalCount - unassignedCount;

    const nbCounts = new Map();
    for (const hl of allHighlights) {
      if (hl.notebookId && validNbIds.has(hl.notebookId)) {
        nbCounts.set(hl.notebookId, (nbCounts.get(hl.notebookId) || 0) + 1);
      }
    }

    const scopedItems = selectedNotebookId === 'trash' ? [] : getScopeHighlights(state);
    const subNotesCount = scopedItems.filter(
      (h) => h.entryType === 'manual' || h.fileId === '__manual__' || (h.note && h.note.trim())
    ).length;
    const subHighlightsCount = scopedItems.filter(
      (h) => !(h.entryType === 'manual' || h.fileId === '__manual__')
    ).length;

    const docMap = new Map();
    for (const hl of scopedItems) {
      if (!hl.fileId || hl.fileId === '__manual__') continue;
      if (!docMap.has(hl.fileId)) {
        docMap.set(hl.fileId, resolveDocName(hl.fileId, state));
      }
    }
    if (selectedDocId !== 'all' && !docMap.has(selectedDocId)) {
      selectedDocId = 'all';
    }

    const filtered = filterHighlights(state);
    const activeNotebook = nbById.get(selectedNotebookId) || null;
    const activeParentNotebook =
      activeNotebook?.parentId && nbById.has(activeNotebook.parentId)
        ? nbById.get(activeNotebook.parentId)
        : null;
    const activeIsRootFolder = Boolean(activeNotebook && !activeParentNotebook);

    const activeViewTitle =
      selectedNotebookId === 'all'
        ? 'Todas as notas'
        : selectedNotebookId === 'unassigned'
          ? 'Sem pasta'
          : selectedNotebookId === 'trash'
            ? 'Lixeira'
            : activeNotebook?.name || 'Pasta';

    const sidebarFoldersHtml =
      roots.length > 0
        ? roots
            .map((root) => {
              const children = childrenByParent.get(root.id) || [];
              const ownCount = nbCounts.get(root.id) || 0;
              const childrenTotalCount = children.reduce((sum, c) => sum + (nbCounts.get(c.id) || 0), 0);
              const totalRootCount = ownCount + childrenTotalCount;
              const isActive = selectedNotebookId === root.id;
              const isConfirmingNb = confirmingDeleteNbId === root.id;
              const isExpanded = !collapsedParents.has(root.id);

              const childrenHtml =
                children.length > 0 && isExpanded
                  ? `
                <div class="sn-subfolder-list">
                  ${children
                    .map((sub) => {
                      const subCount = nbCounts.get(sub.id) || 0;
                      const isSubActive = selectedNotebookId === sub.id;
                      const isConfirmingSub = confirmingDeleteNbId === sub.id;
                      return `
                        <div class="sn-folder-row sn-folder-row--sub ${isSubActive ? 'is-active' : ''}">
                          <button
                            type="button"
                            class="sn-nav-item sn-nav-item--folder sn-nav-item--subfolder ${isSubActive ? 'is-active' : ''}"
                            data-select-nb="${escapeHtml(sub.id)}"
                          >
                            <span class="sn-subfolder-branch" aria-hidden="true">↳</span>
                            <span class="sn-folder-icon sn-folder-icon--${escapeHtml(sub.color || root.color || 'green')}">${FOLDER_ICON_SVG}</span>
                            <span class="sn-nav-label">${escapeHtml(sub.name)}</span>
                            <span class="sn-nav-count">${subCount}</span>
                          </button>
                          <button
                            type="button"
                            class="sn-folder-del-btn ${isConfirmingSub ? 'is-confirming' : ''}"
                            data-sidebar-delete-nb="${escapeHtml(sub.id)}"
                            title="${isConfirmingSub ? 'Clique novamente para excluir esta subpasta' : `Excluir subpasta ${escapeHtml(sub.name)}`}"
                            aria-label="Excluir subpasta ${escapeHtml(sub.name)}"
                          >
                            ${isConfirmingSub ? 'OK?' : TRASH_ICON_SVG}
                          </button>
                        </div>
                      `;
                    })
                    .join('')}
                </div>
              `
                  : '';

              return `
                <div class="sn-folder-group">
                  <div class="sn-folder-row sn-folder-row--parent sn-folder-accent--${escapeHtml(root.color || 'green')} ${isActive ? 'is-active' : ''}">
                    ${
                      children.length > 0
                        ? `<button type="button" class="sn-tree-toggle" data-toggle-parent="${escapeHtml(root.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}" title="${isExpanded ? 'Recolher subpastas' : 'Expandir subpastas'}">
                            <span class="sn-chevron ${isExpanded ? 'is-open' : ''}" aria-hidden="true">›</span>
                          </button>`
                        : `<span class="sn-tree-spacer" aria-hidden="true"></span>`
                    }
                    <button
                      type="button"
                      class="sn-nav-item sn-nav-item--folder ${isActive ? 'is-active' : ''}"
                      data-select-nb="${escapeHtml(root.id)}"
                    >
                      <span class="sn-folder-icon sn-folder-icon--${escapeHtml(root.color || 'green')}">${FOLDER_ICON_SVG}</span>
                      <span class="sn-nav-label">${escapeHtml(root.name)}</span>
                      <span class="sn-nav-count">${totalRootCount}</span>
                    </button>
                    <button
                      type="button"
                      class="sn-folder-add-sub-btn"
                      data-create-subnb="${escapeHtml(root.id)}"
                      title="Criar subpasta em ${escapeHtml(root.name)}"
                      aria-label="Criar subpasta em ${escapeHtml(root.name)}"
                    >+</button>
                    <button
                      type="button"
                      class="sn-folder-del-btn ${isConfirmingNb ? 'is-confirming' : ''}"
                      data-sidebar-delete-nb="${escapeHtml(root.id)}"
                      title="${isConfirmingNb ? 'Clique novamente para excluir esta pasta' : `Excluir pasta ${escapeHtml(root.name)}`}"
                      aria-label="Excluir pasta ${escapeHtml(root.name)}"
                    >
                      ${isConfirmingNb ? 'OK?' : TRASH_ICON_SVG}
                    </button>
                  </div>
                  ${childrenHtml}
                </div>
              `;
            })
            .join('')
        : `<p class="sn-empty-folders">Nenhuma pasta criada ainda. Toque em <strong>+ Nova pasta</strong> abaixo.</p>`;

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
      <div class="sn-layout ${sidebarOpenMobile ? 'is-sidebar-open' : ''} ${sidebarCollapsedDesktop ? 'is-sidebar-collapsed' : ''}">
        <div class="sn-backdrop" id="sn-sidebar-backdrop" aria-hidden="true"></div>

        <!-- Menu Lateral Slidebar estilo Samsung Notes (cores do tema do app) -->
        <aside class="sn-sidebar" id="sn-sidebar" aria-label="Pastas do Caderno">
          <div class="sn-sidebar__top">
            <button type="button" class="sn-icon-btn" id="btn-sn-close-sidebar" aria-label="Recolher menu lateral" title="Recolher menu lateral">
              ${MENU_ICON_SVG}
            </button>
            <button type="button" class="sn-add-folder-pill" id="btn-create-notebook-sidebar">
              + Nova pasta
            </button>
          </div>

          <nav class="sn-nav">
            <button type="button" class="sn-nav-item ${selectedNotebookId === 'all' ? 'is-active' : ''}" data-select-nb="all">
              <span class="sn-nav-icon">${NOTEBOOK_ICON_SVG}</span>
              <span class="sn-nav-label">Todas as notas</span>
              <span class="sn-nav-count">${totalCount}</span>
            </button>

            <button type="button" class="sn-nav-item ${selectedNotebookId === 'unassigned' ? 'is-active' : ''}" data-select-nb="unassigned">
              <span class="sn-nav-icon">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              </span>
              <span class="sn-nav-label">Sem pasta</span>
              <span class="sn-nav-count">${unassignedCount}</span>
            </button>

            <button type="button" class="sn-nav-item ${selectedNotebookId === 'trash' ? 'is-active' : ''}" data-select-nb="trash">
              <span class="sn-nav-icon">${TRASH_ICON_SVG}</span>
              <span class="sn-nav-label">Lixeira</span>
              ${trashItems.length > 0 ? `<span class="sn-nav-count">${trashItems.length}</span>` : ''}
            </button>

            <hr class="sn-divider" />

            <button type="button" class="sn-section-toggle" id="btn-sn-toggle-folders" aria-expanded="${foldersExpanded ? 'true' : 'false'}">
              <span class="sn-chevron ${foldersExpanded ? 'is-open' : ''}" aria-hidden="true">›</span>
              <span class="sn-nav-icon">${FOLDER_ICON_SVG}</span>
              <span class="sn-nav-label">Pastas</span>
              <span class="sn-nav-count">${inFoldersCount}</span>
            </button>

            <div class="sn-folders-list ${foldersExpanded ? '' : 'is-hidden'}">
              ${sidebarFoldersHtml}
              <button type="button" class="sn-nav-item sn-nav-item--create" id="btn-create-notebook-inline">
                <span class="sn-nav-icon">+</span>
                <span class="sn-nav-label">Criar nova pasta</span>
              </button>
            </div>
          </nav>

          ${
            state.isAdmin
              ? `
            <div class="sn-sidebar__footer">
              <hr class="sn-divider" />
              <button type="button" class="sn-nav-item" id="btn-sn-open-settings">
                <span class="sn-nav-icon">${GEAR_ICON_SVG}</span>
                <span class="sn-nav-label">Configurações</span>
              </button>
            </div>
          `
              : ''
          }
        </aside>

        <!-- Área Principal das Notas da Pasta Selecionada -->
        <div class="sn-main">
          <div class="sn-main__header">
            <div class="sn-main__title-row">
              <button type="button" class="sn-menu-trigger" id="btn-sn-open-sidebar" aria-label="Abrir ou recolher menu lateral de pastas" title="Mostrar/ocultar menu lateral">
                ${MENU_ICON_SVG}
              </button>
              <div class="sn-main__title-block">
                ${
                  activeParentNotebook
                    ? `<button type="button" class="sn-breadcrumb-btn" data-select-nb="${escapeHtml(activeParentNotebook.id)}">
                        <span class="sn-folder-icon sn-folder-icon--${escapeHtml(activeParentNotebook.color || 'green')}">${FOLDER_ICON_SVG}</span>
                        <span>${escapeHtml(activeParentNotebook.name)}</span>
                        <span aria-hidden="true">›</span>
                      </button>`
                    : ''
                }
                <div class="sn-main__title-line">
                  ${
                    activeNotebook
                      ? `<span class="sn-folder-icon sn-folder-icon--${escapeHtml(activeNotebook.color || 'green')}">${FOLDER_ICON_SVG}</span>`
                      : ''
                  }
                  <h2 class="section-heading sn-main__heading">${escapeHtml(activeViewTitle)}</h2>
                </div>
                ${
                  activeNotebook?.description
                    ? `<p class="sn-main__desc">${escapeHtml(activeNotebook.description)}</p>`
                    : `<p class="sn-main__desc">${
                        selectedNotebookId === 'trash'
                          ? `${trashItems.length} ${trashItems.length === 1 ? 'item na lixeira' : 'itens na lixeira'}`
                          : `${scopedItems.length} ${scopedItems.length === 1 ? 'item nesta pasta' : 'itens nesta pasta'}`
                      }</p>`
                }
              </div>
            </div>

            <div class="notebook-top-actions">
              ${
                selectedNotebookId === 'trash'
                  ? trashItems.length > 0
                    ? `<button type="button" class="btn btn--danger-ghost btn--sm ${confirmingEmptyTrash ? 'is-confirming' : ''}" id="btn-empty-trash">
                        ${confirmingEmptyTrash ? 'Confirmar esvaziar?' : 'Esvaziar lixeira'}
                      </button>`
                    : ''
                  : `
                    ${
                      activeNotebook
                        ? `
                          ${
                            activeIsRootFolder
                              ? `<button type="button" class="btn btn--secondary btn--sm" id="btn-create-subfolder-active">+ Subpasta</button>`
                              : ''
                          }
                          <button type="button" class="btn btn--ghost btn--sm" id="btn-edit-active-notebook">Editar pasta</button>
                          <button type="button" class="btn btn--danger-ghost btn--sm ${confirmingDeleteNbId === activeNotebook.id ? 'is-confirming' : ''}" id="btn-delete-active-notebook">
                            ${confirmingDeleteNbId === activeNotebook.id ? 'Confirmar exclusão?' : 'Excluir pasta'}
                          </button>
                        `
                        : `<button type="button" class="btn btn--secondary btn--sm" id="btn-create-notebook">+ Nova pasta</button>`
                    }
                    <button type="button" class="btn btn--primary btn--sm" id="btn-add-manual-note">
                      + Criar nota
                    </button>
                  `
              }
            </div>
          </div>

          ${
            selectedNotebookId !== 'trash'
              ? `
            <!-- Sub-abas dentro de cada pasta: Tudo | Notas | Grifos -->
            <div class="sn-inner-tabs" role="tablist" aria-label="Tipo de conteúdo dentro desta pasta">
              <button type="button" class="sn-inner-tab ${innerSubTab === 'all' ? 'is-active' : ''}" data-inner-tab="all">
                Tudo <span>${scopedItems.length}</span>
              </button>
              <button type="button" class="sn-inner-tab ${innerSubTab === 'notes' ? 'is-active' : ''}" data-inner-tab="notes">
                Notas <span>${subNotesCount}</span>
              </button>
              <button type="button" class="sn-inner-tab ${innerSubTab === 'highlights' ? 'is-active' : ''}" data-inner-tab="highlights">
                Grifos de PDF <span>${subHighlightsCount}</span>
              </button>
            </div>

            <div class="notebook-filters">
              <div class="notebook-filters__row">
                <div class="search-field">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                  <input
                    type="search"
                    id="filter-notebook-query"
                    placeholder="Buscar nesta pasta..."
                    value="${escapeHtml(keyword)}"
                    aria-label="Buscar por palavra-chave nesta pasta"
                  />
                </div>

                <select id="filter-notebook-doc" class="form-control notebook-doc-select" aria-label="Filtrar por documento">
                  <option value="all" ${selectedDocId === 'all' ? 'selected' : ''}>Todos os PDFs (${docMap.size})</option>
                  ${docOptionsHtml}
                </select>
              </div>

              <div class="filter-pills-row" role="group" aria-label="Filtrar por cor">
                ${colorFilterPillsHtml}
              </div>
            </div>
          `
              : ''
          }

          <div id="notebook-results-root">${buildCardsMarkup(filtered, state)}</div>
        </div>
      </div>
    `;

    function bindResultButtons(rootEl) {
      rootEl.querySelector('#btn-reset-notebook-filters')?.addEventListener('click', () => {
        innerSubTab = 'all';
        selectedDocId = 'all';
        selectedColor = 'all';
        keyword = '';
        confirmingDeleteId = null;
        render(state);
      });

      rootEl.querySelector('#btn-empty-create-tab')?.addEventListener('click', () => {
        callbacks.onCreateNotebook?.('');
      });

      rootEl.querySelector('#btn-empty-add-note')?.addEventListener('click', () => {
        const defaultNb =
          selectedNotebookId !== 'all' && selectedNotebookId !== 'unassigned' && selectedNotebookId !== 'trash'
            ? selectedNotebookId
            : '';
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

      rootEl.querySelectorAll('[data-open-manual-id]').forEach((el) => {
        el.addEventListener('click', () => {
          const id = el.getAttribute('data-open-manual-id');
          const target = allHighlights.find((h) => h.id === id);
          if (target) {
            callbacks.onEditManualNote?.(target);
          }
        });
      });

      rootEl.querySelectorAll('[data-edit-hl-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-edit-hl-id');
          const target = allHighlights.find((h) => h.id === id);
          if (!target) return;
          const isManual = target.entryType === 'manual' || target.fileId === '__manual__';
          if (isManual && callbacks.onEditManualNote) {
            callbacks.onEditManualNote(target);
            return;
          }
          callbacks.onEditHighlight?.(target, {
            id: target.fileId,
            name: resolveDocName(target.fileId, state),
          });
        });
      });

      rootEl.querySelectorAll('[data-jump-hl-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-jump-hl-id');
          const target = allHighlights.find((h) => h.id === id);
          if (target) {
            callbacks.onJumpToHighlight?.(target);
          }
        });
      });

      // Lixeira: Restaurar & Excluir de vez
      rootEl.querySelectorAll('[data-restore-trash]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-restore-trash');
          const target = trashItems.find((t) => t.id === id);
          if (target) {
            btn.disabled = true;
            await callbacks.onRestoreFromTrash?.(target);
          }
        });
      });

      rootEl.querySelectorAll('[data-perm-delete-trash]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-perm-delete-trash');
          if (id) callbacks.onPermanentDeleteTrash?.(id);
        });
      });
    }

    // Slidebar open / close (funciona tanto no celular quanto no tablet/PC!)
    const isDesktopViewport = () => window.matchMedia('(min-width: 860px)').matches;
    const layoutEl = container.querySelector('.sn-layout');

    const closeSidebar = () => {
      if (isDesktopViewport()) {
        sidebarCollapsedDesktop = true;
        layoutEl?.classList.add('is-sidebar-collapsed');
      } else {
        sidebarOpenMobile = false;
        layoutEl?.classList.remove('is-sidebar-open');
      }
    };

    const toggleSidebar = () => {
      if (isDesktopViewport()) {
        sidebarCollapsedDesktop = !sidebarCollapsedDesktop;
        layoutEl?.classList.toggle('is-sidebar-collapsed', sidebarCollapsedDesktop);
      } else {
        sidebarOpenMobile = !sidebarOpenMobile;
        layoutEl?.classList.toggle('is-sidebar-open', sidebarOpenMobile);
      }
    };

    const closeMobileDrawerOnly = () => {
      sidebarOpenMobile = false;
      layoutEl?.classList.remove('is-sidebar-open');
    };

    container.querySelector('#btn-sn-open-sidebar')?.addEventListener('click', toggleSidebar);
    container.querySelector('#btn-sn-close-sidebar')?.addEventListener('click', closeSidebar);
    container.querySelector('#sn-sidebar-backdrop')?.addEventListener('click', closeMobileDrawerOnly);

    container.querySelector('#btn-sn-toggle-folders')?.addEventListener('click', () => {
      foldersExpanded = !foldersExpanded;
      render(state);
    });

    // Expandir / recolher subpastas de uma pasta mãe
    container.querySelectorAll('[data-toggle-parent]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = btn.getAttribute('data-toggle-parent');
        if (!pid) return;
        if (collapsedParents.has(pid)) {
          collapsedParents.delete(pid);
        } else {
          collapsedParents.add(pid);
        }
        render(state);
      });
    });

    // Seleção de pasta ou subpasta no menu lateral / breadcrumb
    container.querySelectorAll('[data-select-nb]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedNotebookId = btn.getAttribute('data-select-nb') || 'all';
        confirmingDeleteId = null;
        confirmingDeleteNbId = null;
        confirmingEmptyTrash = false;
        sidebarOpenMobile = false;
        render(state);
      });
    });

    // Criar subpasta diretamente a partir de uma pasta mãe no menu lateral
    container.querySelectorAll('[data-create-subnb]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const parentId = btn.getAttribute('data-create-subnb') || '';
        collapsedParents.delete(parentId);
        closeMobileDrawerOnly();
        callbacks.onCreateNotebook?.(parentId);
      });
    });

    // Excluir pasta direto do menu lateral (2 cliques seguros)
    container.querySelectorAll('[data-sidebar-delete-nb]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const nbId = btn.getAttribute('data-sidebar-delete-nb');
        if (!nbId) return;
        if (confirmingDeleteNbId !== nbId) {
          confirmingDeleteNbId = nbId;
          render(state);
          return;
        }
        confirmingDeleteNbId = null;
        sidebarOpenMobile = false;
        await callbacks.onDeleteNotebook?.(nbId);
      });
    });

    // Excluir pasta ativa no cabeçalho principal (2 cliques seguros)
    container.querySelector('#btn-delete-active-notebook')?.addEventListener('click', async () => {
      if (!activeNotebook) return;
      if (confirmingDeleteNbId !== activeNotebook.id) {
        confirmingDeleteNbId = activeNotebook.id;
        render(state);
        return;
      }
      confirmingDeleteNbId = null;
      await callbacks.onDeleteNotebook?.(activeNotebook.id);
    });

    // Esvaziar lixeira (2 cliques)
    container.querySelector('#btn-empty-trash')?.addEventListener('click', () => {
      if (!confirmingEmptyTrash) {
        confirmingEmptyTrash = true;
        render(state);
        return;
      }
      confirmingEmptyTrash = false;
      callbacks.onEmptyTrash?.();
    });

    // Criar / editar pasta, subpasta e nova nota
    const handleCreateNb = () => {
      closeMobileDrawerOnly();
      callbacks.onCreateNotebook?.('');
    };
    container.querySelector('#btn-create-notebook')?.addEventListener('click', handleCreateNb);
    container.querySelector('#btn-create-notebook-sidebar')?.addEventListener('click', handleCreateNb);
    container.querySelector('#btn-create-notebook-inline')?.addEventListener('click', handleCreateNb);
    container.querySelector('#btn-create-subfolder-active')?.addEventListener('click', () => {
      if (!activeNotebook) return;
      collapsedParents.delete(activeNotebook.id);
      callbacks.onCreateNotebook?.(activeNotebook.id);
    });

    container.querySelector('#btn-add-manual-note')?.addEventListener('click', () => {
      const defaultNb =
        selectedNotebookId !== 'all' && selectedNotebookId !== 'unassigned' && selectedNotebookId !== 'trash'
          ? selectedNotebookId
          : '';
      callbacks.onCreateManualNote?.(defaultNb);
    });

    container.querySelector('#btn-edit-active-notebook')?.addEventListener('click', () => {
      if (activeNotebook) callbacks.onEditNotebook?.(activeNotebook);
    });

    container.querySelector('#btn-sn-open-settings')?.addEventListener('click', () => {
      closeMobileDrawerOnly();
      callbacks.onOpenSetup?.();
    });

    // Sub-abas internas (Tudo | Notas | Grifos)
    container.querySelectorAll('[data-inner-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        innerSubTab = btn.getAttribute('data-inner-tab') || 'all';
        render(state);
      });
    });

    // Filtros
    const queryInput = container.querySelector('#filter-notebook-query');
    const resultsRoot = container.querySelector('#notebook-results-root');

    queryInput?.addEventListener('input', (e) => {
      keyword = e.target.value;
      confirmingDeleteId = null;
      if (resultsRoot) {
        resultsRoot.innerHTML = buildCardsMarkup(filterHighlights(state), state);
        bindResultButtons(resultsRoot);
      }
    });

    container.querySelector('#filter-notebook-doc')?.addEventListener('change', (e) => {
      selectedDocId = e.target.value;
      render(state);
    });

    container.querySelectorAll('[data-filter-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedColor = btn.getAttribute('data-filter-color') || 'all';
        render(state);
      });
    });

    if (resultsRoot) {
      bindResultButtons(resultsRoot);
    }
  }

  return {
    render,
    selectNotebook(nbId) {
      selectedNotebookId = nbId || 'all';
      sidebarOpenMobile = false;
    },
  };
}
