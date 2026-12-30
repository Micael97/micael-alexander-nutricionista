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
  doc,
  getDoc,
  setDoc,
  collection,
  getDocs,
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
  db = getFirestore(firebaseApp);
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
