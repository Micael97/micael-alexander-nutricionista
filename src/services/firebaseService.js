/**
 * Serviço Firebase (Authentication com Google Sign-In + Cloud Firestore).
 * Utiliza os ES Modules oficiais do Firebase Web SDK v11 via CDN (sem build step).
 *
 * Estrutura no Firestore (isolada por UID autenticado):
 * - users/{uid}/settings/preferences        -> { driveFolderId, driveFolderName, updatedAt }
 * - users/{uid}/documents/{fileId}          -> { fileId, fileName, lastPage, totalPages, tags, updatedAt }
 * - users/{uid}/highlights/{highlightId}    -> (Etapa 2) grifos e notas vinculadas
 */

import { initializeApp, getApps, deleteApp } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  signOut,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  getDocs,
  query,
  orderBy,
  onSnapshot,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';

import { clearAccessToken } from './googleDriveAuth.js';

let firebaseApp = null;
let auth = null;
let db = null;
let unsubscribeAuth = null;
let activeProjectSignature = '';

function getConfigSignature(fbConfig) {
  if (!fbConfig) return '';
  return `${fbConfig.projectId}|${fbConfig.apiKey}|${fbConfig.appId}`;
}

export async function initFirebaseService(firebaseConfig, onUserChanged) {
  const signature = getConfigSignature(firebaseConfig);
  if (!firebaseConfig?.apiKey || !firebaseConfig?.projectId || !firebaseConfig?.appId) {
    onUserChanged?.(null);
    return { ready: false };
  }

  if (firebaseApp && activeProjectSignature === signature) {
    return { ready: true, auth, db };
  }

  if (unsubscribeAuth) {
    unsubscribeAuth();
    unsubscribeAuth = null;
  }

  if (getApps().length > 0) {
    await Promise.all(getApps().map((app) => deleteApp(app).catch(() => {})));
  }

  firebaseApp = initializeApp(firebaseConfig);
  auth = getAuth(firebaseApp);
  try {
    db = initializeFirestore(firebaseApp, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    });
  } catch {
    db = getFirestore(firebaseApp);
  }
  activeProjectSignature = signature;

  // Completa eventual retorno de signInWithRedirect em dispositivos móveis
  getRedirectResult(auth).catch((err) => {
    console.warn('[firebaseService] Redirect auth warning:', err?.message || err);
  });

  unsubscribeAuth = onAuthStateChanged(auth, (user) => {
    if (!user) {
      // Garante limpeza do token do Drive em memória ao deslogar
      clearAccessToken({ expired: false });
    }
    onUserChanged?.(user);
  });

  return { ready: true, auth, db };
}

export async function signInWithGoogle() {
  if (!auth) {
    throw new Error('Firebase ainda não foi configurado. Abra Configurações para inserir os dados do projeto.');
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  try {
    const result = await signInWithPopup(auth, provider);
    return result.user;
  } catch (err) {
    // Fallback para mobile/navegadores que bloqueiam popups
    if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, provider);
      return null;
    }
    throw err;
  }
}

export async function signOutUser() {
  clearAccessToken({ expired: false });
  if (auth) {
    await signOut(auth);
  }
}

export function getCurrentUser() {
  return auth?.currentUser || null;
}

export async function getFirebaseIdToken(forceRefresh = false) {
  const user = auth?.currentUser;
  if (!user) {
    throw new Error('Faça login no Firebase para acessar a biblioteca.');
  }
  return user.getIdToken(Boolean(forceRefresh));
}

/**
 * Carrega as preferências do usuário no Firestore (ex.: pasta do Drive sincronizada entre PC e celular).
 */
export async function loadUserPreferences(uid) {
  if (!db || !uid) return null;
  const ref = doc(db, 'users', uid, 'settings', 'preferences');
  const snap = await getDoc(ref);
  return snap.exists() ? snap.data() : null;
}

export async function saveUserPreferences(uid, { driveFolderId, driveFolderName }) {
  if (!db || !uid) return;
  const ref = doc(db, 'users', uid, 'settings', 'preferences');
  await setDoc(
    ref,
    {
      driveFolderId: String(driveFolderId || '').trim(),
      driveFolderName: String(driveFolderName || '').trim(),
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

/**
 * Carrega o mapa de progresso de leitura (última página e tags) de todos os documentos do usuário.
 */
export async function loadAllDocumentProgress(uid) {
  if (!db || !uid) return {};
  const colRef = collection(db, 'users', uid, 'documents');
  const snapshot = await getDocs(colRef);
  const progressMap = {};
  snapshot.forEach((docSnap) => {
    progressMap[docSnap.id] = docSnap.data();
  });
  return progressMap;
}

/**
 * Salva a última página lida de um documento no Firestore para sincronizar entre PC e celular.
 */
export async function saveDocumentProgress(uid, { fileId, fileName, lastPage, totalPages, tags }) {
  if (!db || !uid || !fileId) return;
  const safePage = Math.max(1, Math.floor(Number(lastPage) || 1));
  const safeTotal = Math.max(safePage, Math.floor(Number(totalPages) || safePage));
  const ref = doc(db, 'users', uid, 'documents', fileId);

  const payload = {
    fileId: String(fileId),
    fileName: String(fileName || 'Documento.pdf').slice(0, 240),
    lastPage: safePage,
    totalPages: safeTotal,
    updatedAt: serverTimestamp(),
  };

  if (Array.isArray(tags)) {
    payload.tags = tags.slice(0, 20).map((t) => String(t).trim()).filter(Boolean);
  }

  await setDoc(ref, payload, { merge: true });
}

// ============================================================================
// Etapa 2: Grifos e Notas Vinculadas (users/{uid}/highlights/{highlightId})
// ============================================================================

export const HIGHLIGHT_COLORS = [
  { id: 'yellow', label: 'Amarelo', meaning: 'Conceito-chave' },
  { id: 'green', label: 'Verde', meaning: 'Conduta / Clínica' },
  { id: 'blue', label: 'Azul', meaning: 'Referência / Estudo' },
  { id: 'pink', label: 'Rosa', meaning: 'Atenção / Alerta' },
  { id: 'orange', label: 'Laranja', meaning: 'Revisar depois' },
];

const VALID_COLOR_IDS = new Set(HIGHLIGHT_COLORS.map((c) => c.id));

function normalizeColor(color) {
  return VALID_COLOR_IDS.has(color) ? color : 'yellow';
}

export function generateHighlightId() {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 12);
  return `hl_${Date.now().toString(36)}_${rand}`;
}

/**
 * Inscreve em tempo real todos os grifos e notas do usuário (sync instantâneo PC <-> celular).
 */
export function subscribeUserHighlights(uid, onUpdate, onError) {
  if (!db || !uid) return () => {};
  const colRef = collection(db, 'users', uid, 'highlights');
  const q = query(colRef, orderBy('updatedAt', 'desc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items = [];
      snapshot.forEach((docSnap) => {
        const data = docSnap.data();
        items.push({
          id: docSnap.id,
          ...data,
        });
      });
      onUpdate?.(items);
    },
    (err) => {
      console.error('[firebaseService] Erro na assinatura de grifos:', err);
      onError?.(err);
    }
  );
}

/**
 * Cria um novo grifo ou nota manual no Firestore seguindo exatamente firestore.rules.
 */
export async function createHighlight(uid, highlight) {
  if (!db || !uid) {
    throw new Error('Faça login com sua conta Google para sincronizar grifos na nuvem.');
  }

  const id = String(highlight.id || generateHighlightId()).slice(0, 128);
  const fileId = String(highlight.fileId || '').trim().slice(0, 128);
  const pageNumber = Math.min(50000, Math.max(1, Math.floor(Number(highlight.pageNumber) || 1)));
  const selectedText = String(highlight.selectedText || '').trim().slice(0, 5000);
  const contextBefore = String(highlight.contextBefore || '').slice(0, 500);
  const contextAfter = String(highlight.contextAfter || '').slice(0, 500);
  const color = normalizeColor(highlight.color);
  const note = String(highlight.note || '').trim().slice(0, 10000);
  const notebookId = String(highlight.notebookId || '').trim().slice(0, 128);
  const entryType = highlight.entryType === 'manual' ? 'manual' : 'highlight';

  if (!fileId || !selectedText) {
    throw new Error('Informe o conteúdo antes de salvar.');
  }

  const payload = {
    fileId,
    pageNumber,
    selectedText,
    contextBefore,
    contextAfter,
    color,
    note,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  if (notebookId) {
    payload.notebookId = notebookId;
  }
  if (entryType === 'manual') {
    payload.entryType = 'manual';
  }

  const ref = doc(db, 'users', uid, 'highlights', id);
  await setDoc(ref, payload);

  return id;
}

/**
 * Atualiza cor, nota vinculada, texto principal (em notas manuais) e/ou caderno mantendo fileId e createdAt imutáveis.
 */
export async function updateHighlight(uid, highlightId, { color, note, notebookId, selectedText }) {
  if (!db || !uid || !highlightId) {
    throw new Error('Usuário ou grifo inválido para atualização.');
  }

  const ref = doc(db, 'users', uid, 'highlights', highlightId);
  const updates = {
    updatedAt: serverTimestamp(),
  };

  if (color !== undefined) {
    updates.color = normalizeColor(color);
  }
  if (note !== undefined) {
    updates.note = String(note || '').trim().slice(0, 10000);
  }
  if (notebookId !== undefined) {
    updates.notebookId = String(notebookId || '').trim().slice(0, 128);
  }
  if (selectedText !== undefined && String(selectedText).trim().length > 0) {
    updates.selectedText = String(selectedText).trim().slice(0, 5000);
  }

  await updateDoc(ref, updates);
}

/**
 * Remove um grifo ou nota vinculada do Firestore.
 */
export async function deleteHighlight(uid, highlightId) {
  if (!db || !uid || !highlightId) return;
  const ref = doc(db, 'users', uid, 'highlights', highlightId);
  await deleteDoc(ref);
}

// ============================================================================
// Pastas e Subpastas Personalizadas (users/{uid}/notebooks/{notebookId})
// ============================================================================

export const FOLDER_COLORS = [
  { id: 'green', label: 'Verde', hex: '#1e7d52' },
  { id: 'blue', label: 'Azul', hex: '#246ec2' },
  { id: 'yellow', label: 'Amarelo', hex: '#c79612' },
  { id: 'orange', label: 'Laranja', hex: '#cc6918' },
  { id: 'pink', label: 'Rosa', hex: '#b54586' },
  { id: 'purple', label: 'Roxo', hex: '#7b43b8' },
  { id: 'red', label: 'Vermelho', hex: '#c63b3b' },
  { id: 'teal', label: 'Turquesa', hex: '#15838a' },
  { id: 'brown', label: 'Marrom', hex: '#8c5a32' },
  { id: 'slate', label: 'Grafite', hex: '#4a5a68' },
];

const VALID_FOLDER_COLOR_IDS = new Set(FOLDER_COLORS.map((c) => c.id));

export function normalizeFolderColor(color) {
  return VALID_FOLDER_COLOR_IDS.has(color) ? color : 'green';
}

export function generateNotebookId() {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 14)
      : Math.random().toString(36).slice(2, 10);
  return `nb_${Date.now().toString(36)}_${rand}`;
}

export function subscribeUserNotebooks(uid, onUpdate, onError) {
  if (!db || !uid) return () => {};
  const colRef = collection(db, 'users', uid, 'notebooks');
  const q = query(colRef, orderBy('updatedAt', 'desc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items = [];
      snapshot.forEach((docSnap) => {
        items.push({ id: docSnap.id, ...docSnap.data() });
      });
      onUpdate?.(items);
    },
    (err) => {
      console.error('[firebaseService] Erro na assinatura de pastas:', err);
      onError?.(err);
    }
  );
}

export async function createNotebook(uid, { id, name, description = '', color = 'green', parentId = '' }) {
  if (!db || !uid) {
    throw new Error('Faça login para sincronizar pastas no Firestore.');
  }

  const cleanName = String(name || '').trim().slice(0, 100);
  if (!cleanName) {
    throw new Error('Informe um nome para a pasta.');
  }

  const nbId = String(id || generateNotebookId()).slice(0, 128);
  const cleanParentId = String(parentId || '').trim().slice(0, 128);
  const ref = doc(db, 'users', uid, 'notebooks', nbId);
  const payload = {
    name: cleanName,
    description: String(description || '').trim().slice(0, 300),
    color: normalizeFolderColor(color),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (cleanParentId && cleanParentId !== nbId) {
    payload.parentId = cleanParentId;
  }
  await setDoc(ref, payload);
  return nbId;
}

export async function updateNotebook(uid, notebookId, { name, description, color, parentId }) {
  if (!db || !uid || !notebookId) return;
  const ref = doc(db, 'users', uid, 'notebooks', notebookId);
  const updates = { updatedAt: serverTimestamp() };
  if (name !== undefined && String(name).trim()) {
    updates.name = String(name).trim().slice(0, 100);
  }
  if (description !== undefined) {
    updates.description = String(description || '').trim().slice(0, 300);
  }
  if (color !== undefined) {
    updates.color = normalizeFolderColor(color);
  }
  if (parentId !== undefined) {
    const cleanParentId = String(parentId || '').trim().slice(0, 128);
    updates.parentId = cleanParentId !== notebookId ? cleanParentId : '';
  }
  await updateDoc(ref, updates);
}

export async function deleteNotebook(uid, notebookId) {
  if (!db || !uid || !notebookId) return;
  const ref = doc(db, 'users', uid, 'notebooks', notebookId);
  await deleteDoc(ref);
}

// ============================================================================
// Perfil Exclusivo do Usuário (users/{uid}/profile/info)
// ============================================================================

export async function loadUserProfile(uid) {
  if (!db || !uid) return null;
  const ref = doc(db, 'users', uid, 'profile', 'info');
  const snap = await getDoc(ref);
  return snap.exists() ? snap.data() : null;
}

export async function saveUserProfile(uid, { displayName = '', studyFocus = '', bio = '' }) {
  if (!db || !uid) {
    throw new Error('Faça login para atualizar seu perfil.');
  }
  const ref = doc(db, 'users', uid, 'profile', 'info');
  await setDoc(
    ref,
    {
      displayName: String(displayName || '').trim().slice(0, 100),
      studyFocus: String(studyFocus || '').trim().slice(0, 120),
      bio: String(bio || '').trim().slice(0, 400),
      updatedAt: serverTimestamp(),
    },
    { merge: true }
  );
}

// ============================================================================
// Controle de Acesso Exclusivo e Gestão de Usuários (allowedUsers/{email})
// Somente o Admin (micaelalexander00@gmail.com) pode listar/criar/editar/excluir.
// ============================================================================

export const USER_ROLES = [
  {
    id: 'student',
    label: 'Estudante (Leitor + Caderno próprio)',
    shortLabel: 'Estudante',
    description: 'Lê os livros compartilhados e cria grifos, cadernos e notas 100% privados.',
  },
  {
    id: 'reader',
    label: 'Somente Leitor',
    shortLabel: 'Somente Leitor',
    description: 'Acessa os livros compartilhados, dicionário e tradutor, sem criar cadernos ou notas.',
  },
];

function normalizeAllowedEmail(email = '') {
  return String(email || '').trim().toLowerCase().slice(0, 160);
}

function isValidEmailFormat(email = '') {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

/**
 * Verifica se o usuário autenticado tem permissão para entrar no app.
 * - Admin (micaelalexander00@gmail.com): acesso total automático.
 * - Outros e-mails: exige registro ativo em `allowedUsers/{emailLower}`.
 */
export async function checkUserAccess(user) {
  if (!user || !user.email) {
    return { allowed: false, role: 'none', isAdmin: false, reason: 'unauthenticated' };
  }

  const email = normalizeAllowedEmail(user.email);
  if (email === 'micaelalexander00@gmail.com') {
    return { allowed: true, role: 'admin', isAdmin: true, reason: 'admin', invite: null };
  }

  if (!db) {
    return { allowed: false, role: 'none', isAdmin: false, reason: 'db_unavailable' };
  }

  try {
    const ref = doc(db, 'allowedUsers', email);
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      return { allowed: false, role: 'none', isAdmin: false, reason: 'not_invited' };
    }
    const data = snap.data();
    if (data?.active !== true) {
      return { allowed: false, role: 'none', isAdmin: false, reason: 'paused', invite: data };
    }
    const role = data.role === 'reader' ? 'reader' : 'student';
    return { allowed: true, role, isAdmin: false, reason: 'allowed', invite: data };
  } catch (err) {
    console.warn('[firebaseService] Erro ao verificar permissão de usuário:', err?.message || err);
    if (err?.code === 'permission-denied') {
      return { allowed: false, role: 'none', isAdmin: false, reason: 'not_invited' };
    }
    return { allowed: false, role: 'none', isAdmin: false, reason: 'error', error: err };
  }
}

export function subscribeAllowedUsers(onUpdate, onError) {
  if (!db) return () => {};
  const colRef = collection(db, 'allowedUsers');
  const q = query(colRef, orderBy('updatedAt', 'desc'));

  return onSnapshot(
    q,
    (snapshot) => {
      const items = [];
      snapshot.forEach((docSnap) => {
        items.push({ id: docSnap.id, ...docSnap.data() });
      });
      onUpdate?.(items);
    },
    (err) => {
      console.warn('[firebaseService] Aviso na assinatura de usuários autorizados:', err?.message || err);
      onError?.(err);
    }
  );
}

export async function upsertAllowedUser({
  email,
  displayName = '',
  role = 'student',
  active = true,
  notes = '',
  isEdit = false,
}) {
  if (!db) throw new Error('Firebase não inicializado.');

  const cleanEmail = normalizeAllowedEmail(email);
  if (!isValidEmailFormat(cleanEmail)) {
    throw new Error('Informe um endereço de e-mail Google válido.');
  }
  if (cleanEmail === 'micaelalexander00@gmail.com') {
    throw new Error('O e-mail do Administrador já possui acesso total permanente.');
  }

  const safeRole = role === 'reader' ? 'reader' : 'student';
  const safeName = String(displayName || '').trim().slice(0, 100);
  const safeNotes = String(notes || '').trim().slice(0, 300);
  const safeActive = Boolean(active);

  const ref = doc(db, 'allowedUsers', cleanEmail);
  const existing = await getDoc(ref);

  if (existing.exists() || isEdit) {
    await updateDoc(ref, {
      displayName: safeName,
      role: safeRole,
      active: safeActive,
      notes: safeNotes,
      updatedAt: serverTimestamp(),
    });
  } else {
    await setDoc(ref, {
      email: cleanEmail,
      displayName: safeName,
      role: safeRole,
      active: safeActive,
      notes: safeNotes,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  return cleanEmail;
}

export async function toggleAllowedUserActive(email, nextActive) {
  if (!db || !email) return;
  const cleanEmail = normalizeAllowedEmail(email);
  if (cleanEmail === 'micaelalexander00@gmail.com') return;
  const ref = doc(db, 'allowedUsers', cleanEmail);
  await updateDoc(ref, {
    active: Boolean(nextActive),
    updatedAt: serverTimestamp(),
  });
}

export async function deleteAllowedUser(email) {
  if (!db || !email) return;
  const cleanEmail = normalizeAllowedEmail(email);
  if (cleanEmail === 'micaelalexander00@gmail.com') return;
  const ref = doc(db, 'allowedUsers', cleanEmail);
  await deleteDoc(ref);
}



