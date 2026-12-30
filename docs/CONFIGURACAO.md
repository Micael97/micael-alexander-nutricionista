# Guia Passo a Passo — Firebase Console, Google Cloud Console e Google Drive

Este guia detalha exatamente como configurar o **Micael Alexander Nutricionista** para rodar 100% estático no **GitHub Pages** (`https://micael97.github.io/micael-alexander-nutricionista/`), sem backend e sem segredos no código.

---

## Parte 1 — Configuração no Firebase Console

Acesse o [Firebase Console](https://console.firebase.google.com/?utm_source=antigravity).

### 1.1 Criar o projeto
1. Clique em **Adicionar projeto**.
2. Nome sugerido: `micael-alexander-nutricionista`.
3. O Google Analytics é opcional (pode desativar para simplificar). Clique em **Criar projeto**.

### 1.2 Ativar Firebase Authentication (Google Sign-In)
1. No menu lateral: **Criação (Build) → Authentication → Vamos começar**.
2. Na aba **Método de login (Sign-in method)**, clique em **Google**.
3. Ative a chave **Ativar**, selecione seu e-mail de suporte e clique em **Salvar**.
4. Vá na aba **Configurações (Settings) → Domínios autorizados (Authorized domains)** e clique em **Adicionar domínio**:
   - Adicione: `micael97.github.io`
   - (`localhost` já vem autorizado por padrão para testes locais).

### 1.3 Criar o banco Cloud Firestore
1. No menu lateral: **Criação (Build) → Firestore Database → Criar banco de dados**.
2. Escolha a região mais próxima (ex.: `southamerica-east1` — São Paulo).
3. Selecione **Iniciar no modo de produção** e clique em **Criar**.
4. Abra a aba **Regras (Rules)** no Firestore, substitua todo o conteúdo pelo arquivo [`firestore.rules`](../firestore.rules) deste repositório e clique em **Publicar**.

### 1.4 Registrar o Aplicativo da Web e copiar `firebaseConfig`
1. Clique na engrenagem ao lado de **Visão geral do projeto → Configurações do projeto**.
2. Na seção **Seus apps**, clique no ícone **Web (`</>`)**.
3. Apelido do app: `Micael Alexander Nutricionista Web`. (Não precisa marcar Firebase Hosting, pois usaremos GitHub Pages).
4. Clique em **Registrar app** e copie o objeto `firebaseConfig` exibido na tela.

---

## Parte 2 — Configuração no Google Cloud Console (OAuth 2.0 + Google Drive API)

Use o **mesmo projeto** criado no Firebase no [Google Cloud Console](https://console.cloud.google.com/?utm_source=antigravity).

### 2.1 Ativar a Google Drive API
1. Abra **APIs e serviços → Biblioteca** ([Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com?utm_source=antigravity)).
2. Busque por **Google Drive API** e clique em **Ativar**.

### 2.2 Configurar a Tela de Permissão OAuth (Google Auth Platform)
1. Abra **Google Auth Platform → Público-alvo (Audience)** ([Audience](https://console.cloud.google.com/auth/audience?utm_source=antigravity)) — ou *APIs e serviços → Tela de permissão OAuth*.
2. Se ainda não estiver configurada:
   - **Nome do app:** `Micael Alexander Nutricionista`
   - **E-mail de suporte:** seu e-mail Google
   - **Tipo de público:** **Externo (External)**
   - **Status de publicação:** mantenha em **Em teste (Testing)** — ideal para uso pessoal, sem necessidade de revisão pública do Google.
3. Em **Usuários de teste (Test users)**, clique em **+ ADD USERS** e adicione o **seu e-mail Google** (o mesmo dono da pasta no Drive). Sem isso, o Google exibirá `Error 403: access_denied`.
4. Em **Acesso a dados (Data Access / Scopes)**, garanta que o escopo `https://www.googleapis.com/auth/drive.readonly` esteja permitido (no fluxo GIS o navegador solicita esse escopo diretamente).

### 2.3 Criar o ID do Cliente OAuth 2.0 (Aplicativo da Web)
1. Abra **Google Auth Platform → Clientes (Clients)** ([Clients](https://console.cloud.google.com/auth/clients?utm_source=antigravity)) — ou *APIs e serviços → Credenciais → + Criar credenciais → ID do cliente OAuth*.
2. **Tipo de aplicativo:** `Aplicativo da Web`.
3. **Nome:** `GitHub Pages — Nutrição`.
4. Em **Origens JavaScript autorizadas (Authorized JavaScript origins)**, adicione exatamente (sem barra `/` no final):
   - `https://micael97.github.io`
   - `http://localhost:8080` (para testes locais)
   - `http://127.0.0.1:8080` (opcional para testes locais)
5. **URIs de redirecionamento autorizados:** pode deixar vazio (o GIS Token Client usa popup/fluxo implícito direto no navegador, sem backend).
6. Clique em **Criar** e copie apenas o **ID do cliente** (`xxxxxxxx.apps.googleusercontent.com`).
   > **Importante:** Nunca copie nem utilize a *Chave secreta do cliente* (`client_secret`) em apps estáticos!

---

## Parte 3 — Obter o ID da Pasta no Google Drive

1. Abra o [Google Drive](https://drive.google.com/) e entre na pasta onde estão os seus PDFs de Nutrição.
2. Copie a URL da barra de endereços, por exemplo:
   `https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOpQrStUvWxYz`
3. O ID da pasta é o código após `/folders/` (`1AbCdEfGhIjKlMnOpQrStUvWxYz`). O app também aceita colar a URL inteira e extrai o ID automaticamente.

---

## Parte 4 — Conectar no App (PC e Celular)

1. Abra o app no GitHub Pages: `https://micael97.github.io/micael-alexander-nutricionista/`.
2. Clique no ícone de **Configurações (engrenagem)** no canto superior direito.
3. Cole:
   - O JSON `firebaseConfig`
   - O **Google OAuth 2.0 Web Client ID**
   - A URL ou ID da sua **pasta do Google Drive**
4. Clique em **Salvar configurações**.
5. Faça login com o Google (Firebase) e clique em **Conectar Google Drive**.
6. Para configurar o celular rapidamente: no PC, abra **Configurações → Copiar config (PC → Celular)** e cole o JSON no primeiro campo do modal de Configurações no celular (os dados são apenas identificadores públicos de cliente; o token de acesso do Drive nunca é exportado).
