/**
 * Service Worker PWA Offline — Micael Alexander Nutricionista
 *
 * Estratégias:
 * 1. App Shell (HTML, CSS, JS, manifest, ícone): pré-cacheado na instalação + Network-First
 *    com fallback para cache offline (funciona 100% sem internet após o primeiro acesso).
 * 2. Dependências CDN versionadas (PDF.js v4.10.38, Firebase SDK v11.6.0, Google Fonts):
 *    Cache-First com atualização em background para abrir PDFs locais/cacheados e notas sem internet.
 * 3. APIs dinâmicas (Cloud Run proxy, Firestore REST, Google Auth, Tradução): Network-Only
 *    (o app trata offline via IndexedDB e Firestore persistentLocalCache).
 */

const SHELL_CACHE = 'man-shell-v20270102a';
const CDN_CACHE = 'man-cdn-v20270102a';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icons/icon.svg',
  './src/styles/tokens.css?v=20270102a',
  './src/styles/layout.css?v=20270102a',
  './src/styles/components.css?v=20270102a',
  './src/main.js?v=20270102a',
  './src/config/appConfig.js',
  './src/reader/pdfReader.js',
  './src/reader/reflowExtractor.js',
  './src/services/driveService.js',
  './src/services/firebaseService.js',
  './src/services/googleDriveAuth.js',
  './src/services/pdfCacheService.js',
  './src/services/proxyLibraryService.js',
  './src/services/richNoteStorage.js',
  './src/services/searchIndexService.js',
  './src/services/translationService.js',
  './src/ui/accessControlModal.js',
  './src/ui/highlightModal.js',
  './src/ui/libraryView.js',
  './src/ui/notebookView.js',
  './src/ui/noteStudio.js',
  './src/ui/readerView.js',
  './src/ui/setupModal.js',
];

const CDN_PRECACHE_ASSETS = [
  'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js',
  'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
];

const CACHEABLE_CDN_HOSTS = new Set([
  'cdn.jsdelivr.net',
  'www.gstatic.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
]);

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      await Promise.allSettled(
        APP_SHELL_ASSETS.map((url) =>
          shellCache.add(new Request(url, { cache: 'reload' })).catch(() => {})
        )
      );

      const cdnCache = await caches.open(CDN_CACHE);
      await Promise.allSettled(
        CDN_PRECACHE_ASSETS.map((url) =>
          fetch(url, { mode: 'cors' })
            .then((res) => {
              if (res && res.ok) return cdnCache.put(url, res);
              return null;
            })
            .catch(() => {})
        )
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key !== SHELL_CACHE && key !== CDN_CACHE)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Ignora protocolos internos de extensões ou blobs locais
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // 1. Recursos estáticos da mesma origem (App Shell): Network-First com fallback offline
  if (url.origin === self.location.origin) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(SHELL_CACHE);
        try {
          const networkResp = await fetch(request);
          if (networkResp && networkResp.ok && networkResp.type === 'basic') {
            cache.put(request, networkResp.clone()).catch(() => {});
          }
          return networkResp;
        } catch {
          const exact = await cache.match(request);
          if (exact) return exact;
          const noQuery = await cache.match(request, { ignoreSearch: true });
          if (noQuery) return noQuery;
          if (request.mode === 'navigate') {
            const fallbackIndex = await cache.match('./index.html');
            if (fallbackIndex) return fallbackIndex;
          }
          return new Response('Você está offline e este recurso ainda não está salvo em cache.', {
            status: 503,
            statusText: 'Offline',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
      })()
    );
    return;
  }

  // 2. CDNs versionados (PDF.js, Firebase ESM, Google Fonts): Cache-First para funcionar 100% offline
  if (CACHEABLE_CDN_HOSTS.has(url.hostname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CDN_CACHE);
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        try {
          const networkResp = await fetch(request);
          if (networkResp && (networkResp.ok || networkResp.type === 'opaque')) {
            cache.put(request, networkResp.clone()).catch(() => {});
          }
          return networkResp;
        } catch {
          const fallback = await cache.match(request, { ignoreSearch: true });
          if (fallback) return fallback;
          return new Response('', { status: 503, statusText: 'Offline' });
        }
      })()
    );
  }
});
