/**
 * Aba 3 — Caderno de Notas
 *
 * Etapa 1: exibe resumo dos documentos com progresso sincronizado no Firestore
 * e prepara o painel consolidado de grifos e notas vinculadas que será ativado na Etapa 2.
 */

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function createNotebookView(container, callbacks) {
  function render(state) {
    const entries = Object.values(state.progressMap || {}).sort((a, b) => {
      const timeA = a?.updatedAt?.seconds || 0;
      const timeB = b?.updatedAt?.seconds || 0;
      return timeB - timeA;
    });

    const recentMarkup =
      entries.length > 0
        ? `
        <div class="pdf-grid" style="margin-top: 18px;">
          ${entries
            .map((docItem) => {
              const pct =
                docItem.totalPages > 0
                  ? Math.min(100, Math.round((docItem.lastPage / docItem.totalPages) * 100))
                  : 0;
              return `
                <article class="pdf-card">
                  <div class="pdf-card__head">
                    <div class="pdf-badge" aria-hidden="true">DOC</div>
                    <div class="pdf-card__info">
                      <h3 class="pdf-card__title">${escapeHtml(docItem.fileName || docItem.fileId)}</h3>
                      <div class="pdf-card__meta">
                        <span>Página ${docItem.lastPage || 1} de ${docItem.totalPages || '?'}</span>
                      </div>
                    </div>
                  </div>
                  <div class="pdf-card__progress">
                    <div class="progress-bar">
                      <div class="progress-bar__fill" style="width: ${pct}%;"></div>
                    </div>
                  </div>
                  <div class="pdf-card__footer">
                    <span class="stage-tag">Sincronizado</span>
                    <button type="button" class="btn btn--secondary btn--sm" data-resume-id="${escapeHtml(docItem.fileId)}">
                      Voltar à pág. ${docItem.lastPage || 1}
                    </button>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
      `
        : '';

    container.innerHTML = `
      <div class="page-container">
        <div class="library-hero">
          <div class="library-hero__top">
            <div>
              <h2 class="section-heading">Caderno de Notas</h2>
              <p class="section-lead">Painel consolidado de grifos, anotações clínicas e retorno rápido à página exata.</p>
            </div>
            <span class="stage-tag">Grifos e notas · Etapa 2</span>
          </div>
        </div>

        <div class="state-surface">
          <div class="state-surface__icon">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          </div>
          <h2>Estrutura preparada para a Etapa 2</h2>
          <p>Na próxima etapa, todos os grifos por cor e notas vinculadas no leitor serão listados aqui com filtros por documento, cor e palavra-chave.</p>
          <div class="state-surface__actions">
            <button type="button" class="btn btn--primary" id="btn-notebook-library">Ir para a Biblioteca</button>
          </div>
        </div>

        ${
          entries.length > 0
            ? `<h3 style="margin: 26px 0 4px; font-family: var(--font-display); font-size: 1.1rem;">Leituras sincronizadas recentemente</h3>${recentMarkup}`
            : ''
        }
      </div>
    `;

    container.querySelector('#btn-notebook-library')?.addEventListener('click', () => {
      callbacks.onGoToLibrary?.();
    });

    container.querySelectorAll('[data-resume-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-resume-id');
        const matched = (state.files || []).find((f) => f.id === id);
        if (matched) {
          callbacks.onOpenDriveFile?.(matched);
        } else {
          callbacks.onResumeMissingFile?.(id);
        }
      });
    });
  }

  return { render };
}
