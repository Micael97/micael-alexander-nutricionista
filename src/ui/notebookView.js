/**
 * Aba 3 — Caderno de Notas Consolidado
 *
 * Etapa 2:
 * - Painel unificado com todos os grifos e notas vinculadas sincronizados do Firestore.
 * - Filtros combináveis por documento, cor e palavra-chave.
 * - Link direto para retornar à página exata no leitor (sem recarregar se já aberto).
 * - Edição de cor/nota e exclusão direta pelo Caderno.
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
  let selectedDocId = 'all';
  let selectedColor = 'all';
  let keyword = '';
  let onlyWithNotes = false;

  function resolveDocName(fileId, state) {
    const fromDrive = (state.files || []).find((f) => f.id === fileId);
    if (fromDrive?.name) return fromDrive.name;
    const fromProgress = state.progressMap?.[fileId];
    if (fromProgress?.fileName) return fromProgress.fileName;
    if (fileId?.startsWith('local_')) {
      return fileId.replace(/^local_/, '').replace(/_\d+$/, '');
    }
    return `Documento (${String(fileId || '').slice(0, 10)})`;
  }

  function render(state) {
    const allHighlights = Array.isArray(state.highlights) ? state.highlights : [];
    const totalCount = allHighlights.length;
    const notesCount = allHighlights.filter((h) => h.note && h.note.trim().length > 0).length;

    // Lista única de documentos que possuem grifos
    const docMap = new Map();
    for (const hl of allHighlights) {
      if (!hl.fileId) continue;
      if (!docMap.has(hl.fileId)) {
        docMap.set(hl.fileId, resolveDocName(hl.fileId, state));
      }
    }

    if (selectedDocId !== 'all' && !docMap.has(selectedDocId)) {
      selectedDocId = 'all';
    }

    const q = keyword.trim().toLowerCase();
    const filtered = allHighlights.filter((hl) => {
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

    let bodyMarkup = '';

    if (totalCount === 0) {
      bodyMarkup = `
        <div class="state-surface">
          <div class="state-surface__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          </div>
          <h2>Seu caderno ainda está vazio</h2>
          <p>Abra um PDF na aba <strong>Leitor</strong> (no Modo PDF ou no Modo Refluxo), selecione qualquer trecho de texto e clique em <strong>Grifar + Nota</strong>. Tudo aparece aqui sincronizado entre PC e celular.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-notebook-library">Ir para a Biblioteca</button>
          </div>
        </div>
      `;
    } else if (filtered.length === 0) {
      bodyMarkup = `
        <div class="state-surface">
          <h2>Nenhum grifo corresponde aos filtros</h2>
          <p>Tente limpar a busca por palavra-chave ou mudar o filtro de cor e documento.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--secondary" id="btn-reset-notebook-filters">Limpar filtros</button>
          </div>
        </div>
      `;
    } else {
      const cardsHtml = filtered
        .map((hl) => {
          const colorInfo = getColorInfo(hl.color);
          const docName = resolveDocName(hl.fileId, state);
          const dateStr = formatTimestamp(hl.updatedAt || hl.createdAt);
          const isLocal = String(hl.fileId || '').startsWith('local_');

          return `
            <article class="notebook-card notebook-card--${escapeHtml(colorInfo.id)}">
              <header class="notebook-card__header">
                <div class="notebook-card__source">
                  <span class="color-dot color-dot--${escapeHtml(colorInfo.id)}" aria-hidden="true"></span>
                  <span class="notebook-card__doc" title="${escapeHtml(docName)}">${highlightMatchText(docName, keyword)}</span>
                </div>
                <div class="notebook-card__badges">
                  <span class="page-pill">Pág. ${Number(hl.pageNumber) || 1}</span>
                  ${isLocal ? '<span class="stage-tag">Local</span>' : ''}
                </div>
              </header>

              <blockquote class="notebook-card__quote">
                “${highlightMatchText(hl.selectedText, keyword)}”
              </blockquote>

              ${
                hl.note && hl.note.trim()
                  ? `
                <div class="notebook-card__note">
                  <span class="notebook-card__note-label">Nota vinculada</span>
                  <p>${highlightMatchText(hl.note, keyword)}</p>
                </div>
              `
                  : ''
              }

              <footer class="notebook-card__footer">
                <span class="notebook-card__meta">
                  ${escapeHtml(colorInfo.label)}${dateStr ? ` · ${escapeHtml(dateStr)}` : ''}
                </span>
                <div class="notebook-card__actions">
                  <button type="button" class="btn btn--ghost btn--sm" data-edit-hl-id="${escapeHtml(hl.id)}">
                    ${hl.note && hl.note.trim() ? 'Editar' : '+ Nota'}
                  </button>
                  <button type="button" class="btn btn--primary btn--sm" data-jump-hl-id="${escapeHtml(hl.id)}">
                    Ir para pág. ${Number(hl.pageNumber) || 1}
                  </button>
                </div>
              </footer>
            </article>
          `;
        })
        .join('');

      bodyMarkup = `<div class="notebook-list">${cardsHtml}</div>`;
    }

    container.innerHTML = `
      <div class="page-container">
        <div class="library-hero">
          <div class="library-hero__top">
            <div>
              <h2 class="section-heading">Caderno de Notas</h2>
              <p class="section-lead">Todos os seus grifos e anotações sincronizados entre PC e celular.</p>
            </div>
            <div class="status-row">
              <span class="status-pill ${state.user ? 'status-pill--ok' : ''}">
                <span class="status-pill__dot" aria-hidden="true"></span>
                ${totalCount} ${totalCount === 1 ? 'grifo' : 'grifos'} · ${notesCount} ${notesCount === 1 ? 'nota' : 'notas'}
              </span>
            </div>
          </div>
        </div>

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

        <div id="notebook-results-root">${bodyMarkup}</div>
      </div>
    `;

    function bindResultButtons(rootEl) {
      rootEl.querySelector('#btn-reset-notebook-filters')?.addEventListener('click', () => {
        selectedDocId = 'all';
        selectedColor = 'all';
        keyword = '';
        onlyWithNotes = false;
        render(state);
      });

      rootEl.querySelector('#btn-notebook-library')?.addEventListener('click', () => {
        callbacks.onGoToLibrary?.();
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

    // Atualiza apenas os resultados ao digitar para manter foco suave no teclado mobile
    const searchInput = container.querySelector('#filter-notebook-query');
    if (searchInput && resultsRoot) {
      searchInput.addEventListener('input', (e) => {
        keyword = e.target.value;
        const queryLower = keyword.trim().toLowerCase();
        const nextFiltered = allHighlights.filter((hl) => {
          if (selectedDocId !== 'all' && hl.fileId !== selectedDocId) return false;
          if (selectedColor !== 'all' && (hl.color || 'yellow') !== selectedColor) return false;
          if (onlyWithNotes && !(hl.note && hl.note.trim())) return false;
          if (queryLower) {
            const docName = resolveDocName(hl.fileId, state).toLowerCase();
            const textMatch = (hl.selectedText || '').toLowerCase().includes(queryLower);
            const noteMatch = (hl.note || '').toLowerCase().includes(queryLower);
            if (!textMatch && !noteMatch && !docName.includes(queryLower)) return false;
          }
          return true;
        });

        if (totalCount === 0) return;
        if (nextFiltered.length === 0) {
          resultsRoot.innerHTML = `
            <div class="state-surface">
              <h2>Nenhum grifo corresponde aos filtros</h2>
              <p>Tente limpar a busca por palavra-chave ou mudar o filtro de cor e documento.</p>
              <div class="state-surface__actions">
                <button type="button" class="btn btn--secondary" id="btn-reset-notebook-filters">Limpar filtros</button>
              </div>
            </div>
          `;
        } else {
          resultsRoot.innerHTML = `<div class="notebook-list">${nextFiltered
            .map((hl) => {
              const colorInfo = getColorInfo(hl.color);
              const docName = resolveDocName(hl.fileId, state);
              const dateStr = formatTimestamp(hl.updatedAt || hl.createdAt);
              const isLocal = String(hl.fileId || '').startsWith('local_');
              return `
                <article class="notebook-card notebook-card--${escapeHtml(colorInfo.id)}">
                  <header class="notebook-card__header">
                    <div class="notebook-card__source">
                      <span class="color-dot color-dot--${escapeHtml(colorInfo.id)}" aria-hidden="true"></span>
                      <span class="notebook-card__doc" title="${escapeHtml(docName)}">${highlightMatchText(docName, keyword)}</span>
                    </div>
                    <div class="notebook-card__badges">
                      <span class="page-pill">Pág. ${Number(hl.pageNumber) || 1}</span>
                      ${isLocal ? '<span class="stage-tag">Local</span>' : ''}
                    </div>
                  </header>
                  <blockquote class="notebook-card__quote">“${highlightMatchText(hl.selectedText, keyword)}”</blockquote>
                  ${
                    hl.note && hl.note.trim()
                      ? `<div class="notebook-card__note"><span class="notebook-card__note-label">Nota vinculada</span><p>${highlightMatchText(hl.note, keyword)}</p></div>`
                      : ''
                  }
                  <footer class="notebook-card__footer">
                    <span class="notebook-card__meta">${escapeHtml(colorInfo.label)}${dateStr ? ` · ${escapeHtml(dateStr)}` : ''}</span>
                    <div class="notebook-card__actions">
                      <button type="button" class="btn btn--ghost btn--sm" data-edit-hl-id="${escapeHtml(hl.id)}">${hl.note && hl.note.trim() ? 'Editar' : '+ Nota'}</button>
                      <button type="button" class="btn btn--primary btn--sm" data-jump-hl-id="${escapeHtml(hl.id)}">Ir para pág. ${Number(hl.pageNumber) || 1}</button>
                    </div>
                  </footer>
                </article>
              `;
            })
            .join('')}</div>`;
        }
        bindResultButtons(resultsRoot);
      });
    }

    container.querySelector('#filter-notebook-doc')?.addEventListener('change', (e) => {
      selectedDocId = e.target.value;
      render(state);
    });

    container.querySelector('#filter-notebook-only-notes')?.addEventListener('change', (e) => {
      onlyWithNotes = e.target.checked;
      render(state);
    });

    container.querySelectorAll('[data-filter-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedColor = btn.getAttribute('data-filter-color') || 'all';
        render(state);
      });
    });
  }

  return { render };
}
