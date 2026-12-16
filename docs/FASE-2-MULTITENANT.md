# Dociê Web — Fundação Multi-Tenant (Prompt 3)

**Data:** 16/12/2026  
**Branch:** `feat/docie-web-evolution`  
**Objetivo:** Preparar isolamento lógico por estabelecimento (`tenant_id`) sem construir planos comerciais, billing SaaS ou superadmin, preservando integralmente o funcionamento da instalação inicial single-tenant.

---

## 1. Comparação: Schema Anterior vs. Fundação Multi-Tenant

1. **Nova tabela `tenants`:** representa o estabelecimento (`id`, `slug UNIQUE`, `name`, `active`, `created_at`, `updated_at`), inicializada com o registro padrão `id = 1` (`slug = 'docie-principal'`).
2. **Nova tabela `user_tenants`:** associa usuários a estabelecimentos (`user_id`, `tenant_id`, `role`, `is_default`, `active`, `UNIQUE (user_id, tenant_id)`), preenchida automaticamente via backfill a partir dos usuários já cadastrados em `users`.
3. **Coluna `tenant_id` obrigatória nas 13 tabelas raiz de domínio:**
   - `store_settings`, `uploaded_images`, `stock_items`, `stock_movements`, `stock_price_quotes`, `menu_items`, `price_suggestions`, `service_areas`, `coupons`, `orders`, `channel_integrations`, `channel_events`, `channel_sync_queue`.
   - Tabelas puramente filhas por chave estrangeira (`order_items`, `menu_item_ingredients`, `channel_menu_mappings`) continuam isoladas por meio do vínculo com as entidades pai e filtros explícitos nas consultas com `JOIN`.
4. **`store_settings` multi-tenant:** removida a trava `CHECK (id = 1)`, adicionada sequence `store_settings_id_seq` e criada constraint `UNIQUE (tenant_id)`.
5. **Unicidade e índices compostos por tenant:**
   - `stock_items_tenant_sku_key`: `UNIQUE (tenant_id, sku)`
   - `service_areas_tenant_neighborhood_key`: `UNIQUE (tenant_id, neighborhood)`
   - `coupons_tenant_code_key`: `UNIQUE (tenant_id, code)`
   - `channel_integrations_tenant_provider_key`: `UNIQUE (tenant_id, provider)`
   - `channel_events_tenant_provider_event_key`: `UNIQUE (tenant_id, provider, external_event_id)`
   - `idx_orders_channel_ext_id`: `UNIQUE (tenant_id, source_channel, external_order_id) WHERE external_order_id IS NOT NULL`
   - Índices compostos adicionais iniciando com `tenant_id` para pedidos, estoque, cardápio, bairros, cupons, sugestões, movimentações e fila de sincronização.

---

## 2. Resolução de Contexto e Isolamento

- **Rotas autenticadas (`/api/v1/auth/me`, `/api/v1/admin/*`):**
  - `POST /api/v1/auth/login` resolve o vínculo via [tenantService.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/services/tenantService.js) (`resolveUserTenantMembership`) e grava `tenantId` no JWT assinado.
  - [authMiddleware.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/middleware/authMiddleware.js) define `req.tenantId` exclusivamente a partir da sessão validada. Valores de `tenantId`/`tenant_id` enviados no body, query string ou headers pelo navegador são ignorados.
  - Todas as consultas em [adminRoutes.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/routes/adminRoutes.js) e nos serviços de domínio filtram por `tenant_id`. Ao vincular receitas em `POST/PUT /menu`, os `stockItemId` são validados contra o mesmo `tenantId`.
- **Rotas públicas (`/api/v1/*`):**
  - `resolvePublicTenantId` utiliza o tenant inicial configurado (`DEFAULT_TENANT_ID=1` / `DEFAULT_TENANT_SLUG=docie-principal`) ou resolve por slug explícito (`x-store-slug` / `storeSlug`) quando cadastrado como ativo em `tenants`.

### 2.1 Correções de Revisão Pós-Prompt 3
- **Bloqueio contra escalação no login ([tenantService.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/services/tenantService.js)):** usuários com vínculo desativado (`user_tenants.active = FALSE`) ou estabelecimento suspenso (`tenants.active = FALSE`) recebem `403 TENANT_ACCESS_DENIED` sem fallback para o tenant `1`.
- **Isolamento em webhooks e propagação de erro ([app.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/app.js), [channelSyncService.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/services/channels/channelSyncService.js)):** webhooks com `merchantId` exigem correspondência estrita sem fallback para o tenant `1`, e erros em `propagateOrderStatusToChannel` atualizam `last_error` apenas no registro `integrationId` (ou `(provider, tenant_id)`) do respectivo estabelecimento.
- **Seed e conflitos de upload ([seed.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/db/seed.js), [adminRoutes.js](file:///home/jeff/Documentos/Aplicativo-docie/backend/src/routes/adminRoutes.js)):** `tenant_id` explicitado nos inserts iniciais de estoque e cardápio, e guarda `WHERE uploaded_images.tenant_id = EXCLUDED.tenant_id` em conflitos de upload.

---

## 3. Runbook de Migração (Backup, Validação e Rollback)

### 3.1 Pré-requisitos e Backup Obrigatório (antes de rodar em produção)
1. **No Neon:** criar snapshot ou branch de recuperação antes de aplicar o DDL.
2. **Via `pg_dump`:**
   ```bash
   pg_dump --format=custom --no-owner --file="backup-pre-multitenant-$(date +%Y%m%d-%H%M).dump" "$DATABASE_URL"
   ```

### 3.2 Aplicação e Validação Pós-Migração
1. Aplicar migração idempotente:
   ```bash
   pnpm migrate
   ```
2. Verificar integridade no banco:
   ```sql
   SELECT COUNT(*) AS tenants_count FROM tenants WHERE id = 1;
   SELECT COUNT(*) AS orphan_orders FROM orders WHERE tenant_id IS NULL;
   SELECT COUNT(*) AS orphan_users FROM users u
   WHERE NOT EXISTS (SELECT 1 FROM user_tenants ut WHERE ut.user_id = u.id);
   ```
   Todos os contadores de órfãos devem retornar `0`.

### 3.3 Plano de Rollback
1. **Rollback completo:** restaurar o snapshot/branch do Neon ou aplicar `pg_restore --clean --if-exists -d "$DATABASE_URL" backup-pre-multitenant-*.dump`.
2. **Rollback lógico de código mantendo dados:** fazer rollback da versão da API para o commit anterior; como todas as linhas existentes possuem `tenant_id = 1` com `DEFAULT 1`, nenhuma linha antiga é perdida. Para reverter constraints compostas manualmente (apenas se houver um único tenant `1`), basta restaurar `store_settings_id_check` e os `UNIQUE` simples originais antes de remover `tenant_id`.

---

## 4. Limitações Conhecidas

- O fluxo público continua operando por padrão no tenant inicial `1` (`DEFAULT_TENANT_ID=1`) enquanto a experiência multi-loja por subdomínio/slug no frontend não for ativada.
- Planos comerciais, billing SaaS, convites de equipe e painel superadmin permanecem intencionalmente fora deste ciclo (P2 do roadmap).
