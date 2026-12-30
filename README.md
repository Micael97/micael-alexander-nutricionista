# Micael Alexander Nutricionista — Plataforma de Estudos (SPA/PWA)

Aplicação web estática (100% front-end em HTML, CSS e JavaScript modular via ES Modules) hospedada no **GitHub Pages**, projetada para leitura e estudo de livros e artigos de Nutrição armazenados de forma privada no **Google Drive**, com sincronização entre PC e celular via **Firebase**.

## Construção Incremental

- **Etapa 1 (Concluída):** Estrutura do repositório, guia completo de configuração Firebase + Google Cloud (OAuth + Drive API), `firestore.rules` restritas ao UID autenticado, Login com Google (Firebase Auth), listagem de PDFs de uma pasta privada do Google Drive (GIS OAuth `drive.readonly` em memória com tratamento de expiração sem perder a página) e leitor **PDF.js** com **navegação horizontal obrigatória** (swipe no celular, setas/teclado no PC) e *lazy loading* (página atual + adjacentes).
- **Etapa 2 (Concluída):** Camada de texto selecionável sobre o PDF, menu contextual ao selecionar texto (5 cores + **Grifar + Vincular Nota**), sincronização em tempo real no Firestore (`users/{uid}/highlights`), **Modo Leitura (Refluxo)** paginado lateralmente com controle de fonte e temas Claro/Sépia/Escuro, e **Caderno de Notas** consolidado com filtros por documento, cor, palavra-chave e salto direto à página exata.
- **Etapa 3 (Próxima):** Indexação em lotes no IndexedDB (sem sobrecarregar o Firestore), busca rápida por termos/tópicos com salto direto para a página e tradução contextual via MyMemory + fallback para Google Tradutor.

## Estrutura do Repositório

```text
micael-alexander-nutricionista/
├── index.html                    # Shell SPA/PWA responsivo (100dvh, GIS + ES Modules)
├── manifest.webmanifest          # Manifesto PWA instalável no celular/desktop
├── firestore.rules               # Regras de segurança do Cloud Firestore (isoladas por UID)
├── README.md                     # Visão geral do projeto e roadmap
├── docs/
│   └── CONFIGURACAO.md           # Passo a passo exato Firebase Console + Google Cloud Console
├── assets/
│   └── icons/
│       └── icon.svg              # Ícone vetorial do app
└── src/
    ├── main.js                   # Bootstrap, controle de abas, sync Firestore (progresso e grifos)
    ├── config/
    │   ├── appConfig.js          # Configuração pública (sem segredos) + extrator de Folder ID
    │   └── appConfig.example.js  # Modelo de configuração pública
    ├── services/
    │   ├── firebaseService.js    # Firebase Auth + Firestore CRUD/onSnapshot (progresso e grifos)
    │   ├── googleDriveAuth.js    # Token Manager GIS em memória (drive.readonly) + tratamento 401
    │   └── driveService.js       # Google Drive API v3 (listar pasta, validar pasta, baixar PDF)
    ├── reader/
    │   ├── pdfReader.js          # Motor PDF.js com lazy loading, text layer e pintura de grifos
    │   └── reflowExtractor.js    # Extração limpa de parágrafos, contexto e ancoragem de grifos
    ├── ui/
    │   ├── libraryView.js        # Aba 1: Biblioteca de PDFs do Drive e progresso de leitura
    │   ├── readerView.js         # Aba 2: Leitor híbrido (PDF + Refluxo), menu contextual e drawer
    │   ├── highlightModal.js     # Modal para criar, editar e excluir grifos + notas vinculadas
    │   ├── notebookView.js       # Aba 3: Caderno de Notas com filtros e retorno à página exata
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
