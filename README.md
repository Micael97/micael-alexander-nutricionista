# Micael Alexander Nutricionista — Plataforma de Estudos (SPA/PWA)

Aplicação web estática (100% front-end em HTML, CSS e JavaScript modular via ES Modules) hospedada no **GitHub Pages**, projetada para leitura e estudo de livros e artigos de Nutrição armazenados de forma privada no **Google Drive**, com sincronização entre PC e celular via **Firebase**.

## Construção Incremental

- **Etapa 1 (Concluída):** Estrutura do repositório, guia completo de configuração Firebase + Google Cloud (OAuth + Drive API), `firestore.rules` restritas ao UID autenticado, Login com Google (Firebase Auth), listagem de PDFs de uma pasta privada do Google Drive (GIS OAuth `drive.readonly` em memória com tratamento de expiração sem perder a página) e leitor **PDF.js** com **navegação horizontal obrigatória** (swipe no celular, setas/teclado no PC) e *lazy loading* (página atual + adjacentes).
- **Etapa 2 (Concluída):** Camada de texto selecionável sobre o PDF, menu contextual ao selecionar texto (5 cores + **Grifar + Vincular Nota**), sincronização em tempo real no Firestore (`users/{uid}/highlights` e `users/{uid}/notebooks`), **Modo Leitura (Refluxo)** paginado lateralmente com controle de fonte e temas Claro/Sépia/Escuro, **Caderno de Notas** com cadernos personalizados, criação de notas livres, movimentação e exclusão direta nos cards, além de cache local offline em IndexedDB para os últimos PDFs abertos.
- **Etapa 3 (Concluída):** Indexação em lotes no IndexedDB (página a página com limpeza de memória e opção cancelar), **Busca Rápida** por termos (insensível a acentos) e **tópicos/tags** sincronizados no Firestore com trecho destacado e abertura direta na página, e **Tradução Contextual** no leitor via API gratuita **MyMemory** com troca de idiomas e fallback direto para o **Google Tradutor**.

## Estrutura do Repositório

```text
micael-alexander-nutricionista/
├── index.html                    # Shell SPA/PWA responsivo (100dvh, GIS + ES Modules)
├── manifest.webmanifest          # Manifesto PWA instalável no celular/desktop
├── firestore.rules               # Regras de segurança do Cloud Firestore (auditadas: 5/5)
├── README.md                     # Visão geral do projeto e roadmap concluído
├── docs/
│   └── CONFIGURACAO.md           # Passo a passo exato Firebase Console + Google Cloud Console
├── assets/
│   └── icons/
│       └── icon.svg              # Ícone vetorial do app
└── src/
    ├── main.js                   # Bootstrap, abas, sync Firestore, cache offline e indexação
    ├── config/
    │   ├── appConfig.js          # Configuração pública (sem segredos) + extrator de Folder ID
    │   └── appConfig.example.js  # Modelo de configuração pública
    ├── services/
    │   ├── firebaseService.js    # Firebase Auth + Firestore CRUD/onSnapshot (docs, grifos, cadernos)
    │   ├── googleDriveAuth.js    # Token Manager GIS em memória (drive.readonly) + login hint + 401
    │   ├── driveService.js       # Google Drive API v3 (listar pasta, validar pasta, baixar PDF)
    │   ├── pdfCacheService.js    # Cache LRU em IndexedDB para PDFs offline e catálogo da pasta
    │   ├── searchIndexService.js # Indexação em lotes no IndexedDB e busca rápida sem acentos
    │   └── translationService.js # Tradução contextual via MyMemory + fallback Google Tradutor
    ├── reader/
    │   ├── pdfReader.js          # Motor PDF.js com lazy loading, text layer e pintura de grifos
    │   └── reflowExtractor.js    # Extração limpa de parágrafos, contexto e ancoragem de grifos
    ├── ui/
    │   ├── libraryView.js        # Aba 1: Biblioteca, busca em texto completo, indexação e tópicos
    │   ├── readerView.js         # Aba 2: Leitor híbrido (PDF + Refluxo), menu contextual e tradução
    │   ├── highlightModal.js     # Modais de grifo/nota, cadernos personalizados e tópicos/tags
    │   ├── notebookView.js       # Aba 3: Caderno de Notas com cadernos, filtros, mover e excluir
    │   └── setupModal.js         # Modal de configuração Firebase / OAuth Client ID / Pasta Drive
    └── styles/
        ├── tokens.css            # Paleta editorial, tipografia e variáveis CSS
        ├── layout.css            # Shell mobile-first 100dvh sem overflow horizontal
        └── components.css        # Cards, botões GSI, leitor horizontal, modais e toasts
```

## Configuração Inicial

Siga o passo a passo completo em **[`docs/CONFIGURACAO.md`](./docs/CONFIGURACAO.md)** para configurar:
1. **Firebase Console** (Authentication Google Sign-In, Domínios Autorizados, Firestore Database e publicação do [`firestore.rules`](./firestore.rules)).
2. **Google Cloud Console** (Google Drive API, Tela de permissão OAuth com usuário de teste e Web Client ID).

## Executar Localmente

Como o app usa ES Modules nativos, basta servir a pasta com qualquer servidor HTTP estático (sem precisar instalar pacotes):

```bash
python3 -m http.server 8080
```

Depois abra `http://localhost:8080` no navegador.
