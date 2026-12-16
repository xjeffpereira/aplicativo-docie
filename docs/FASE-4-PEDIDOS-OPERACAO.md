# Fase 4 — Pedidos e Operação

Documentação técnica da evolução implementada no **Prompt 6** de [PLANO-DOCIE-WEB.md](./PLANO-DOCIE-WEB.md).

## 1. Visão Geral

A Fase 4 consolida a jornada ponta a ponta de pedidos (cardápio → adicionais → entrega ou retirada → orçamento no backend → criação transacional idempotente → fila operacional → histórico e rastreio pelo cliente), mantendo:

- **Backend como fonte única da verdade:** preços de itens, adicionais, frete por bairro, cupons e totais são sempre recalculados no servidor, ignorando qualquer valor enviado pelo navegador.
- **Pagamento separado de pedido:** nenhum pedido nasce aprovado; todos iniciam com `payment_status = 'AGUARDANDO_PAGAMENTO'` (integração com gateway será tratada no Prompt 7).
- **Zero exposição de PII no rastreio público:** `/api/v1/orders/track/:orderCode` exibe apenas status, itens, snapshots de adicionais, resumo logístico e linha do tempo sem nome, telefone ou endereço do cliente.

---

## 2. Alterações no Schema PostgreSQL ([schema.sql](../backend/src/db/schema.sql))

- **`orders`:**
  - `fulfillment_type VARCHAR(20) NOT NULL DEFAULT 'DELIVERY' CHECK (fulfillment_type IN ('DELIVERY', 'PICKUP'))`
  - `payment_status VARCHAR(30) NOT NULL DEFAULT 'AGUARDANDO_PAGAMENTO' CHECK (payment_status IN ('AGUARDANDO_PAGAMENTO', 'APROVADO', 'RECUSADO', 'ESTORNADO', 'CANCELADO'))`
  - `idempotency_key VARCHAR(120)` e índice único parcial `idx_orders_tenant_idempotency_key (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL`
  - `request_fingerprint VARCHAR(64)` e índice `idx_orders_tenant_fingerprint_created (tenant_id, request_fingerprint, created_at DESC)`
  - `cancellation_reason TEXT`, `cancelled_at TIMESTAMPTZ` e índice `idx_orders_tenant_status_created`
- **`order_items`:**
  - `item_description_snapshot TEXT`
  - `base_unit_price_snapshot NUMERIC(12, 2)`
  - `options_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb`
  - `options_total_snapshot NUMERIC(12, 2) NOT NULL DEFAULT 0`
  - `notes TEXT`
- **`order_status_history`:**
  - Histórico auditável de transições (`tenant_id`, `order_id`, `from_status`, `to_status`, `reason`, `actor_user_id`, `actor_name`, `source`, `created_at`) com backfill idempotente para pedidos já existentes e registro inicial automático também na ingestão de canais externos em [channelSyncService.js](../backend/src/services/channels/channelSyncService.js).

---

## 3. Máquina de Estados e Regras de Domínio ([orderService.js](../backend/src/services/orderService.js))

### 3.1 Transições Permitidas

| Status atual | Entrega (`DELIVERY`) | Retirada (`PICKUP`) |
| --- | --- | --- |
| `PENDENTE` | `CONFIRMADO`, `CANCELADO` | `CONFIRMADO`, `CANCELADO` |
| `CONFIRMADO` | `EM_PREPARO`, `CANCELADO` | `EM_PREPARO`, `CANCELADO` |
| `EM_PREPARO` | `SAIU_ENTREGA`, `CANCELADO` | `ENTREGUE`, `CANCELADO` |
| `SAIU_ENTREGA` | `ENTREGUE`, `CANCELADO` | — |
| `ENTREGUE` | *(terminal)* | *(terminal)* |
| `CANCELADO` | *(terminal)* | *(terminal)* |

Transições fora da matriz falham com `409 INVALID_STATUS_TRANSITION`.

### 3.2 Idempotência e Proteção contra Duplicidade

1. **Com `Idempotency-Key` (header ou `body.idempotencyKey`):**
   - Lock transacional por chave (`pg_advisory_xact_lock`) + índice único `(tenant_id, idempotency_key)`.
   - Retries paralelos ou sequenciais com o mesmo payload retornam HTTP `200`, cabeçalho `X-Idempotent-Replay: true` e o pedido original sem duplicar baixa de estoque ou uso de cupom.
   - Reutilização da mesma chave para conteúdo divergente falha com `409 IDEMPOTENCY_KEY_CONFLICT`.
2. **Sem `Idempotency-Key`:**
   - Lock por `request_fingerprint` (SHA-256 canônico por tenant, cliente, modalidade, endereço, pagamento, cupom, itens, adicionais ordenados e observações).
   - Submissões idênticas dentro de 60 segundos falham com `409 DUPLICATE_ORDER` informando o código do pedido existente.

### 3.3 Cancelamento Compensatório

- `POST /api/v1/admin/orders/:id/cancel` (e transição para `CANCELADO`) executam em transação:
  - Estorno compensatório de insumos e `prepared_quantity` via `adjustStockForOrder(..., 'RETURN', tenantId)` gravando movimentos `ORDER_RETURN`.
  - Restauração do contador `coupons.used_count` quando havia cupom aplicado.
  - Atualização de `payment_status = 'CANCELADO'`, `cancellation_reason`, `cancelled_at` e registro em `order_status_history`.
  - Chamadas repetidas em `/cancel` respondem com `alreadyCancelled: true` sem duplicar estorno.

---

## 4. Endpoints e UI Atualizados

### 4.1 Backend ([publicRoutes.js](../backend/src/routes/publicRoutes.js), [adminRoutes.js](../backend/src/routes/adminRoutes.js), [validationMiddleware.js](../backend/src/middleware/validationMiddleware.js))

- `POST /api/v1/orders/quote`: valida modalidade (`DELIVERY` / `PICKUP`), adicionais obrigatórios/mín/máx e devolve breakdown por item (`baseUnitPrice`, `optionsTotal`, `unitPrice`, `optionsSnapshot`, `notes`).
- `POST /api/v1/orders`: suporta `DELIVERY` e `PICKUP`, `selectedOptionIds`, observação por item e `Idempotency-Key`.
- `GET /api/v1/orders/track/:orderCode`: retorna modalidade, `payment_status`, snapshots de adicionais e `statusHistory` sem PII (omite `customer_name`, `customer_phone`, endereço, `items[].notes` e `cancellation_reason`).
- `GET /api/v1/admin/orders`, `GET /api/v1/admin/orders/:id`, `GET /api/v1/admin/orders/:id/history`, `PATCH /api/v1/admin/orders/:id/status`, `POST /api/v1/admin/orders/:id/cancel`: acesso liberado para `STAFF` (`OWNER`, `ADMIN`, `MANAGER`, `OPERATOR`), isolado por `tenant_id`, com validação explícita de filtros `status`/`fulfillmentType`.

### 4.2 Frontend

- [StorefrontPage.jsx](../frontend/src/pages/StorefrontPage.jsx): modal com grupos de adicionais (única/múltipla escolha), validação min/máx e observação por item; alternância entre Entrega e Retirada no balcão; forma de pagamento corrigida para `CARTAO`; envio automático de `Idempotency-Key` estável por rascunho; card pós-pedido indicando aguardando confirmação e atalho para rastreio.
- [TrackOrderPage.jsx](../frontend/src/pages/TrackOrderPage.jsx): stepper adaptado para Entrega (5 etapas) ou Retirada (4 etapas), badges separados de status do pedido e pagamento, exibição dos adicionais e linha do tempo de status.
- [OperationsPage.tsx](../frontend/src/pages/OperationsPage.tsx) e [OrdersTab.jsx](../frontend/src/components/admin/OrdersTab.jsx): transições guiadas exclusivamente por `allowedNextStatuses`, modal de cancelamento com motivo opcional via `api.cancelOrder`, histórico colapsável de status, busca rápida e atualização automática (20s) na tela operacional.

---

## 5. Correções Pós-Revisão (`/code-review-checklist`)

1. **Remoção de texto livre/PII no rastreio público:** `GET /api/v1/orders/track/:orderCode` e `TrackOrderPage.jsx` passaram a omitir `items[].notes` e `cancellation_reason`; o erro `409 DUPLICATE_ORDER` não expõe mais o `order_code` existente.
2. **Aritmética decimal e trava canônica em estoque:** `adjustStockForOrder` passou a usar `mulQuantity` + `addQuantity` (`decimal.js`, `BigInt`) e travar `menu_items` ordenadamente (`FOR UPDATE`) antes de alterar quantidades/insumos.
3. **Entropia e resiliência em código do pedido:** `generateOrderCode()` ampliado para 32 bits (`DOC-XXXXXXXX`) com retry automático em eventual colisão `23505` em `order_code`.
4. **Contrato de canais, filtros e UX:** `PATCH /admin/orders/:id/status` propaga `order.status` normalizado; `GET /admin/orders` valida `status` e `fulfillmentType` com `400`; `StorefrontPage.jsx` soma todas as variações no badge dos cards, limita incrementos a 100 unidades e ajusta o copy/botão do modal PIX para entrega vs retirada sem sugerir pagamento concluído; `OperationsPage.tsx` pausa polling em aba oculta, sobreposição ou diálogo aberto.
5. **Serialização de migrações (`migrate.js`):** `runMigrations` passou a executar dentro de `withTransaction` com `pg_advisory_xact_lock`, eliminando deadlocks `40P01` quando processos paralelos executam DDL simultaneamente.

---

## 6. Verificações Executadas

- **Migração PostgreSQL local (2× consecutivas):** `DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm migrate` — saída `0` nas duas execuções.
- **Suíte com PostgreSQL real (`localhost:5433`):** `DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm test` — **31/31 testes passando, 0 falhas, 0 ignorados**, cobrindo:
  - [orders-flow.test.js](../backend/tests/orders-flow.test.js) (máquina de estados, fingerprint, `Idempotency-Key` e adicionais/preço adulterado).
  - [orders-lifecycle.pg.test.js](../backend/tests/orders-lifecycle.pg.test.js) (5 retries concorrentes idempotentes, conflito `409 IDEMPOTENCY_KEY_CONFLICT`, duplicidade sem chave `409 DUPLICATE_ORDER`, snapshot imutável após reajuste de catálogo, corrida de estoque entre clientes, máquina de estados `DELIVERY`/`PICKUP`, cancelamento com estorno + idempotência dupla e isolamento multi-tenant).
- **Suíte offline (sem PostgreSQL local):** `pnpm test` — **29/31 passando, 2 testes `.pg.test.js` ignorados, 0 falhas**.
- **Typecheck e build frontend:** `pnpm --filter ./frontend typecheck && pnpm build` — saída `0`.
