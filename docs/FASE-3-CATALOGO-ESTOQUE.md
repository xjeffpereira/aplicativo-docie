# Fase 3 — Catálogo, Custos e Estoque (Prompt 5)

## Resumo da Entrega

Evolução dos módulos de catálogo, ficha técnica, cálculo decimal de custos/margens e auditoria transacional de estoque com suporte completo a `tenant_id`.

### 1. Schema PostgreSQL (`backend/src/db/schema.sql`)
- **`menu_categories`**: categorias por `tenant_id` (`name`, `slug`, `description`, `sort_order`, `active`), com backfill idempotente a partir das categorias existentes em `menu_items` e coluna `menu_items.category_id`.
- **`menu_option_groups` e `menu_option_items`**: adicionais e grupos de opções configuráveis por produto (`required`, `min_select`, `max_select`, `price_delta NUMERIC(12,2)`).
- **`stock_items`**: adicionados `allow_negative_stock` (`FALSE` por padrão), `active` (`TRUE`) e `archived_at`.
- **`stock_movements`**: expandido para `IN`, `OUT`, `LOSS`, `ADJUSTMENT`, `ORDER_DEDUCTION`, `ORDER_RETURN`, com auditoria completa (`origin`, `actor_user_id`, `actor_name`, `balance_before`, `balance_after`) e FK alterada para `ON DELETE RESTRICT` para impedir exclusão do histórico.

### 2. Aritmética Decimal Exata (`backend/src/utils/decimal.js`)
- Cálculos monetários, de custo por receita e margem alvo executados via `BigInt` em escala fixa com arredondamento *half-up* (sem `FLOAT` IEEE-754).
- Integrado em `couponService.js`, `pricingSuggestionService.js`, `catalogService.js`, `stockService.js` e `orderService.js`.

### 3. Serviços e Endpoints Multi-Tenant
- **`backend/src/services/stockService.js`**:
  - Controle transacional com `SELECT ... FOR UPDATE` impedindo saldo negativo (`409 INSUFFICIENT_STOCK`) quando `allow_negative_stock = FALSE`.
  - Registro obrigatório de origem, responsável (`actor_user_id`, `actor_name`), saldo antes/depois, data e motivo (obrigatório em `LOSS` e `ADJUSTMENT`).
  - Arquivamento lógico em `DELETE /api/admin/stock/:id` quando há histórico de movimentações.
  - Endpoints: `GET /admin/stock/alerts`, `GET /admin/stock/movements`, `GET /admin/stock/:id/movements`.
- **`backend/src/services/catalogService.js`**:
  - CRUD de categorias (`GET /categories`, `GET/POST/PUT/DELETE /admin/categories`).
  - Gestão de publicação (`PATCH /admin/menu/:id/availability`), adicionais/grupos de opções (`PUT /admin/menu/:id/option-groups` e retorno em `GET /menu` e `GET /admin/menu`) e enriquecimento de custo por ingrediente (`line_cost`, `calculatedCost`, `currentMarginPct`, `suggestedPrice`).

### 4. Frontend Administrativo
- **`frontend/src/api/client.js`**: métodos para categorias, disponibilidade, grupos de opções, alertas de estoque baixo e histórico de movimentações.
- **`frontend/src/components/admin/StockTab.jsx`**: banner de alertas de estoque baixo, seletor padronizado de unidade, controle de `allowNegativeStock`, modal de movimentação com Entrada/Saída/Perda/Ajuste + motivo obrigatório e visualização do histórico auditado via `ResponsiveDataView`.
- **`frontend/src/components/admin/MenuTab.jsx`**: painel de CRUD de categorias, cálculo individual de custo por ingrediente na ficha técnica e construtor de adicionais/grupos de opções no formulário do produto.

### 5. Testes Automatizados e Correções Pós-Review
- **Correções pós-review aplicadas**:
  - `orderService.js` + `channelSyncService.js`: baixa de pedidos diretos bloqueia saldo negativo (`409 INSUFFICIENT_STOCK`) respeitando `allow_negative_stock`, preservando `stock_conflict` apenas para ingestão de pedidos externos de marketplace.
  - `schema.sql`, `stockService.js` e `adminRoutes.js`: índice único parcial `idx_stock_items_tenant_active_sku` (permite reutilizar SKU após arquivamento), bloqueio de edição/vínculo de insumos arquivados, propagação de `recalculateStockImpact` em `PUT /admin/stock/:id`, validação de `:id` positivo e restrição de origens manuais.
  - `decimal.js`, `couponService.js`, `pricingSuggestionService.js`: percentuais decimais via `BigInt`, trava de overflow `NUMERIC(12,2)` e remoção de query N+1 em `generateAllMarginSuggestions`.
  - `MenuTab.jsx`: exibição de `line_cost` por ingrediente, contagem de grupos de adicionais e ajuste automático de `minSelect >= 1` quando marcado como obrigatório.
- `backend/tests/catalog-stock.test.js`: testes unitários de precisão decimal, validações de estoque/unidades/perdas/origens e normalização de categorias/opções.
- `backend/tests/stock-concurrency.pg.test.js`: teste de integração contra PostgreSQL real validando concorrência com `FOR UPDATE`, bloqueio de saldo negativo em movimentações e pedidos, auditoria `LOSS`/`ADJUSTMENT`, proteção `ON DELETE RESTRICT` / arquivamento lógico, reutilização de SKU, categorias case-insensitive, adicionais, sugestões decimais e isolamento multi-tenant.
