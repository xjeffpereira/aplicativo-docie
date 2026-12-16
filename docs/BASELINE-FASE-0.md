# Dociê Web — Baseline Técnico e Auditoria da Fase 0 (M0)

**Data:** 16/12/2026  
**Branch:** `feat/docie-web-evolution`  
**Referência:** `docs/PLANO-DOCIE-WEB.md` (Prompt 1 — Fase 0)

---

## 1. Ambiente Validado e Baseline Executável (M0)

| Item | Resultado observado | Observações |
| :--- | :--- | :--- |
| Node.js | `v26.15.0` | Executado localmente |
| pnpm | `12.29.0` | Monorepo (`pnpm-workspace.yaml`) |
| Docker / Compose | `29.10.1` / `5.8.1` | Container `docie-postgres` (`postgres:16-alpine`) |
| `pnpm test` | **15/15 passando** (0 falhas, ~754 ms) | `node --test tests/*.test.js` em `backend/` |
| `pnpm build` | **Sucesso** (~851 ms) | `vite build` (`v6.4.6`), 48 módulos, JS `363.02 kB`, CSS `29.44 kB` |
| Postgres local (`docker compose`) | **Saudável (`accepting connections`)** | Porta `5432` ocupada no host; validado isoladamente com `POSTGRES_PORT=5433` |
| `pnpm migrate` (2x locais) | **Sucesso e idempotente** | Executado com `DATABASE_URL` local (`localhost:5433/docie_db`) e `DATABASE_SSL=false` |
| `pnpm seed` (local) | **Sucesso** | Executado isoladamente no Postgres local Docker (sem alterar banco de produção) |

---

## 2. Mapa da Arquitetura Atual

Monorepo `pnpm` com frontend SPA React/Vite e backend Node.js ESM/Express 4 suportando múltiplos alvos de implantação:

- **Frontend (`frontend/`):** React `^19.0.0` + Vite `^6.0.5` em JavaScript puro. Roteamento manual via `window.location.hash` / `pathname` em `frontend/src/App.jsx` (`#/`, `#/track`, `#/admin`). Estado do carrinho e token admin armazenados em `localStorage`.
- **Backend (`backend/`):** Express `^4.21.2` com fábrica `createApp(db, options)` em `backend/src/app.js` e adaptador Web Fetch API em `backend/src/webHandler.js`.
  - **Entrypoint servidor Node/Render:** `backend/src/server.js` (executa `runSeed(defaultPool)` no startup e sobe HTTP em `0.0.0.0:PORT`).
  - **Entrypoint Cloudflare Workers:** `backend/src/cloudflareWorker.js` (`@neondatabase/serverless`, assets SPA + `/api/*`).
  - **Entrypoint Neon Functions:** `backend/src/neonFunction.js` (`@neon/functions` + `pg`).
- **Infraestrutura presente no repositório:** `docker-compose.yml`, `render.yaml`, `firebase.json` (Hosting `frontend/dist`), `cloudflare.config.ts`, `neon.ts` / `.neon`.

### Diagrama de Dependências

```text
Navegador (React 19 + Vite 6)
  └── frontend/src/api/client.js (fetch + Bearer token em localStorage)
         │
         ▼
Entrypoints Backend
  ├── server.js (Express HTTP / Render)
  ├── cloudflareWorker.js (@neondatabase/serverless + webHandler)
  └── neonFunction.js (@neon/functions + webHandler)
         │
         ▼
backend/src/app.js (CORS, express.json 8mb, /api/uploads, /api/webhooks/:provider, /api/internal/channels/sync)
  ├── routes/publicRoutes.js (9 endpoints públicos)
  ├── middleware/authMiddleware.js (requireAdmin via JWT HS256)
  └── routes/adminRoutes.js (41 endpoints administrativos)
         │
         ▼
Services
  ├── authService.js (scrypt + HMAC-SHA256 JWT)
  ├── orderService.js (quoteOrder, createOrder, updateOrderStatus + estoque transacional)
  ├── couponService.js
  ├── pixService.js (BR Code EMV + CRC16 + qrcode)
  ├── pricingSuggestionService.js
  ├── priceSearchService.js (busca de preços em marketplaces)
  ├── storeProfileService.js
  └── channels/ (channelSyncService, sharedInventoryService, ifoodAdapter, queroDeliveryAdapter)
         │
         ▼
PostgreSQL (pg / @neondatabase/serverless) — 17 tabelas em schema.sql
```

---

## 3. Dependências Reais

- **Raiz (`package.json`):** `@neon/config ^1.14.16`, `@neon/env ^2.1.19`; devDependencies: `cf 1.0.0-rc.7`, `esbuild ^0.28.2`.
- **Backend (`backend/package.json`):** `@neon/functions ^0.11.0`, `@neondatabase/serverless ^1.2.2`, `cors ^2.8.5`, `express ^4.21.2`, `pg ^8.13.1`, `qrcode ^1.5.4`. Sem `helmet`, rate limiter ou validador de schema dedicado.
- **Frontend (`frontend/package.json`):** `react ^19.0.0`, `react-dom ^19.0.0`; devDependencies: `@vitejs/plugin-react ^4.3.4`, `vite ^6.0.5`. Sem biblioteca de testes frontend ou ESLint configurados.

---

## 4. Inventário Funcional

### Frontend
- **Páginas (3):** `StorefrontPage.jsx`, `TrackOrderPage.jsx`, `AdminPage.jsx`.
- **Componentes base (4):** `Header.jsx`, `Icons.jsx`, `PixPaymentCard.jsx`, `Toast.jsx`.
- **Abas do painel administrativo (9):** `OrdersTab.jsx`, `StockTab.jsx`, `MenuTab.jsx`, `SuggestionsTab.jsx`, `ServiceAreasTab.jsx`, `CouponsTab.jsx`, `PixSettingsTab.jsx`, `StoreProfileTab.jsx`, `IntegrationsTab.jsx`.

### Backend (53 rotas HTTP registradas)
- **App / Webhooks / Internas (3 em `backend/src/app.js`):**
  - `GET /api/uploads/:filename` (fallback no PostgreSQL quando não servido do disco local)
  - `POST /api/webhooks/:provider` (iFood / Quero Delivery)
  - `POST /api/internal/channels/sync` (protegido por header `x-sync-secret`)
- **Públicas (9 em `backend/src/routes/publicRoutes.js`):**
  - `GET /api/health`
  - `POST /api/auth/login`
  - `GET /api/store-profile`
  - `GET /api/menu`
  - `GET /api/service-areas`
  - `POST /api/coupons/validate`
  - `POST /api/orders/quote`
  - `POST /api/orders`
  - `GET /api/orders/track/:orderCode`
- **Administrativas (41 em `backend/src/routes/adminRoutes.js`, todas sob `requireAdmin`):**
  - Uploads (`1`): `POST /uploads/image`
  - Dashboard & Pedidos (`3`): `GET /dashboard`, `GET /orders`, `PATCH /orders/:id/status`
  - Estoque & Radar de Preços (`10`): CRUD `/stock`, movimentação `/stock/:id/movement`, cotações `/stock/:id/quotes`, `/stock/search-prompt`, `/stock/:id/check-price`, `/stock/check-all-prices`, `/stock/:id/apply-network-price`
  - Cardápio (`5`): `GET/POST /menu`, `PUT/DELETE /menu/:id`, `PATCH /menu/:id/prepared-quantity`
  - Sugestões de Preço (`4`): `GET /suggestions`, `POST /suggestions/scan`, `POST /suggestions/:id/apply`, `POST /suggestions/:id/dismiss`
  - Áreas de Atendimento (`5`): `GET/POST /service-areas`, `PATCH /service-areas/free-delivery-min`, `PUT/DELETE /service-areas/:id`
  - Cupons (`4`): `GET/POST /coupons`, `PUT/DELETE /coupons/:id`
  - Configurações PIX e Perfil da Loja (`5`): `GET/PUT /settings/pix`, `POST /settings/pix/preview`, `GET/PUT /settings/profile`
  - Integrações Multicanal (`4`): `GET /integrations`, `PUT /integrations/:provider`, `POST /integrations/:provider/sync`, `POST /integrations/:provider/simulate-order`

---

## 5. Mapa do Banco de Dados

Validado no PostgreSQL local via `psql \dt` — **17 tabelas** criadas por `backend/src/db/schema.sql`:

| Domínio | Tabelas |
| :--- | :--- |
| Identidade e Loja | `users`, `store_settings` (`id = 1 CHECK (id = 1)`), `uploaded_images` |
| Estoque e Cotações | `stock_items`, `stock_movements`, `stock_price_quotes` |
| Cardápio e Precificação | `menu_items`, `menu_item_ingredients`, `price_suggestions` |
| Vendas e Entrega | `service_areas`, `coupons`, `orders`, `order_items` |
| Canais Multicanal | `channel_integrations`, `channel_menu_mappings`, `channel_events`, `channel_sync_queue` |

**Índices observados em `schema.sql`:** `idx_orders_status`, `idx_orders_code`, `idx_price_suggestions_status`, `idx_stock_quotes_item`, `idx_orders_channel_ext_id`, `idx_channel_sync_status`.  
**Lacunas estruturais:** ausência de tabela de controle de migrations versionadas (`schema_migrations`) e ausência de coluna de isolamento multi-tenant (`store_id` / `tenant_id`).

---

## 6. Matriz de Riscos por Severidade

| Severidade | Risco identificado | Evidência no código |
| :--- | :--- | :--- |
| **Crítica / Alta** | Trava de segredos em `env.js` só dispara com `NODE_ENV === 'production'`, mas `render.yaml` não define `NODE_ENV=production` e `cloudflareWorker.js` não encaminha `NODE_ENV`; validação é lazy (só no acesso, não no startup). | `backend/src/config/env.js`, `render.yaml`, `backend/src/cloudflareWorker.js` |
| **Alta** | Token JWT de administrador armazenado em `localStorage` (`docie_admin_token`) e sem rotação/refresh ou revogação; ausência de `helmet` e rate limiting. | `frontend/src/api/client.js`, `backend/src/app.js`, `backend/src/services/authService.js` |
| **Alta** | Exposição de dados pessoais (LGPD): `GET /api/orders/track/:orderCode` retorna `SELECT o.*` (nome, telefone e endereço completos) sem rate limiting nem mascaramento, protegido apenas por código hexadecimal curto (`DOC-XXXXXX`). | `backend/src/routes/publicRoutes.js`, `backend/src/services/orderService.js` |
| **Alta** | `backend/src/server.js` executa `runSeed(defaultPool)` em todo startup e apenas faz `console.error` se falhar, permitindo que o servidor suba sem banco funcional. | `backend/src/server.js` |
| **Média** | `adminRoutes.js` concentra 1.313 linhas acoplando validação, SQL e regras de negócio; handler global em `app.js` expõe `err.message` bruto ao cliente. | `backend/src/routes/adminRoutes.js`, `backend/src/app.js` |
| **Média** | RBAC restrito a `ADMIN` e `CUSTOMER` (sem `OWNER`, `MANAGER`, `OPERATOR`); PIX atual gera apenas BR Code estático sem conciliação por gateway/webhook; schema sem versionamento de migrations e sem `store_id`. | `backend/src/db/schema.sql`, `backend/src/middleware/authMiddleware.js`, `backend/src/services/pixService.js` |
| **Baixa** | Sem suíte de testes no frontend, sem linter (ESLint) e sem testes E2E automatizados. | `package.json`, `frontend/package.json` |

---

## 7. Funcionalidades a Preservar

1. Vitrine pública com busca, filtros por categoria e personalização de tema/perfil da loja.
2. Carrinho persistente e cotação exclusiva no backend (`quoteOrder`), cupons e regra de frete grátis por bairro.
3. Criação de pedidos e atualização de status com dedução e estorno transacional de estoque/preparo.
4. Ficha técnica (`menu_item_ingredients`), movimentação de estoque, radar de preços em marketplaces e sugestões de margem.
5. Geração de BR Code PIX atual (preservada como fallback até a implementação do gateway na Fase 5).
6. Adaptadores de integração multicanal (`IFOOD`, `QUERO_DELIVERY`) e fila de sincronização de disponibilidade.

---

## 8. Plano de Refatoração Incremental (Próximas Fases)

1. **Fase 1 (Segurança e fundação backend):** validação obrigatória de ambiente no startup, `NODE_ENV=production` explícito no Render/Cloudflare, `helmet`, rate limiting em login/pedidos/rastreio, mascaramento de PII no rastreio público, tratamento seguro de erros, logs estruturados, separação entre `migrate`/`seed` e startup, e ampliação de RBAC (`OWNER`, `MANAGER`, `OPERATOR`, `CUSTOMER`).
2. **Fase 2 (Arquitetura frontend):** tokens de design, layout responsivo unificado e componentes acessíveis/modulares.
3. **Fase 3 (Catálogo, ficha técnica e estoque):** validações rígidas, regras de custo/margem e consistência transacional.
4. **Fase 4 (Pedidos e operação):** fila operacional responsiva, histórico de status e proteção contra duplicidade.
5. **Fase 5 (Checkout e gateway):** adaptador de pagamento (ex.: Mercado Pago sandbox), webhook idempotente e conciliação.
6. **Fase 6 (Cliente e comunicação):** experiência completa cliente → operação e notificações transacionais.
7. **Fase 7 (Relatórios e integrações):** indicadores, exportação CSV, CEP e integrações sob demanda.
8. **Fase 8 (Hardening e publicação):** E2E, revisão final de segurança, runbooks, backup e deploy.
