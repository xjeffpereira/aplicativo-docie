# Dociê Web — Fase 1: Segurança e Fundação Backend

**Data:** 16/12/2026  
**Branch:** `feat/docie-web-evolution`  
**Marco associado:** M1 — Autenticação, autorização e fundação backend seguras

---

## 1. Resumo das Alterações Implementadas

### 1.1 Configuração, Startup Fail-Fast e Estado Imutável
- [env.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/config/env.js): adicionada função `validateEnv(runtimeEnv)` e lista `INSECURE_SECRETS`. Em `NODE_ENV=production`, a inicialização falha imediatamente caso `DATABASE_URL` falte, `JWT_SECRET` seja padrão/ausente/menor que 32 caracteres, `CORS_ORIGIN` contenha `*` ou esteja vazio, ou `SEED_ON_STARTUP=true` com `ADMIN_PASSWORD` insegura.
- [server.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/server.js): startup agora valida `validateEnv`, verifica conexão com o PostgreSQL (`SELECT 1`) com falha rápida (`process.exit(1)`) e executa `runSeed()` apenas fora de produção ou com `SEED_ON_STARTUP=true`.
- [cloudflareWorker.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/cloudflareWorker.js): removida mutação global de `process.env` (`syncProcessEnv`); configuração passa a ser imutável por requisição via `validateEnv` com `NODE_ENV=production` padrão.
- [render.yaml](file:///home/jeff/Documentos/Aplicativo-docie/render.yaml) e [.env.example](file:///home/jeff/Documentos/Aplicativo-docie/.env.example): `NODE_ENV=production` adicionado ao Render e todas as variáveis de segurança/rate limit documentadas.

### 1.2 Autenticação, Sessão, Revogação e RBAC
- **Estratégia de transição de sessão (Bearer + Cookie `HttpOnly`):**
  - Mantido o campo `token` na resposta de `POST /api/auth/login` e o cabeçalho `Authorization: Bearer` para compatibilidade imediata com o frontend atual (`localStorage` + CORS cross-origin entre Firebase Hosting e Render).
  - Adicionado simultaneamente o cookie `docie_session` (`HttpOnly; SameSite=Lax; Path=/`, com `Secure` em produção) no login, lido automaticamente pelo backend em `extractTokenFromRequest`, além dos novos endpoints `POST /api/auth/logout` e `GET /api/auth/me` (também em `/api/v1/*`).
  - Tokens JWT passaram a emitir `jti` único (`crypto.randomUUID()`), com revogação híbrida (memória + tabela PostgreSQL `revoked_tokens`) via [sessionRevocationService.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/services/sessionRevocationService.js).
- **RBAC ampliado (`OWNER`, `ADMIN`, `MANAGER`, `OPERATOR`, `CUSTOMER`):**
  - Constraint `users_role_check` atualizada em [schema.sql](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/db/schema.sql).
  - Políticas por recurso em [adminRoutes.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/routes/adminRoutes.js):
    - `STAFF` (`OWNER`, `ADMIN`, `MANAGER`, `OPERATOR`): leitura de dashboard, pedidos, estoque e cardápio; alteração de status de pedidos e quantidade preparada.
    - `MANAGEMENT` (`OWNER`, `ADMIN`, `MANAGER`): uploads, gestão de estoque/cotações, cardápio, sugestões de margem, áreas de entrega e cupons.
    - `ADMIN_ONLY` (`OWNER`, `ADMIN`): configurações de PIX, perfil/tema da loja e integrações multicanal.
  - Guard `requireSameTenant` adicionado em [authMiddleware.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/middleware/authMiddleware.js) preparando a Fase 2/multi-tenant.

### 1.3 Hardening da API, LGPD, Observabilidade e Versionamento `/api/v1`
- [securityMiddleware.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/middleware/securityMiddleware.js): headers de segurança (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Content-Security-Policy`, `Strict-Transport-Security` em produção, remoção de `X-Powered-By`) e **rate limiting** por IP em login, criação de pedidos, rastreio e validação de cupons.
- [validationMiddleware.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/middleware/validationMiddleware.js): validação estruturada de payloads (`400 VALIDATION_ERROR`) e whitelist `ALLOWED_PAYMENT_METHODS` (`PIX`, `CARTAO`, `DINHEIRO`, `OUTRO`).
- [observabilityMiddleware.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/middleware/observabilityMiddleware.js): `X-Request-Id`, logs JSON estruturados e função `redactSensitive()` para mascarar senhas, tokens, chaves PIX, telefones e endereços em logs.
- [publicRoutes.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/routes/publicRoutes.js) e [TrackOrderPage.jsx](file:///home/jeff/Documentos/Aplicativo-docie/frontend/src/pages/TrackOrderPage.jsx): rota pública `GET /orders/track/:orderCode` não expõe mais nome, telefone, rua, número ou observações do cliente (LGPD), retornando projeção mínima e `delivery_summary`.
- [app.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/app.js): rotas disponíveis em **`/api/v1/*`** (com header `X-API-Version: v1`) mantendo `/api/*` como alias retrocompatível; erros `5xx` não expõem `err.message` interno; paginação adicionada em `GET /api/admin/orders`; `trust proxy` configurado para produção e store de rate limit injetável para persistência no isolate do Cloudflare Worker.
- [orderService.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/services/orderService.js), [pixService.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/services/pixService.js) e [channelSyncService.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/services/channels/channelSyncService.js): guarda atômica no incremento de `used_count` de cupons (`409 COUPON_EXHAUSTED`), locks determinísticos (`ORDER BY id`) em `menu_items` e `stock_items`, eliminação de query N+1 em `adjustStockForOrder` e geração do PNG do QR Code PIX movida para após o `COMMIT` da transação.

### 1.4 Correções de Revisão Pós-Fase 1
- **RBAC normalizado ([adminRoutes.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/routes/adminRoutes.js)):** `resolveAdminRouteRoles` normaliza maiúsculas/minúsculas e barras repetidas e monta guardas explícitos em `/settings` e `/integrations`, impedindo bypass por variação de caixa (ex.: `/Settings/pix`).
- **Rate limit anti-spoofing e Worker ([securityMiddleware.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/middleware/securityMiddleware.js), [cloudflareWorker.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/cloudflareWorker.js)):** `CF-Connecting-IP` só é aceito quando `trustCloudflare: true`, `Map` de buckets possui teto máximo de entradas e limiters do Cloudflare Worker são cacheados em escopo de módulo do isolate.
- **Revogação *fail-closed* e limpeza ([sessionRevocationService.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/services/sessionRevocationService.js)):** erros reais de PostgreSQL em `revoke()`/`isRevoked()` geram log e falham fechado (`500`); apenas tabela ausente em mocks (`42P01`) faz fallback em memória; limpeza oportunista remove tokens expirados de `revoked_tokens`.
- **Proteção CSRF para sessão via cookie ([authMiddleware.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/middleware/authMiddleware.js), [publicRoutes.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/routes/publicRoutes.js)):** mutações autenticadas exclusivamente por cookie `docie_session` exigem cabeçalho `Origin`/`Referer` presente na allowlist (`403 CSRF_REJECTED`).

---

## 2. Variáveis de Ambiente Documentadas

Consultar [.env.example](file:///home/jeff/Documentos/Aplicativo-docie/.env.example). Em produção, `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET` (>= 32 chars) e `CORS_ORIGIN` (sem `*`) são obrigatórias no startup.

---

## 3. Riscos Remanescentes para Próximas Fases

1. **Remoção total de `localStorage` no Admin (Fase 2 / Infraestrutura):** se frontend e backend permanecerem em domínios distintos (Firebase Hosting + Render), migrar 100% para cookie `HttpOnly` exige proxy reverso no mesmo domínio (ou CORS com `credentials: 'include'` + proteção CSRF explícita) — transição preparada pelo suporte duplo atual.
2. **Isolamento multi-tenant em tabelas e queries (Fase 2 / Prompt 3):** `requireSameTenant` já existe como guard no middleware, porém as tabelas de domínio ainda não possuem coluna `store_id`.
3. **Gateway de pagamento real e webhooks financeiros (Fase 5):** geração PIX continua apenas como BR Code estático até a integração do gateway.
4. **Rate limiting distribuído:** implementação atual em memória por instância atende instância única; para múltiplas réplicas, evoluir para Redis/KV futuramente.
