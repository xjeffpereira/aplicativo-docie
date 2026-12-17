# Fase 7 — Relatórios, Observabilidade e Qualidade (Prompt 9)

## Visão Geral
Esta fase entrega visibilidade operacional e financeira para gestão da loja, telemetria HTTP em tempo real, alertas consolidados de falha em webhooks/integrações, endpoints dedicados de saúde (`health/live` e `health/ready`), procedimentos automatizados de backup/restauração PostgreSQL e cobertura E2E das 10 jornadas principais.

---

## 1. Dashboard, Relatórios por Período e Exportação CSV

### Serviço de Relatórios (`backend/src/services/reportService.js`)
- **Filtro de período (`resolvePeriodRange`)**:
  - Presets suportados: `today`, `7d`, `30d`, `90d` e `all`.
  - Intervalo customizado: `from` e `to` (`YYYY-MM-DD` ou ISO-8601), alinhado ao fuso operacional `America/Sao_Paulo` (`-03:00`), validando cronologia (`from <= to`) e janela máxima de 366 dias (`INVALID_PERIOD`, HTTP 400).
- **Dashboard (`GET /api/v1/admin/dashboard`)**:
  - Mantém compatibilidade integral (`ordersByStatus`, `revenue`, `lowStockCount`, `promoFoundCount`, `pendingSuggestionsCount`) e adiciona `averageTicket`, `paidRevenue`, `cancelledOrdersCount`, `webhookAlertsCount` (via `countWebhookFailureAlerts` leve por contagem) e `period`.
  - Filtro opcional por `?preset=&from=&to=` (padrão `all`).
- **Relatórios dedicados (`ROLE_GROUPS.MANAGEMENT`)**:
  - `GET /api/v1/admin/reports/sales`: resumo de faturamento, pedidos válidos/concluídos/cancelados, taxa de cancelamento, receita paga, ticket médio, distribuição por status, canal (`DOCIE`, `IFOOD`, `QUERO_DELIVERY`), meio de pagamento e série diária.
  - `GET /api/v1/admin/reports/products`: unidades vendidas, pedidos, receita bruta, preço médio unitário, custo estimado da receita (`menu_item_ingredients` + `stock_items`) e margem estimada por item.
  - `GET /api/v1/admin/reports/stock`: posição atual por insumo, flags `isLowStock` / `isOutOfStock`, valor estimado em estoque, resumo de movimentações (`IN`, `OUT`, `LOSS`, `ADJUSTMENT`, `ORDER_DEDUCTION`, `ORDER_RETURN`) e últimas 50 movimentações do período.
- **Exportação CSV (`GET /api/v1/admin/reports/export?type=sales|products|stock`)**:
  - Escaping RFC-4180 com BOM UTF-8 (`\uFEFF`) e limite de 10.000 linhas em vendas para previsibilidade de memória.
  - Neutralização contra *CSV formula injection* (células iniciadas por `=`, `+`, `-`, `@`, `\t`, `\r`, inclusive precedidas por espaços em branco, recebem prefixo `'`).
  - **Proteção de dados (LGPD)**: nenhuma coluna de telefone, e-mail, documento ou endereço do cliente é exportada nos CSVs.
  - Cabeçalhos defensivos: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` e `Content-Disposition` exposto em CORS.

### Painel Frontend (`frontend/src/components/admin/ReportsTab.jsx` & `frontend/src/pages/AdminPage.jsx`)
- KPI **Ticket médio** adicionado à grade superior do painel administrativo.
- Nova aba **Relatórios** acessível para `OWNER`, `ADMIN` e `MANAGER` com:
  - Barra de seleção rápida de período + datas `De` / `Até` + botões de download `Vendas CSV`, `Produtos CSV` e `Estoque CSV`.
  - KPIs de vendas no período, evolução diária em barras e quebra por canal e meio de pagamento.
  - Tabelas/cards responsivos (`ResponsiveDataView`) para desempenho de produtos e inventário de estoque.
  - Card exclusivo de **Observabilidade, latência e alertas de webhook** para administradores (`OWNER` / `ADMIN`).

---

## 2. Observabilidade, Métricas HTTP, Webhooks e Health Checks

### Logs Estruturados e Coletor de Métricas (`backend/src/middleware/observabilityMiddleware.js`)
- Propagação/geração de `X-Request-Id` validado em todas as requisições e respostas.
- Redação recursiva de credenciais e PII (`password`, `token`, `secret`, `customer_phone`, `customer_email`, `address_*`, chaves de API).
- `createMetricsCollector`: buffer circular em memória com janela limitada (`maxSamples = 500`, `maxRecentErrors = 20`, `maxRoutes = 50`, `maxTenants = 100`), particionado por `tenantId` para evitar exposição cross-tenant de rotas, volumes e `recentErrors`:
  - Contadores por faixa HTTP (`2xx`, `3xx`, `4xx`, `5xx`), taxa de erro 5xx (`errorRatePercent`).
  - Latência `avg`, `p50`, `p95`, `p99` e `max` em milissegundos.
  - Agregação normalizada por rota (`:id`, `:orderCode`) e lista sanitizada dos últimos erros 5xx.

### Alertas Consolidados e Painel Admin (`GET /api/v1/admin/observability` — `ADMIN_ONLY`)
- Combina telemetria HTTP em memória (`metricsCollector.snapshot()`), métricas de cota/circuito das integrações externas (`getExternalIntegrationMetrics`) e `getWebhookFailureAlerts` estritamente isolado por `tenant_id`:
  1. `payment_webhook_events` com status `FAILED` ou `REJECTED` na janela (padrão 24h, máx. 168h).
  2. `channel_integrations` do tenant com `last_error` preenchido.
  3. `external_integration_logs` com status `FAILED`, `CIRCUIT_OPEN` ou `QUOTA_BLOCKED`.
- Mensagens de erro passam por sanitização para evitar vazamento de tokens.

### Health Checks (`backend/src/routes/publicRoutes.js`)
- `GET /api/v1/health`: probe com `SELECT 1` mantendo resposta JSON retrocompatível `{ ok, database }`.
- `GET /api/v1/health/live`: liveness sem dependência de banco (`{ ok: true, status: 'alive', uptimeSeconds, timestamp }`).
- `GET /api/v1/health/ready`: readiness detalhado com latência medida do PostgreSQL (`dbLatencyMs`) e status `503` degradado sem expor stack trace ou strings de conexão.

---

## 3. Procedimento de Backup e Restauração PostgreSQL

### Scripts Criados
- `scripts/backup-db.sh` (`pnpm db:backup`):
  - Gera dump customizado compactado (`pg_dump --format=custom --no-owner --no-acl`).
  - Calcula e persiste arquivo de integridade `.sha256`.
  - Valida o catálogo do dump gerado via `pg_restore --list`.
  - Remove backups locais mais antigos que `--retention-days` (padrão `14` dias).
  - Nunca registra `DATABASE_URL` ou credenciais no terminal.
- `scripts/restore-db.sh` (`pnpm db:restore`):
  - Verifica existência do `.dump`, valida o checksum `.sha256` (falha imediatamente se houver divergência) e testa o catálogo via `pg_restore --list`.
  - Suporta `--dry-run` para validação periódica sem alterar o banco.
  - Exige `--confirm` explícito para executar `pg_restore --clean --if-exists --no-owner --no-acl --single-transaction`.

### Runbook Operacional (Backup, Restore Drill e Rollback)
1. **Gerar backup diário ou pré-deploy:**
   ```bash
   DATABASE_URL="postgresql://..." pnpm db:backup -- --output-dir ./backups --retention-days 14
   ```
2. **Validar integridade sem impacto (`dry-run`):**
   ```bash
   pnpm db:restore -- ./backups/docie_YYYYMMDDTHHMMSSZ.dump --dry-run
   ```
3. **Executar restauração em banco alvo/staging (ou rollback emergencial):**
   ```bash
   DATABASE_URL="postgresql://..." pnpm db:restore -- ./backups/docie_YYYYMMDDTHHMMSSZ.dump --confirm
   ```
4. **Pós-restauração:** executar `pnpm migrate` para garantir paridade de schema e validar `GET /api/v1/health/ready`.

> O diretório `backups/` está incluído no `.gitignore` para evitar versionamento acidental de dumps no repositório.

---

## 4. Qualidade, Suíte E2E das 10 Jornadas e Viewports

### Cobertura Automatizada
- `backend/tests/reporting-observability.test.js`: testes unitários de períodos, CSV RFC-4180 + formula injection, coletor de métricas (`p50/p95/p99`) e health checks (`200`/`503`).
- `backend/tests/e2e-full-journey.pg.test.js`: teste E2E real com PostgreSQL + servidor HTTP + mock sandbox Mercado Pago cobrindo todas as 10 jornadas:
  1. Login administrativo (`/auth/login` + `/auth/me`).
  2. Cadastro de insumo/receita e publicação de produto (`/admin/stock`, `/admin/menu`, vitrine `/menu`).
  3. Compra do cliente com `Idempotency-Key` e rastreio (`/orders`, `/orders/track/:code`).
  4. Criação de sessão de pagamento sandbox Checkout Pro (`/orders/:code/payment-session`).
  5. Rejeição de webhook inválido (`401`) e confirmação por webhook assinado HMAC (`APROVADO`).
  6. Pedido visível na fila operacional (`/admin/orders`).
  7. Atualização completa de status (`PENDENTE -> CONFIRMADO -> EM_PREPARO -> SAIU_ENTREGA -> ENTREGUE`) e histórico.
  8. Baixa automática de estoque por receita (`ORDER_DEDUCTION`).
  9. Cancelamento com estorno automático de estoque (`ORDER_RETURN`) e estorno financeiro no gateway (`ESTORNADO`).
  10. Isolamento estrito de tenant em pedidos, estoque, relatórios, exportação CSV e alertas de webhook.

### Resumo das Validações Executadas
- `DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm migrate` (2× consecutivas): sucesso idempotente.
- `DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm test`: **45/45 testes aprovados**, 0 falhas, 0 ignorados.
- `pnpm test` (offline): **40 aprovados**, 0 falhas (5 suites PG ignoradas sem `DATABASE_URL` local).
- `pnpm --filter ./frontend typecheck && pnpm build`: TypeScript e Vite build concluídos sem erros.
- `scripts/backup-db.sh` + `scripts/restore-db.sh --dry-run`: dump validado com checksum SHA-256 (`307` entradas no catálogo via `pg_restore --list`).
- **Browser E2E (Desktop `1280×800` e Mobile `390×844`)**: checkout de retirada, rastreio, login admin, fila operacional, troca de filtro na aba Relatórios, layout em cards no mobile e correção de quebra de linha do cabeçalho mobile em `frontend/src/index.css` com zero erros de console e zero overflow horizontal.
