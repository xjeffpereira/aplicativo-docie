# Fase 6 — Integrações Gratuitas e Notificações (Prompt 8)

Documento técnico da camada de integrações externas com adaptadores substituíveis, proteção contra falhas em cascata, cache multi-nível, controle de cotas e proteção de dados pessoais (LGPD).

---

## 1. Arquitetura e Políticas de Resiliência (`integrationCore.js`)

- **Núcleo comum (`backend/src/services/integrations/integrationCore.js`)**:
  - **Timeout e retry limitado (`fetchWithPolicy`)**: timeouts dedicados por serviço (`EXTERNAL_HTTP_TIMEOUT_MS`, padrão 4500 ms), novas tentativas limitadas (`EXTERNAL_HTTP_MAX_RETRIES`, padrão 1, máx. 3) apenas em falhas transitórias de rede/timeout ou HTTP `429/502/503/504`.
  - **Circuit breaker por provedor**: abre circuito por `30s` após `5` falhas transitórias consecutivas (`CIRCUIT_OPEN`), devolvendo fallback manual imediato sem travar pedidos ou cadastros; no estado `HALF_OPEN`, permite apenas 1 sonda por vez (`halfOpenProbeInFlight`) evitando *thundering herd*.
  - **Cache multi-nível**: cache em memória LRU (máx. 500 entradas) respaldado pela tabela PostgreSQL `integration_cache` com expiração por TTL e limpeza oportunista de entradas expiradas.
  - **Logs e métricas (`external_integration_logs`)**: registra latência, cache hit rate, fallbacks, falhas e consumo por tenant sem armazenar segredos ou dados pessoais completos (`maskEmailForLog`, `maskCepForLog`, `sanitizeIntegrationMeta`); a cota exibida em `/admin/integrations/external` reflete apenas o volume do próprio tenant + flag booleano `accountQuotaReached`.

---

## 2. Adaptadores Implementados

### 2.1 Consulta de CEP — ViaCEP (`postalCodeProvider.js`)
- Endpoint público: `GET /api/v1/lookup/cep/:cep` com rate limit (`cepLookup`, padrão 30 req/min/IP).
- Valida estritamente 8 dígitos numéricos antes de qualquer chamada externa (`400 INVALID_CEP`).
- Consulta sob demanda (nunca em lotes/varredura automática, respeitando a política oficial contra bloqueio por uso massivo).
- Cache de **7 dias** para CEPs encontrados e **1 hora** para `{"erro": true}`.
- Cruza o bairro retornado com `service_areas` ativas do tenant exigindo igualdade exata normalizada de bairro e compatibilidade de cidade para pré-selecionar a área de entrega no checkout, mantendo fallback manual completo em caso de CEP não encontrado ou indisponibilidade.

### 2.2 Municípios e UFs — IBGE Localidades (`ibgeLocationProvider.js`)
- Estados (`GET /api/v1/locations/states`) servidos por lista estática `BRAZIL_STATES` (27 UFs, zero chamada externa).
- Municípios (`GET /api/v1/locations/states/:uf/municipalities`) consultam `servicodados.ibge.gov.br` com cache de **30 dias** e fallback para digitação manual no cadastro de áreas de atendimento (`ServiceAreasTab.jsx`).

### 2.3 E-mail Transacional — Resend (`emailProvider.js`)
- Condicionado à configuração de `RESEND_API_KEY` e `EMAIL_FROM` exclusivamente no backend.
- Quando não configurado, retorna `SKIPPED_UNCONFIGURED` silenciosamente sem interromper pedidos.
- Envia `POST https://api.resend.com/emails` de modo assíncrono não blocante (`dispatchOrderLifecycleEmail`) fora das transações de banco e sem prender a resposta HTTP de pedidos ou webhooks, com `Idempotency-Key` determinístico nos eventos `ORDER_CREATED`, `PAYMENT_APPROVED` e `ORDER_STATUS_UPDATED` (sem retry quando ausente `Idempotency-Key`).
- Controle preventivo das cotas do plano gratuito observado (`100` e-mails/dia UTC e `3.000`/mês via `RESEND_DAILY_QUOTA_LIMIT` / `RESEND_MONTHLY_QUOTA_LIMIT`, registrando `QUOTA_BLOCKED` se atingidas).
- `customer_email` e `address_zip` são persistidos em `orders` com mascaramento em logs e **nunca** expostos na rota pública de rastreamento (`GET /api/v1/orders/track/:orderCode`).

### 2.4 Upload de Imagens — Comparativo e Escolha (`imageStorageProvider.js`)

| Critério | `LOCAL_PG` (Padrão) | `CLOUDINARY` (Opcional) | Cloudflare R2 / S3 (Alternativa Escala) |
| :--- | :--- | :--- | :--- |
| **Cota gratuita observada** | Inclusa no PostgreSQL já utilizado | 25 créditos/mês (1 crédito = 1.000 transformações OU 1 GB storage OU 1 GB banda) | 10 GB/mês no R2 com tarifa de egresso zero |
| **Autenticação** | Interna (JWT Admin) | Upload assinado SHA-1 no backend (`CLOUDINARY_API_SECRET`) | SigV4 / presigned URL |
| **Fallback automático** | — | Cai para `LOCAL_PG` quando `IMAGE_STORAGE_FALLBACK_LOCAL=true` | Requer pipeline de transformação externo |

- Mantido `LOCAL_PG` como padrão operacional sem custo extra e adicionado adaptador `CLOUDINARY` assinado no backend com validação de *magic bytes* binários (PNG/JPEG/GIF/WebP), sanitização de pasta (`cloudinaryFolder`) e fallback transparente para `LOCAL_PG`.

### 2.5 Mapas e Geocodificação (Decisão de Escopo)
- **Desativados intencionalmente** no estágio atual: conforme requisitos do plano, o sistema **não** utiliza autocomplete no Nominatim, **não** faz geocodificação em massa e **não** depende de servidores públicos de tiles do OpenStreetMap sem SLA. A precificação e previsão de entrega continuam determinísticas por `service_areas` + ViaCEP + IBGE.

---

## 3. Termos, Limites e Variáveis de Ambiente

Antes de ativar qualquer integração em produção, a equipe deve confirmar limites e termos vigentes nos portais oficiais:
- **ViaCEP** (`viacep.com.br`): gratuito para preenchimento sob demanda em tempo real; varredura/validação em massa causa bloqueio automático de IP.
- **IBGE APIs** (`servicodados.ibge.gov.br`): dados públicos estáveis, cacheados por 30 dias.
- **Resend** (`resend.com/pricing`): plano gratuito de 100/dia (janela UTC) e 3.000/mês; requer domínio verificado (`EMAIL_FROM`) em produção.
- **Cloudinary** (`cloudinary.com`): plano gratuito de 25 créditos mensais compartilhados entre transformações, armazenamento e largura de banda.

Variáveis documentadas em `.env.example` e validadas em `backend/src/config/env.js`:
`POSTAL_CODE_PROVIDER`, `LOCATION_PROVIDER`, `RATE_LIMIT_CEP_MAX`, `EXTERNAL_HTTP_TIMEOUT_MS`, `EXTERNAL_HTTP_MAX_RETRIES`, `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `RESEND_DAILY_QUOTA_LIMIT`, `RESEND_MONTHLY_QUOTA_LIMIT`, `IMAGE_STORAGE_PROVIDER`, `IMAGE_STORAGE_FALLBACK_LOCAL`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `CLOUDINARY_FOLDER`.

---

## 4. Painel Administrativo e Rotas

- **`GET /api/v1/lookup/cep/:cep`**, **`GET /api/v1/locations/states`**, **`GET /api/v1/locations/states/:uf/municipalities`** (públicas com rate limit).
- **`GET /api/v1/admin/integrations/external`** e **`POST /api/v1/admin/integrations/external/test-email`** (`ADMIN_ONLY`), consumidas por `frontend/src/components/admin/IntegrationsTab.jsx`.
- Checkout com CEP sob demanda e e-mail opcional em `frontend/src/pages/StorefrontPage.jsx` e sugestões de municípios IBGE em `frontend/src/components/admin/ServiceAreasTab.jsx`.

---

## 5. Validações Executadas

- **Migrações PostgreSQL idempotentes (2× seguidas)**:
  - `DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm migrate && DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm migrate` — ambas concluídas com código `0`.
- **Suíte completa com PostgreSQL (`backend/tests/*.test.js`)**:
  - `DATABASE_URL=postgresql://docie:docie123@localhost:5433/docie_db pnpm test` — **40/40 testes aprovados** (0 falhas, 0 pulados), incluindo `tests/external-integrations.test.js` e `tests/external-integrations.pg.test.js`.
- **Suíte offline (`pnpm test`)**:
  - **36 aprovados**, 0 falhas e 4 testes de integração PostgreSQL pulados por ausência de `TEST_DATABASE_URL` / `DATABASE_URL` local.
- **Frontend (`pnpm --filter ./frontend typecheck && pnpm build`)**:
  - `tsc --noEmit` e `vite build` concluídos com sucesso (62 módulos transformados, código `0`).
