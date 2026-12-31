/**
 * Modais de Controle de Acesso Exclusivo e Perfil do Usuário:
 * 1. openAdminUsersModal: Painel exclusivo de micaelalexander00@gmail.com para gerenciar e-mails autorizados,
 *    papéis (Estudante vs Somente Leitor), pausar/reativar e seguir os 2 passos do Modo A (Google Drive).
 * 2. openUserProfileModal: Perfil individual exclusivo de cada usuário autenticado (isolado em users/{uid}/profile/info).
 */

import { ADMIN_EMAIL, SHARED_DRIVE_FOLDER_ID } from '../config/appConfig.js';
import { USER_ROLES } from '../services/firebaseService.js';

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getRoleMeta(roleId) {
  if (roleId === 'admin') {
    return {
      id: 'admin',
      shortLabel: 'Administrador',
      label: 'Administrador (Acesso total)',
      description: 'Controle total da plataforma, configurações, biblioteca e gestão de usuários.',
    };
  }
  return USER_ROLES.find((r) => r.id === roleId) || USER_ROLES[0];
}

/**
 * Painel exclusivo do Administrador para gerenciar usuários autorizados (Opção 1 + Modo A).
 * @param {HTMLElement} modalRoot
 * @param {{
 *   users: Array<{ id: string, email: string, displayName?: string, role: string, active: boolean, notes?: string }>,
 *   sharedFolderId?: string,
 *   onSaveUser: (payload: { email: string, displayName: string, role: string, active: boolean, notes: string, isEdit?: boolean }) => Promise<void>,
 *   onToggleActive: (email: string, nextActive: boolean) => Promise<void>,
 *   onDeleteUser: (email: string) => Promise<void>,
 * }} options
 */
export function openAdminUsersModal(
  modalRoot,
  { users = [], sharedFolderId = SHARED_DRIVE_FOLDER_ID, onSaveUser, onToggleActive, onDeleteUser }
) {
  let currentUsers = Array.isArray(users) ? [...users] : [];
  let editingEmail = null;
  let confirmingDeleteEmail = null;
  let busy = false;

  const driveFolderUrl = `https://drive.google.com/drive/folders/${encodeURIComponent(sharedFolderId || SHARED_DRIVE_FOLDER_ID)}`;
  const oauthTestUsersUrl =
    'https://console.cloud.google.com/apis/credentials/consent?project=micael-alexander-nutricionist';

  function renderListHtml() {
    if (currentUsers.length === 0) {
      return `
        <div class="alert-box alert-box--info">
          Nenhum usuário convidado ainda. Apenas <strong>${escapeHtml(ADMIN_EMAIL)}</strong> consegue entrar no momento.
        </div>
      `;
    }

    return currentUsers
      .map((u) => {
        const email = u.email || u.id;
        const roleMeta = getRoleMeta(u.role);
        const isActive = u.active === true;
        const isConfirming = confirmingDeleteEmail === email;

        return `
          <div class="admin-user-row ${isActive ? '' : 'is-paused'}">
            <div class="admin-user-row__info">
              <div class="admin-user-row__top">
                <strong class="admin-user-row__name">${escapeHtml(u.displayName || email)}</strong>
                <span class="stage-tag ${isActive ? 'stage-tag--cached' : ''}">${isActive ? 'Ativo' : 'Pausado'}</span>
                <span class="page-pill">${escapeHtml(roleMeta.shortLabel)}</span>
              </div>
              <span class="admin-user-row__email">${escapeHtml(email)}</span>
              ${u.notes ? `<span class="admin-user-row__notes">${escapeHtml(u.notes)}</span>` : ''}
            </div>
            <div class="admin-user-row__actions">
              <button type="button" class="btn btn--ghost btn--sm" data-admin-edit="${escapeHtml(email)}">
                Editar
              </button>
              <button type="button" class="btn btn--secondary btn--sm" data-admin-toggle="${escapeHtml(email)}">
                ${isActive ? 'Pausar' : 'Reativar'}
              </button>
              <button
                type="button"
                class="btn btn--danger-ghost btn--sm ${isConfirming ? 'is-confirming' : ''}"
                data-admin-del="${escapeHtml(email)}"
              >
                ${isConfirming ? 'Confirmar?' : 'Remover'}
              </button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function renderModal() {
    const editingTarget = editingEmail
      ? currentUsers.find((u) => (u.email || u.id) === editingEmail) || null
      : null;

    modalRoot.innerHTML = `
      <div class="modal-backdrop" id="admin-users-backdrop" role="dialog" aria-modal="true" aria-labelledby="admin-users-title">
        <div class="modal-card modal-card--wide">
          <div class="modal-header">
            <div>
              <h2 id="admin-users-title">Gerenciar Usuários Autorizados</h2>
              <p class="form-hint" style="margin-top: 2px;">
                Administrador exclusivo: <strong>${escapeHtml(ADMIN_EMAIL)}</strong> · Notas de cada usuário são 100% isoladas.
              </p>
            </div>
            <button type="button" class="icon-btn" id="btn-close-admin-users" aria-label="Fechar">
              <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>

          <div class="modal-body">
            <!-- Formulário de adicionar / editar usuário -->
            <form id="form-admin-user" class="admin-user-form">
              <div class="admin-user-form__head">
                <strong>${editingTarget ? `Editando: ${escapeHtml(editingTarget.email || editingTarget.id)}` : 'Autorizar novo usuário'}</strong>
                ${
                  editingTarget
                    ? `<button type="button" class="btn-inline-link" id="btn-cancel-admin-edit">Cancelar edição</button>`
                    : ''
                }
              </div>

              <div class="admin-form-grid">
                <div class="form-group">
                  <label for="input-admin-email">E-mail Google do usuário</label>
                  <input
                    type="email"
                    id="input-admin-email"
                    class="form-control"
                    maxlength="160"
                    required
                    placeholder="Ex.: paciente.ou.aluno@gmail.com"
                    value="${escapeHtml(editingTarget ? editingTarget.email || editingTarget.id : '')}"
                    ${editingTarget ? 'readonly' : ''}
                  />
                </div>

                <div class="form-group">
                  <label for="input-admin-name">Nome / identificação</label>
                  <input
                    type="text"
                    id="input-admin-name"
                    class="form-control"
                    maxlength="100"
                    placeholder="Ex.: Maria Silva (Turma 2026)"
                    value="${escapeHtml(editingTarget?.displayName || '')}"
                  />
                </div>
              </div>

              <div class="admin-form-grid">
                <div class="form-group">
                  <label for="select-admin-role">Privilégio de acesso</label>
                  <select id="select-admin-role" class="form-control">
                    ${USER_ROLES.map(
                      (r) =>
                        `<option value="${r.id}" ${(editingTarget?.role || 'student') === r.id ? 'selected' : ''}>${escapeHtml(r.label)}</option>`
                    ).join('')}
                  </select>
                </div>

                <div class="form-group">
                  <label for="input-admin-notes">Observação interna (opcional)</label>
                  <input
                    type="text"
                    id="input-admin-notes"
                    class="form-control"
                    maxlength="300"
                    placeholder="Ex.: Acesso liberado para revisão clínica"
                    value="${escapeHtml(editingTarget?.notes || '')}"
                  />
                </div>
              </div>

              <div class="admin-user-form__footer">
                <label class="notebook-toggle" style="font-size: 0.8rem;">
                  <input type="checkbox" id="chk-admin-active" ${(editingTarget ? editingTarget.active : true) ? 'checked' : ''} />
                  <span>Acesso ativo imediatamente</span>
                </label>
                <button type="submit" class="btn btn--primary btn--sm" id="btn-admin-save-user">
                  ${editingTarget ? 'Salvar alterações' : '+ Autorizar usuário'}
                </button>
              </div>
              <div id="admin-users-error" class="alert-box alert-box--danger is-hidden" role="alert"></div>
            </form>

            <!-- Lista de usuários cadastrados -->
            <div class="form-group">
              <label>Usuários com acesso (${currentUsers.length})</label>
              <div class="admin-users-list" id="admin-users-list">
                ${renderListHtml()}
              </div>
            </div>

            <!-- Checklist do Modo A (Google Drive Somente Leitura) -->
            <div class="admin-mode-a-guide">
              <strong>Checklist rápido (Modo A — Livros compartilhados em somente leitura)</strong>
              <ol>
                <li>
                  Adicione o e-mail da pessoa acima para liberar o login dela no app (com perfil e caderno 100% exclusivos).
                </li>
                <li>
                  Compartilhe a pasta <strong>Livros de nutrição</strong> com o mesmo e-mail como <strong>Leitor</strong>:
                  <a href="${driveFolderUrl}" target="_blank" rel="noopener noreferrer">Abrir pasta no Drive ↗</a>
                </li>
                <li>
                  Adicione o mesmo e-mail em <strong>Usuários de teste</strong> do Google OAuth (enquanto o app estiver em modo Teste):
                  <a href="${oauthTestUsersUrl}" target="_blank" rel="noopener noreferrer">Abrir Usuários de teste (Google Cloud) ↗</a>
                </li>
              </ol>
            </div>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn btn--secondary" id="btn-done-admin-users">Fechar</button>
          </div>
        </div>
      </div>
    `;

    bindEvents();
  }

  const close = () => {
    window.removeEventListener('keydown', onEsc);
    modalRoot.innerHTML = '';
  };

  const onEsc = (e) => {
    if (e.key === 'Escape' && !busy) close();
  };
  window.addEventListener('keydown', onEsc);

  function bindEvents() {
    modalRoot.querySelector('#btn-close-admin-users')?.addEventListener('click', close);
    modalRoot.querySelector('#btn-done-admin-users')?.addEventListener('click', close);
    modalRoot.querySelector('#admin-users-backdrop')?.addEventListener('click', (e) => {
      if (e.target.id === 'admin-users-backdrop' && !busy) close();
    });

    modalRoot.querySelector('#btn-cancel-admin-edit')?.addEventListener('click', () => {
      editingEmail = null;
      renderModal();
    });

    const form = modalRoot.querySelector('#form-admin-user');
    const emailInput = modalRoot.querySelector('#input-admin-email');
    const nameInput = modalRoot.querySelector('#input-admin-name');
    const roleSelect = modalRoot.querySelector('#select-admin-role');
    const notesInput = modalRoot.querySelector('#input-admin-notes');
    const activeChk = modalRoot.querySelector('#chk-admin-active');
    const errorBox = modalRoot.querySelector('#admin-users-error');
    const submitBtn = modalRoot.querySelector('#btn-admin-save-user');

    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const email = emailInput.value.trim().toLowerCase();
      if (!email) return;

      busy = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Salvando...';
      errorBox.classList.add('is-hidden');

      try {
        await onSaveUser?.({
          email,
          displayName: nameInput.value.trim(),
          role: roleSelect.value,
          active: activeChk.checked,
          notes: notesInput.value.trim(),
          isEdit: Boolean(editingEmail),
        });
        const idx = currentUsers.findIndex((u) => (u.email || u.id) === email);
        const updatedRecord = {
          id: email,
          email,
          displayName: nameInput.value.trim(),
          role: roleSelect.value,
          active: activeChk.checked,
          notes: notesInput.value.trim(),
        };
        if (idx >= 0) {
          currentUsers[idx] = { ...currentUsers[idx], ...updatedRecord };
        } else {
          currentUsers = [updatedRecord, ...currentUsers];
        }
        editingEmail = null;
        busy = false;
        renderModal();
      } catch (err) {
        busy = false;
        submitBtn.disabled = false;
        submitBtn.textContent = editingEmail ? 'Salvar alterações' : '+ Autorizar usuário';
        errorBox.textContent = err?.message || 'Não foi possível salvar usuário. Verifique se o firestore.rules foi publicado.';
        errorBox.classList.remove('is-hidden');
      }
    });

    modalRoot.querySelectorAll('[data-admin-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingEmail = btn.getAttribute('data-admin-edit');
        confirmingDeleteEmail = null;
        renderModal();
      });
    });

    modalRoot.querySelectorAll('[data-admin-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        const email = btn.getAttribute('data-admin-toggle');
        const target = currentUsers.find((u) => (u.email || u.id) === email);
        if (!target) return;
        busy = true;
        btn.disabled = true;
        try {
          const nextActive = !target.active;
          await onToggleActive?.(email, nextActive);
          target.active = nextActive;
          busy = false;
          renderModal();
        } catch (err) {
          busy = false;
          btn.disabled = false;
          errorBox.textContent = err?.message || 'Erro ao alterar status.';
          errorBox.classList.remove('is-hidden');
        }
      });
    });

    modalRoot.querySelectorAll('[data-admin-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (busy) return;
        const email = btn.getAttribute('data-admin-del');
        if (confirmingDeleteEmail !== email) {
          confirmingDeleteEmail = email;
          renderModal();
          return;
        }
        busy = true;
        btn.disabled = true;
        try {
          await onDeleteUser?.(email);
          currentUsers = currentUsers.filter((u) => (u.email || u.id) !== email);
          if (editingEmail === email) editingEmail = null;
          confirmingDeleteEmail = null;
          busy = false;
          renderModal();
        } catch (err) {
          busy = false;
          btn.disabled = false;
          errorBox.textContent = err?.message || 'Erro ao remover usuário.';
          errorBox.classList.remove('is-hidden');
        }
      });
    });
  }

  renderModal();
}

/**
 * Modal "Meu Perfil" — Perfil exclusivo e privado de cada usuário autenticado.
 */
export function openUserProfileModal(
  modalRoot,
  { user, role = 'student', profile = null, stats = {}, onSaveProfile, onSignOut }
) {
  const roleMeta = getRoleMeta(role);
  const initialName = profile?.displayName || user?.displayName || '';
  const initialFocus = profile?.studyFocus || '';
  const initialBio = profile?.bio || '';
  const initialLetter = (initialName || user?.email || 'U').trim().charAt(0).toUpperCase();
  let saving = false;

  modalRoot.innerHTML = `
    <div class="modal-backdrop" id="profile-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="profile-modal-title">
      <div class="modal-card modal-card--compact">
        <div class="modal-header">
          <div>
            <h2 id="profile-modal-title">Meu Perfil Exclusivo</h2>
            <p class="form-hint" style="margin-top: 2px;">${escapeHtml(user?.email || '')}</p>
          </div>
          <button type="button" class="icon-btn" id="btn-close-profile-modal" aria-label="Fechar">
            <svg viewBox="0 0 24 24" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <form id="form-user-profile" class="modal-body">
          <div class="profile-hero">
            ${
              user?.photoURL
                ? `<img src="${escapeHtml(user.photoURL)}" alt="" class="profile-hero__avatar" referrerpolicy="no-referrer" />`
                : `<span class="profile-hero__avatar" aria-hidden="true">${escapeHtml(initialLetter)}</span>`
            }
            <div class="profile-hero__meta">
              <strong>${escapeHtml(initialName || user?.email || 'Estudante')}</strong>
              <span class="page-pill">${escapeHtml(roleMeta.shortLabel)}</span>
              <p class="form-hint" style="margin-top: 3px;">${escapeHtml(roleMeta.description)}</p>
            </div>
          </div>

          <div class="profile-stats-grid">
            <div class="profile-stat">
              <strong>${Number(stats.docsRead) || 0}</strong>
              <span>Livros lidos</span>
            </div>
            <div class="profile-stat">
              <strong>${Number(stats.highlights) || 0}</strong>
              <span>Notas e grifos</span>
            </div>
            <div class="profile-stat">
              <strong>${Number(stats.notebooks) || 0}</strong>
              <span>Pastas / Abas</span>
            </div>
          </div>

          <div class="alert-box alert-box--info">
            🔒 <strong>Privacidade garantida:</strong> seu perfil, progresso de leitura, cadernos, grifos e anotações S-Pen pertencem exclusivamente à sua conta — nenhum outro usuário tem acesso.
          </div>

          <div class="form-group">
            <label for="input-profile-name">Nome de exibição</label>
            <input
              type="text"
              id="input-profile-name"
              class="form-control"
              maxlength="100"
              placeholder="Como você deseja aparecer no seu perfil"
              value="${escapeHtml(initialName)}"
            />
          </div>

          <div class="form-group">
            <label for="input-profile-focus">Área ou foco de estudos (opcional)</label>
            <input
              type="text"
              id="input-profile-focus"
              class="form-control"
              maxlength="120"
              placeholder="Ex.: Nutrição Clínica, Esportiva, Residência, Concurso..."
              value="${escapeHtml(initialFocus)}"
            />
          </div>

          <div class="form-group">
            <label for="input-profile-bio">Metas de estudo (opcional)</label>
            <textarea
              id="input-profile-bio"
              class="form-control form-control--note"
              maxlength="400"
              style="min-height: 76px;"
              placeholder="Anote suas metas semanais ou temas prioritários..."
            >${escapeHtml(initialBio)}</textarea>
          </div>

          <div id="profile-modal-error" class="alert-box alert-box--danger is-hidden" role="alert"></div>
        </form>

        <div class="modal-footer modal-footer--split">
          <button type="button" class="btn btn--danger-ghost btn--sm" id="btn-profile-signout">
            Sair da conta
          </button>
          <div style="display: flex; gap: 8px;">
            <button type="button" class="btn btn--secondary" id="btn-cancel-profile">Fechar</button>
            <button type="submit" form="form-user-profile" class="btn btn--primary" id="btn-save-profile">
              Salvar perfil
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  const close = () => {
    window.removeEventListener('keydown', onEsc);
    modalRoot.innerHTML = '';
  };

  const onEsc = (e) => {
    if (e.key === 'Escape' && !saving) close();
  };
  window.addEventListener('keydown', onEsc);

  modalRoot.querySelector('#btn-close-profile-modal')?.addEventListener('click', close);
  modalRoot.querySelector('#btn-cancel-profile')?.addEventListener('click', close);
  modalRoot.querySelector('#profile-modal-backdrop')?.addEventListener('click', (e) => {
    if (e.target.id === 'profile-modal-backdrop' && !saving) close();
  });

  modalRoot.querySelector('#btn-profile-signout')?.addEventListener('click', async () => {
    close();
    await onSignOut?.();
  });

  const nameInput = modalRoot.querySelector('#input-profile-name');
  const focusInput = modalRoot.querySelector('#input-profile-focus');
  const bioInput = modalRoot.querySelector('#input-profile-bio');
  const saveBtn = modalRoot.querySelector('#btn-save-profile');
  const errorBox = modalRoot.querySelector('#profile-modal-error');

  modalRoot.querySelector('#form-user-profile')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (saving) return;
    saving = true;
    saveBtn.disabled = true;
    saveBtn.textContent = 'Salvando...';
    errorBox.classList.add('is-hidden');

    try {
      await onSaveProfile?.({
        displayName: nameInput.value.trim(),
        studyFocus: focusInput.value.trim(),
        bio: bioInput.value.trim(),
      });
      close();
    } catch (err) {
      saving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = 'Salvar perfil';
      errorBox.textContent = err?.message || 'Não foi possível salvar o perfil.';
      errorBox.classList.remove('is-hidden');
    }
  });
}
