# Fase 5 — Gateway de Pagamento (Prompt 7)

Documento de referência da implementação do gateway de pagamentos com abstração `PaymentProvider` e integração **Mercado Pago Checkout Pro** (sandbox-first, `fetch` nativo + `node:crypto`, sem dependências externas adicionais).

---

## 1. Arquitetura e Abstração `PaymentProvider`

- **`backend/src/services/payments/paymentProvider.js`**:
  - Constantes `PAYMENT_PROVIDERS`, `GATEWAY_PAYMENT_STATUSES`, máquina de estados monotônica `PAYMENT_STATUS_TRANSITIONS` e utilitário `canAdvancePaymentStatus`.
  - Sanitização de payloads (`sanitizeGatewayObject`) removendo segredos, credenciais, PAN/CVV e campos sensíveis antes de persistir logs/auditoria.
  - Seleção de adaptador via `normalizePaymentProvider` e `getPaymentProviderAdapter`.
- **`backend/src/services/payments/mercadoPagoProvider.js`**:
  - Implementação `createMercadoPagoProvider` para Checkout Pro (`POST /checkout/preferences`), consulta oficial (`GET /v1/payments/{id}`), cancelamento de cobrança pendente (`PUT /v1/payments/{id}`) e estorno parcial/total (`POST /v1/payments/{id}/refunds` com `X-Idempotency-Key`).
  - Validação HMAC-SHA256 de assinatura do webhook em `verifyMercadoPagoSignature` usando `crypto.timingSafeEqual` sobre o manifesto `id:[data.id];request-id:[x-request-id];ts:[ts];` e tolerância temporal configurável.
  - Mapeamento oficial de status em `mapMercadoPagoStatus` e bloqueio explícito de modo produção fora de `NODE_ENV=production`.
- **`backend/src/services/payments/paymentService.js`**:
  - Serviço transacional completo: `getPaymentProviderConfig`, `getPublicPaymentConfig`, `updatePaymentProviderConfig`, `createPaymentSession`, `applyProviderPaymentState`, `processPaymentWebhook`, `getOrderPayments`, `getPaymentDetail`, `syncPaymentStatus`, `cancelGatewayPayment`, `refundGatewayPayment`.
  - Chamadas HTTP ao provedor executadas fora de locks de banco de dados; atualização atômica de `payments` e `orders.payment_status` dentro da mesma transação.
  - Criação de preferência/sessão exclusivamente no backend com `external_reference` não previsível (`internal_reference`), idempotência e reaproveitamento de sessão ativa.
  - Separação entre status logístico (`orders.status`) e financeiro (`orders.payment_status`), com estorno compensatório de estoque/cupom apenas quando pagamento muda para `EXPIRADO` em pedido ainda `PENDENTE`.

---

## 2. Schema e Banco de Dados (`backend/src/db/schema.sql`)

- **`orders`**:
  - Coluna `payment_reference` e índice `idx_orders_payment_reference`.
  - Check constraint `orders_payment_status_check` ampliada com `EXPIRADO` e `ESTORNADO_PARCIAL`.
- **`payment_provider_configs`**:
  - Configuração por tenant (sandbox/produção, habilitação, TTL de sessão e `fee_config_json` com tarifas/taxas configuráveis sem valores hardcoded), com registro inicial desabilitado em sandbox para o tenant `1`.
- **`payments`**:
  - Registro das cobranças, `internal_reference`, `provider_preference_id`, `provider_payment_id`, URLs de checkout, valores bruto/líquido/taxa/estornado e snapshot de configuração aplicada.
- **`payment_attempts`**:
  - Trilha de auditoria sanitizada das chamadas de criação, consulta, cancelamento e estorno sem segredos, PII ou dados de cartão.
- **`payment_refunds`**:
  - Registro de estornos parciais e totais com chave de idempotência.
- **`payment_webhook_events`**:
  - Deduplicação idempotente de notificações recebidas e proteção contra eventos fora de ordem.

---

## 3. Segurança de Webhook e Máquina de Estados

- Retornos de navegador (`checkout_return=success`) são tratados apenas como estado informativo no frontend e **nunca** confirmam pagamento.
- Webhooks (`POST /api/v1/webhooks/payments/:provider`) exigem `data.id` e `x-request-id`, validam assinatura `x-signature` HMAC-SHA256, verificam janela de tolerância (`PAYMENT_WEBHOOK_TOLERANCE_SECONDS`), validam coerência `live_mode` vs `sandbox_mode`, deduplicam em `payment_webhook_events` e sempre consultam a API oficial (`GET /v1/payments/{id}`) antes de atualizar estado.
- `canAdvancePaymentStatus` impede regressões de estado causadas por eventos atrasados ou fora de ordem, e `shouldPropagateToOrder` protege pedidos já pagos ou com nova tentativa ativa contra sobrescrita/cancelamento por expiração de tentativa antiga.
- Endurecimentos adicionais de produção: ordem canônica de locks (`orders -> payments`) em webhooks e reembolsos, reserva `PENDING` de estornos antes de chamar o provedor, liberação de `idempotency_key` em falhas transitórias com espera coordenada para requisições simultâneas, validação estrita de `external_reference` no `sync` manual, projeção pública reduzida (`formatPublicPaymentSummary`) sem expor `internalReference` e sanitização de mensagens de erro (`sanitizeErrorMessage`).

---

## 4. Endpoints, RBAC e Frontend

### Rotas Públicas e Webhook
- `POST /api/v1/webhooks/payments/:provider` — recebimento de notificações com rate limit dedicado (`webhooks`).
- `GET /api/v1/payment-config` — configuração pública do provedor ativo para a loja (sem segredos).
- `POST /api/v1/orders/:orderCode/payment-session` — geração/reuso de sessão Checkout Pro para o pedido.
- `GET /api/v1/orders/track/:orderCode` — inclui resumo `latestPayment`.

### Rotas Administrativas (`/api/v1/admin/...`)
- `GET` / `PUT /settings/payments` (`ADMIN_ONLY`) — leitura e atualização da configuração e tarifas do gateway.
- `GET /orders` (inclui `latestPayment` em lote), `GET /orders/:id/payments`, `GET /payments/:id`, `POST /payments/:id/sync` (`STAFF`).
- `POST /orders/:id/payment-session`, `POST /payments/:id/cancel`, `POST /payments/:id/refund` (`MANAGEMENT`).

### Frontend
- `frontend/src/pages/StorefrontPage.jsx` e `frontend/src/pages/TrackOrderPage.jsx`: CTA de Checkout Pro mantendo fallback de PIX estático, além de tratamento de `#/track?order=...&checkout_return=...` sem aprovação falsa.
- `frontend/src/components/admin/PixSettingsTab.jsx`: painel configurável de gateway e tarifas (`fee_config_json`).
- `frontend/src/components/admin/OrdersTab.jsx`: ações operacionais de sincronização, cancelamento e estorno parcial/total.
- `frontend/src/utils/format.js`, `frontend/src/types/domain.ts`, `frontend/src/api/client.js` e `frontend/src/App.jsx`: metadados `EXPIRADO`/`ESTORNADO_PARCIAL`, tipagem `PaymentSummary` e métodos HTTP do gateway.

---

## 5. Variáveis de Ambiente e Tarifas Configuráveis

Configuradas exclusivamente no backend (`.env.example` / `backend/src/config/env.js`):
- `PAYMENT_PROVIDER` (ex.: `MERCADO_PAGO`)
- `MP_SANDBOX_MODE` (`true` em dev/test; produção exige `NODE_ENV=production`)
- `MP_ACCESS_TOKEN`
- `MP_WEBHOOK_SECRET`
- `MP_NOTIFICATION_URL`
- `APP_PUBLIC_URL`
- `PAYMENT_WEBHOOK_TOLERANCE_SECONDS`

Tarifas e taxas de liquidação são persistidas em `payment_provider_configs.fee_config_json` e editáveis via `PUT /api/v1/admin/settings/payments` (`PixSettingsTab.jsx`), nunca fixadas em código.

---

## 6. Validações Executadas

- **Migrações PostgreSQL idempotentes (2× seguidas)**:
  - `DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm migrate && DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm migrate` — ambas concluídas com código `0`.
- **Suíte completa com PostgreSQL (`backend/tests/*.test.js`)**:
  - `DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm test` — **34/34 testes aprovados** (0 falhas, 0 pulados), incluindo `tests/payment-provider.test.js` e `tests/payments-lifecycle.pg.test.js`.
- **Suíte offline (`pnpm test`)**:
  - **31 aprovados**, 0 falhas e 3 testes de integração PostgreSQL pulados por ausência de `TEST_DATABASE_URL` / `DATABASE_URL`.
- **Frontend (`pnpm --filter ./frontend typecheck && pnpm build`)**:
  - `tsc --noEmit` e `vite build` concluídos com sucesso (62 módulos transformados, código `0`).
