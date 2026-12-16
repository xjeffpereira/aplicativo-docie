# Dociê Web --- Especificação Técnica e Plano de Execução

**Versão:** 1.0\
**Data:** 16/12/2026\
**Produto:** Dociê --- plataforma web de gestão comercial, pedidos e
vendas\
**Repositório de referência:**
https://github.com/xjeffpereira/aplicativo-docie\
**Público-alvo inicial:** um estabelecimento, com arquitetura preparada
para expansão SaaS multiestabelecimento.

------------------------------------------------------------------------

## 1. Visão do produto

O Dociê será uma plataforma web responsiva e mobile-first para
administrar a operação de um estabelecimento de alimentação e oferecer
uma experiência de compra digital aos clientes.

Não será desenvolvido aplicativo nativo neste ciclo. A mesma aplicação
web deverá funcionar em desktop, tablet e celular, com navegação e
componentes adaptados ao contexto de uso. A instalação como PWA poderá
ser adicionada quando houver benefício comprovado, sem criar uma segunda
aplicação.

### 1.1 Objetivos

1.  Consolidar gestão de produtos, categorias, ficha técnica, custos e
    estoque.
2.  Centralizar pedidos originados pelo cardápio digital e pela operação
    administrativa.
3.  Oferecer cardápio público, carrinho, checkout e acompanhamento do
    pedido.
4.  Integrar pagamentos por gateway, inicialmente PIX e cartão conforme
    disponibilidade do provedor.
5.  Reduzir tarefas manuais por meio de automações e integrações
    externas.
6.  Melhorar a experiência mobile sem duplicar o código em um aplicativo
    nativo.
7.  Começar com um estabelecimento, mas evitar decisões que impeçam uma
    futura operação SaaS.

### 1.2 Princípios

-   Preservar funcionalidades existentes que estejam corretas e cobertas
    por testes.
-   Não reescrever o sistema inteiro sem evidência técnica.
-   Backend como fonte da verdade para preços, estoque, descontos, frete
    e pagamentos.
-   Integrações externas encapsuladas em adaptadores substituíveis.
-   Segurança por padrão: menor privilégio, validação no servidor e
    segredos fora do frontend.
-   Entregas pequenas, testáveis e reversíveis.
-   Não assumir que um serviço gratuito tem SLA, disponibilidade ou uso
    comercial irrestrito.

------------------------------------------------------------------------

## 2. Premissas da auditoria existente

A revisão estática anterior identificou a seguinte base:

  -----------------------------------------------------------------------
  Camada                              Tecnologia identificada
  ----------------------------------- -----------------------------------
  Frontend                            React 19 + JavaScript

  Build                               Vite 6

  Backend                             Node.js + Express 4

  Banco                               PostgreSQL

  Acesso ao banco                     `pg`

  Testes                              Node.js Test Runner

  Infraestrutura                      Docker, Render, Neon e Cloudflare
                                      presentes no repositório

  Mobile nativo                       Não identificado
  -----------------------------------------------------------------------

Também foram identificadas funcionalidades já existentes ou descritas no
projeto: pedidos com transações, movimentação de estoque, ficha técnica
e custos, sugestão de precificação, cupons, regras de frete, PIX,
adaptadores para canais de delivery e sincronização de disponibilidade.

**Limite da auditoria:** os apontamentos anteriores foram feitos por
leitura estática de arquivos. O projeto não foi clonado e executado
nesta etapa, e não há confirmação de que testes, build ou deploy estejam
passando no estado atual. A primeira etapa deste plano deve reproduzir o
ambiente e validar o estado real antes de alterar código.

------------------------------------------------------------------------

## 3. Escopo funcional

### 3.1 Perfis e permissões

  -----------------------------------------------------------------------
  Perfil                              Responsabilidades
  ----------------------------------- -----------------------------------
  Proprietário/Administrador          Configurações, usuários, catálogo,
                                      financeiro, relatórios e
                                      integrações

  Gerente                             Operação, pedidos, produtos,
                                      estoque e relatórios autorizados

  Operador                            Fila de pedidos, produção,
                                      atualização de status e consulta
                                      operacional

  Cliente                             Consulta cardápio, carrinho,
                                      checkout e acompanhamento dos
                                      próprios pedidos
  -----------------------------------------------------------------------

As permissões devem ser aplicadas no backend. Ocultar botões no frontend
não constitui controle de acesso.

### 3.2 Painel administrativo

-   Dashboard com vendas, pedidos, ticket médio e produtos mais
    vendidos.
-   Gestão de produtos, categorias, complementos e disponibilidade.
-   Gestão de ficha técnica, ingredientes, unidades e custos.
-   Gestão de estoque, entradas, saídas, perdas e ajustes.
-   Regras de preço, margem e sugestão de preço de venda.
-   Gestão de pedidos e histórico de status.
-   Cupons, descontos, taxas e regras de entrega.
-   Gestão de usuários e permissões.
-   Configurações do estabelecimento, horários e canais de atendimento.
-   Relatórios com filtros por período e exportação CSV.
-   Central de integrações e estado das conexões.

### 3.3 Experiência do cliente

-   Página pública do estabelecimento.
-   Cardápio por categoria, busca e filtros simples.
-   Detalhes do produto, adicionais e observações.
-   Carrinho persistente durante a sessão.
-   Identificação do cliente e endereço de entrega/retirada.
-   Cálculo de subtotal, descontos, taxa e total exclusivamente no
    backend.
-   Checkout com opções habilitadas pelo estabelecimento.
-   Redirecionamento ou componente seguro do gateway.
-   Página de confirmação e acompanhamento do pedido.
-   Consulta de pedidos anteriores mediante autenticação ou mecanismo
    seguro de acesso.

### 3.4 Operação

-   Painel de pedidos em colunas ou filas por status.
-   Atualização de status com histórico.
-   Visão otimizada para tablet e celular.
-   Alertas visuais e sonoros opcionais, respeitando preferências do
    navegador.
-   Atualização em tempo real por SSE ou WebSocket, após validar
    necessidade e custo.
-   Impressão de pedido como melhoria posterior, sem bloquear o MVP.

### 3.5 Fora do primeiro MVP

-   Aplicativo Android/iOS nativo.
-   Marketplace com múltiplos estabelecimentos e descoberta pública.
-   Programa avançado de fidelidade e pontos.
-   Integrações simultâneas com muitos marketplaces.
-   Roteirização avançada de entregadores.
-   Inteligência artificial para previsão de demanda.
-   ERP/fiscal completo.
-   Multi-moeda e internacionalização.

------------------------------------------------------------------------

## 4. Arquitetura proposta

### 4.1 Diretriz

Manter um monólito modular inicialmente. Não introduzir microsserviços,
filas distribuídas ou infraestrutura complexa antes de existir volume ou
necessidade operacional que justifique.

``` text
Navegador (desktop / tablet / celular)
          |
          v
React + Vite (TypeScript gradual)
          |
          v
API REST — Node.js + Express
          |
    +-----+---------------------+
    |                           |
    v                           v
PostgreSQL                 Adaptadores externos
                              |
               +--------------+--------------+
               |              |              |
             Gateway        E-mail       CEP / Mapas
```

### 4.2 Frontend

-   React 19 e Vite, preservando a base existente.
-   Migrar JavaScript para TypeScript gradualmente, módulo por módulo.
-   React Router para rotas explícitas, caso a auditoria confirme
    ausência ou inadequação de solução equivalente.
-   TanStack Query para cache e sincronização de dados remotos.
-   React Hook Form + Zod para formulários e validação compartilhada
    quando adequado.
-   Biblioteca de componentes acessíveis, escolhida após inventário do
    CSS e dependências atuais.
-   CSS responsivo com tokens de design e abordagem mobile-first.
-   Recharts ou alternativa já presente para gráficos.
-   PWA somente após estabilizar fluxo de autenticação, cache e
    atualizações.

### 4.3 Backend

-   Manter Node.js + Express.
-   Preservar `pg` e SQL explícito enquanto forem adequados.
-   Organizar por módulos de domínio: auth, users, catalog, inventory,
    orders, pricing, delivery, coupons, payments, reports e
    integrations.
-   Separar rotas, controllers, services, repositories e schemas de
    validação sem criar camadas artificiais.
-   Zod para validação de entrada.
-   Centralizar tratamento de erros e logs.
-   Versionar endpoints em `/api/v1`.
-   Documentar API com OpenAPI.
-   Migrar para TypeScript gradualmente, começando por módulos novos ou
    refatorados.

### 4.4 Banco de dados

-   PostgreSQL como fonte de verdade.
-   Migrações versionadas e reproduzíveis.
-   Chaves estrangeiras, índices e restrições para integridade.
-   Valores monetários em `NUMERIC`, nunca `FLOAT`.
-   Datas armazenadas em UTC e exibidas no fuso configurado.
-   Transações para criação de pedidos, reserva/baixa de estoque e
    confirmação de pagamento.
-   Não apagar registros financeiros ou históricos: preferir
    cancelamento e trilha de auditoria.

### 4.5 Multiestabelecimento futuro

Embora a primeira implantação seja de uma loja, o modelo deve prever
`tenant_id` nas entidades pertencentes ao estabelecimento.

Regras: - Criar entidade `tenants` e associar usuários por uma tabela de
associação, se a estrutura de usuários atual permitir. - Não confiar em
`tenant_id` enviado pelo navegador: resolver o contexto a partir da
sessão/token e das permissões do usuário. - Todas as consultas de dados
de negócio devem aplicar escopo do estabelecimento. - Índices compostos
devem considerar `tenant_id`. - Restrições únicas devem ser avaliadas
por estabelecimento, por exemplo `(tenant_id, sku)`. - Testes devem
provar que um usuário de um tenant não lê nem altera dados de outro. -
Não implementar cobrança SaaS, planos ou provisionamento multi-tenant
completo no MVP. - Se a aplicação permanecer efetivamente single-tenant
por um período, usar um tenant inicial configurado e documentado.

### 4.6 Estrutura de diretórios sugerida

A estrutura abaixo é um destino lógico, não uma instrução para mover
tudo de uma vez. Adaptar ao layout real após a auditoria.

``` text
/
├── frontend/
│   └── src/
│       ├── app/
│       ├── components/
│       ├── features/
│       │   ├── auth/
│       │   ├── catalog/
│       │   ├── cart/
│       │   ├── checkout/
│       │   ├── orders/
│       │   ├── inventory/
│       │   ├── pricing/
│       │   ├── reports/
│       │   └── settings/
│       ├── hooks/
│       ├── lib/
│       └── styles/
├── backend/
│   └── src/
│       ├── config/
│       ├── middleware/
│       ├── modules/
│       ├── integrations/
│       ├── db/
│       ├── jobs/
│       └── shared/
├── docs/
│   ├── architecture/
│   ├── api/
│   ├── decisions/
│   └── runbooks/
├── scripts/
└── docker-compose.yml
```

------------------------------------------------------------------------

## 5. Domínios e modelo de dados

O modelo final deve ser derivado do schema real. Não criar tabelas
duplicadas antes de mapear as existentes.

Entidades conceituais esperadas:

  -----------------------------------------------------------------------
  Domínio                             Entidades
  ----------------------------------- -----------------------------------
  Organização                         tenants, tenant_settings

  Acesso                              users, roles, permissions,
                                      user_tenants, sessions

  Catálogo                            categories, products,
                                      product_options,
                                      product_option_groups

  Custos                              ingredients, recipes, recipe_items,
                                      cost_history

  Estoque                             stock_items, stock_movements,
                                      stock_balances

  Clientes                            customers, customer_addresses

  Pedidos                             orders, order_items,
                                      order_status_history

  Pagamento                           payment_attempts, payments,
                                      refunds, webhook_events

  Entrega                             delivery_zones, delivery_fees,
                                      delivery_quotes

  Promoção                            coupons, coupon_redemptions

  Auditoria                           audit_logs

  Integrações                         integration_configs,
                                      integration_events
  -----------------------------------------------------------------------

### 5.1 Regras essenciais

-   Pedido deve guardar snapshot de nome, descrição relevante, preço
    unitário, adicionais, quantidade e descontos no momento da compra.
-   Alterações futuras no produto não podem alterar pedidos antigos.
-   O total do pedido deve ser recalculado no backend.
-   Estoque deve possuir histórico imutável de movimentações.
-   A baixa de estoque deve ser transacional e protegida contra
    concorrência.
-   Cancelamentos devem gerar movimentos compensatórios, conforme
    política de negócio.
-   Cupom deve ser validado no servidor, incluindo validade, limite,
    elegibilidade e uso.
-   A aplicação deve impedir que o mesmo webhook ou evento de pagamento
    seja processado duas vezes.

------------------------------------------------------------------------

## 6. API REST proposta

Todos os endpoints devem usar `/api/v1`, validação de payload e
respostas de erro padronizadas.

### 6.1 Autenticação e usuários

``` text
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
POST   /api/v1/auth/refresh
GET    /api/v1/auth/me
POST   /api/v1/auth/forgot-password
POST   /api/v1/auth/reset-password

GET    /api/v1/users
POST   /api/v1/users
GET    /api/v1/users/:id
PATCH  /api/v1/users/:id
```

### 6.2 Catálogo público e administrativo

``` text
GET    /api/v1/public/:slug/catalog
GET    /api/v1/public/:slug/products/:productId

GET    /api/v1/categories
POST   /api/v1/categories
PATCH  /api/v1/categories/:id
DELETE /api/v1/categories/:id

GET    /api/v1/products
POST   /api/v1/products
GET    /api/v1/products/:id
PATCH  /api/v1/products/:id
DELETE /api/v1/products/:id
```

### 6.3 Pedidos

``` text
POST   /api/v1/public/:slug/orders/quote
POST   /api/v1/public/:slug/orders
GET    /api/v1/orders
GET    /api/v1/orders/:id
PATCH  /api/v1/orders/:id/status
POST   /api/v1/orders/:id/cancel
GET    /api/v1/orders/:id/history
```

O endpoint `quote` calcula uma prévia de preço, entrega, descontos e
disponibilidade. A criação do pedido deve repetir as validações no
servidor; nunca confiar no total enviado pelo cliente.

### 6.4 Estoque e custos

``` text
GET    /api/v1/inventory
POST   /api/v1/inventory/movements
GET    /api/v1/inventory/movements
GET    /api/v1/recipes
POST   /api/v1/recipes
PATCH  /api/v1/recipes/:id
GET    /api/v1/pricing/suggestions
```

### 6.5 Pagamentos

``` text
POST   /api/v1/orders/:id/payment-session
GET    /api/v1/payments/:id
POST   /api/v1/webhooks/payments/:provider
POST   /api/v1/payments/:id/refund
```

O webhook deve validar autenticidade conforme documentação do gateway,
registrar o evento bruto com cuidado para não armazenar dados sensíveis,
aplicar idempotência e atualizar o pagamento e o pedido em uma
transação.

------------------------------------------------------------------------

## 7. Estratégia de integrações e APIs

O objetivo é minimizar custos, não maximizar a quantidade de
integrações. Cada integração deve ter justificativa, limite de uso,
alternativa e política de fallback.

### 7.1 Matriz inicial

  -------------------------------------------------------------------------
  Necessidade       Candidato         Estratégia        Observação
  ----------------- ----------------- ----------------- -------------------
  Pagamentos        Mercado Pago      Primeiro gateway  API sem mensalidade
                                      a avaliar         de acesso não
                                                        significa transação
                                                        sem tarifa

  CEP               ViaCEP            Consulta sob      Tratar
                                      demanda + cache   indisponibilidade e
                                                        CEP inexistente

  Dados de          IBGE              Cache local dos   Evitar consultar a
  municípios                          dados estáveis    cada abertura de
                                                        formulário

  E-mail            Resend            Plano gratuito    Limite gratuito
  transacional                        inicialmente      observado:
                                                        3.000/mês e
                                                        100/dia; confirmar
                                                        antes de produção

  Mapas             OpenStreetMap +   Mapa apenas       Serviço público de
                    Leaflet           quando necessário tiles sem SLA;
                                                        atribuição e
                                                        política
                                                        obrigatórias

  Geocodificação    Nominatim         Uso restrito,     Máximo absoluto de
                                      disparado pelo    1 req/s; não usar
                                      usuário           autocomplete no
                                                        endpoint público

  Imagens           Cloudinary ou     Comparar custo,   Não acoplar domínio
                    storage           tráfego e         ao fornecedor
                    compatível        transformação     

  Gráficos          Recharts          Biblioteca        Não é API externa
                                      frontend          

  Observabilidade   Sentry ou         Plano gratuito    Remover dados
                    alternativa       condicionado à    pessoais e tokens
                                      cota              dos eventos
  -------------------------------------------------------------------------

### 7.2 Pagamentos --- recomendação

Avaliar Mercado Pago como primeira integração por oferecer Checkout Pro
e Checkout Transparente, com suporte documentado a PIX e cartão no
Brasil.

**MVP recomendado:** começar pelo Checkout Pro para reduzir o escopo de
segurança e acelerar a entrega. O cliente é direcionado ao ambiente
seguro do provedor e retorna ao Dociê. Se a experiência exigir checkout
embutido, avaliar Checkout Transparente/Bricks em uma fase posterior.

Requisitos: 1. Criar conta de vendedor e aplicação de teste. 2. Usar
credenciais de teste em desenvolvimento. 3. Criar preferência/ordem
exclusivamente pelo backend. 4. Associar pagamento ao pedido por
referência interna não previsível. 5. Configurar URLs de retorno e
webhook. 6. Validar assinatura/autenticidade do webhook conforme a
versão da API adotada. 7. Tratar eventos duplicados e fora de ordem. 8.
Consultar o estado do pagamento no provedor quando necessário. 9. Nunca
marcar pedido como pago apenas porque o navegador retornou à página de
sucesso. 10. Não armazenar PAN, CVV ou dados completos do cartão. 11.
Registrar taxas e valor líquido quando disponibilizados pelo provedor.
12. Testar aprovação, recusa, expiração, cancelamento, reembolso e
indisponibilidade.

O gateway deverá ser encapsulado por uma interface interna, por exemplo
`PaymentProvider`, para permitir trocar de fornecedor futuramente.

### 7.3 Regras de uso de APIs gratuitas

-   Centralizar integrações no backend, salvo serviços que exijam acesso
    público pelo navegador.
-   Nunca publicar chaves secretas no bundle do Vite.
-   Implementar timeout, retry limitado com backoff e circuit breaker
    simples quando apropriado.
-   Cachear respostas estáveis.
-   Aplicar rate limit por IP, usuário e tenant conforme endpoint.
-   Monitorar consumo por integração.
-   Respeitar termos de uso, atribuição, licença e limites.
-   Ter fallback manual para funções não críticas.
-   Não depender de APIs gratuitas para confirmar pagamento, calcular
    preço final ou garantir consistência do estoque.

------------------------------------------------------------------------

## 8. Segurança, privacidade e LGPD

### 8.1 Autenticação e sessão

A auditoria anterior apontou uso de `localStorage` para token
administrativo. Revisar esse fluxo antes de produção.

Para web, preferir sessão com cookie `HttpOnly`, `Secure` e `SameSite`
adequado, com proteção CSRF quando aplicável. Se a arquitetura exigir
bearer token, documentar a decisão e reduzir exposição, duração e
escopo. Não armazenar refresh token em localStorage.

-   Hash de senha com algoritmo apropriado, como Argon2id ou bcrypt com
    custo configurado.
-   Política de senha e recuperação com token de uso único e expiração.
-   Rate limit em login e recuperação.
-   Revogação de sessões.
-   MFA para administradores como evolução recomendada.
-   RBAC validado no backend.

### 8.2 Segredos e configuração

-   Falhar ao iniciar em produção se `JWT_SECRET`, credenciais do banco
    ou credenciais de gateway estiverem ausentes ou inseguras.
-   Remover credenciais padrão de produção.
-   `.env.example` deve conter apenas placeholders.
-   Segredos devem ficar no gerenciador de variáveis do ambiente de
    hospedagem.
-   Rotacionar qualquer credencial que tenha sido versionada.
-   Não registrar tokens, senhas, dados de cartão ou payloads pessoais
    completos em logs.

### 8.3 Proteções da API

-   Helmet e política CORS com allowlist.
-   Rate limiting.
-   Validação de todos os parâmetros e payloads.
-   Consultas parametrizadas.
-   Limites de tamanho de request.
-   Proteção contra enumeração de IDs quando houver dados privados.
-   Autorização por recurso e tenant.
-   Auditoria de ações administrativas.
-   Dependências verificadas e atualizadas.

### 8.4 LGPD

-   Coletar apenas dados necessários.
-   Informar finalidade e política de privacidade.
-   Definir retenção e descarte.
-   Permitir correção e atendimento de solicitações de titulares.
-   Restringir acesso a dados pessoais.
-   Definir quais fornecedores recebem dados e em quais países.
-   Evitar enviar endereço, telefone e nome do cliente a serviços
    externos sem necessidade.
-   Não usar dados reais de clientes em ambiente de teste.

------------------------------------------------------------------------

## 9. UX/UI e responsividade

### 9.1 Diretrizes

-   Mobile-first: projetar primeiro para telas pequenas e ampliar para
    desktop.
-   Layout administrativo com navegação lateral em desktop e menu
    compacto em mobile.
-   Ações principais acessíveis com uma mão quando possível.
-   Tabelas devem ter alternativa em cards ou rolagem controlada.
-   Formulários com rótulos, mensagens de erro e estados de
    carregamento.
-   Contraste, foco visível, navegação por teclado e semântica.
-   Estados vazios, erro, carregamento e sucesso padronizados.
-   Evitar excesso de informação no dashboard.
-   Confirmar ações destrutivas e exibir feedback de operações.

### 9.2 Áreas visuais

1.  Área pública: cardápio, produto, carrinho e checkout.
2.  Área administrativa: dashboard, catálogo, estoque, custos,
    relatórios e configurações.
3.  Área operacional: pedidos, produção e atualização de status.

A identidade visual deve ser definida por tokens: cores, tipografia,
espaçamentos, bordas, sombras, elevação, breakpoints e estados de
interação. Antes de redesenhar, inventariar os componentes e CSS
existentes.

------------------------------------------------------------------------

## 10. Qualidade, testes e critérios de aceite

### 10.1 Pirâmide de testes

-   Unitários: regras de preço, cupons, estoque, permissões e transições
    de status.
-   Integração: rotas Express com PostgreSQL real e transações.
-   Contrato: schemas e respostas da API.
-   E2E: jornada do cliente e fluxos administrativos.
-   Segurança: autenticação, autorização, tenant isolation, rate limit e
    validação.
-   Responsividade: viewport mobile, tablet e desktop.
-   Acessibilidade: teclado, labels, foco, contraste e leitores de tela
    nos fluxos principais.

Ferramentas a avaliar: manter Node Test Runner no backend se já estiver
adequado; Playwright para E2E; Vitest para frontend caso a configuração
atual não ofereça uma alternativa consistente.

### 10.2 Jornadas críticas

1.  Administrador cria produto e o publica.
2.  Cliente monta carrinho e envia pedido.
3.  Backend recalcula total e taxa de entrega.
4.  Pagamento é iniciado no gateway.
5.  Webhook confirma pagamento uma única vez.
6.  Pedido aparece na fila operacional.
7.  Operador atualiza o status.
8.  Estoque é movimentado corretamente.
9.  Cancelamento e reembolso geram estados e movimentos consistentes.
10. Usuário de um tenant não acessa dados de outro.

### 10.3 Definition of Done

Uma história só está concluída quando: - Critérios de aceite
atendidos. - Validação no frontend e backend. - Permissões revisadas. -
Testes relevantes implementados e executados. - Sem erros críticos no
console ou logs. - Layout verificado em mobile e desktop quando houver
UI. - Documentação atualizada. - Migrações reproduzíveis, quando
aplicável. - Nenhum segredo ou dado sensível versionado. - Build e
testes do escopo passam. - Revisão de código concluída.

------------------------------------------------------------------------

## 11. Infraestrutura e operação

### 11.1 Ambientes

-   Local: Docker Compose com PostgreSQL.
-   Teste/preview: banco isolado e credenciais de sandbox.
-   Produção: banco gerenciado e aplicação com HTTPS, backups e
    monitoramento.

### 11.2 Requisitos operacionais

-   Health check de aplicação e banco.
-   Logs estruturados com request ID.
-   Backups automáticos e teste periódico de restauração.
-   Migrações executadas como etapa controlada do deploy.
-   Monitoramento de erros e latência.
-   Alertas de falha de webhook e integrações.
-   Política de retenção de logs.
-   Deploy com rollback documentado.

### 11.3 Custos

Criar uma planilha de custo mensal com: - Hospedagem frontend/backend. -
PostgreSQL, armazenamento e backups. - Gateway: tarifa por transação e
prazo de liquidação. - E-mail: volume mensal. - Imagens: armazenamento,
transformação e tráfego. - Mapas/geocodificação. - Observabilidade. -
Domínio e DNS.

A meta é manter o custo inicial próximo de zero quando possível, mas não
sacrificar segurança, confiabilidade de pagamentos, backups ou
disponibilidade dos dados. Planos gratuitos e cotas podem mudar; revisar
preços e termos antes de cada decisão de produção.

------------------------------------------------------------------------

## 12. Roadmap de execução

Estimativa inicial para uma pessoa desenvolvendo com assistência de IA,
sujeita ao resultado da auditoria e à qualidade atual do código. Não é
compromisso de prazo.

  -----------------------------------------------------------------------
  Fase                    Objetivo                Entregáveis
  ----------------------- ----------------------- -----------------------
  0                       Diagnóstico             Build, testes, mapa de
                          reproduzível            módulos, riscos e
                                                  baseline

  1                       Segurança e fundação    Configuração,
                                                  autenticação,
                                                  autorização, migrações

  2                       Arquitetura frontend    Rotas, componentes,
                                                  design tokens,
                                                  responsividade

  3                       Catálogo e gestão       Produtos, categorias,
                                                  ficha técnica, custos e
                                                  estoque

  4                       Pedidos e operação      Carrinho, pedidos,
                                                  estados, fila
                                                  operacional

  5                       Checkout e gateway      Cotação, pagamento,
                                                  webhook e conciliação

  6                       Cliente e comunicação   Cardápio público,
                                                  acompanhamento, e-mail

  7                       Relatórios e            Indicadores,
                          integrações             exportação, CEP, mapas
                                                  opcionais

  8                       Hardening e publicação  E2E, segurança,
                                                  performance, deploy e
                                                  runbooks
  -----------------------------------------------------------------------

### Marcos de validação

-   **M0:** aplicação atual executa e baseline está documentado.
-   **M1:** autenticação e permissões seguras.
-   **M2:** painel administrativo responsivo.
-   **M3:** catálogo, ficha técnica e estoque consistentes.
-   **M4:** pedido completo sem pagamento externo.
-   **M5:** pagamento de teste confirmado por webhook.
-   **M6:** jornada completa cliente → operação.
-   **M7:** homologação e produção com backup e rollback.

------------------------------------------------------------------------

## 13. Backlog priorizado

### P0 --- obrigatório para MVP

-   [ ] Reproduzir instalação, build, testes e deploy local.
-   [ ] Inventariar rotas, tabelas, regras e integrações existentes.
-   [ ] Corrigir configuração insegura e segredos padrão.
-   [ ] Revisar autenticação, sessão e permissões.
-   [ ] Garantir isolamento lógico por tenant.
-   [ ] Revisar produtos, categorias e disponibilidade.
-   [ ] Revisar ficha técnica, custos e movimentação de estoque.
-   [ ] Implementar/aperfeiçoar cardápio público responsivo.
-   [ ] Implementar carrinho e cálculo de orçamento no backend.
-   [ ] Implementar criação e acompanhamento de pedidos.
-   [ ] Implementar integração de pagamento em sandbox.
-   [ ] Implementar webhook idempotente.
-   [ ] Criar fila operacional responsiva.
-   [ ] Testar transações e concorrência de estoque.
-   [ ] Implementar logs, health check e backup.

### P1 --- importante após MVP

-   [ ] Cupons e campanhas.
-   [ ] Regras de entrega por bairro/faixa.
-   [ ] Relatórios e exportação CSV.
-   [ ] E-mail transacional.
-   [ ] Upload de imagens com storage externo.
-   [ ] PWA e notificações web, se justificadas.
-   [ ] Melhorias de acessibilidade.
-   [ ] Integrações adicionais com marketplaces.

### P2 --- expansão SaaS

-   [ ] Onboarding de estabelecimentos.
-   [ ] Gestão de membros e convites.
-   [ ] Planos, limites e cobrança recorrente SaaS.
-   [ ] Painel de superadministrador.
-   [ ] Provisionamento automatizado de tenant.
-   [ ] Métricas de uso e faturamento por tenant.
-   [ ] Política de suspensão, exportação e encerramento de conta.

------------------------------------------------------------------------

# 14. Prompts sequenciais para Google Antigravity / Gemini

## Como utilizar

1.  Abrir o repositório correto no Antigravity.
2.  Garantir que a branch de trabalho esteja atualizada e criar uma
    branch de desenvolvimento.
3.  Salvar este documento em `docs/PLANO-DOCIE-WEB.md`.
4.  Enviar os prompts na ordem indicada, um por vez.
5.  Exigir que o agente apresente diagnóstico e plano antes de alterar
    arquivos.
6.  Revisar diffs e executar testes a cada fase.
7.  Não permitir que o agente avance para a próxima fase com falhas
    críticas não explicadas.

### Prompt 0 --- Regras globais do projeto

``` text
Você é o engenheiro de software responsável pela evolução do Dociê Web.
Trabalhe exclusivamente no repositório aberto no ambiente.

Leia primeiro:
- README.md
- package.json e workspaces
- frontend/package.json
- backend/package.json
- schema e migrations do banco
- rotas, serviços, middleware e testes
- docker-compose.yml e configuração de deploy
- docs/PLANO-DOCIE-WEB.md

REGRAS OBRIGATÓRIAS:
1. Não reescreva o sistema inteiro.
2. Não substitua bibliotecas sem justificar tecnicamente.
3. Não remova funcionalidades existentes sem mapear impacto e obter aprovação.
4. Não invente tabelas, endpoints ou comportamentos antes de verificar o código atual.
5. Não execute comandos destrutivos ou migrações irreversíveis sem autorização.
6. Nunca exponha segredos em código, logs ou frontend.
7. Não use dados reais de clientes em testes.
8. Toda alteração deve ter testes adequados.
9. Preserve compatibilidade sempre que possível.
10. Faça mudanças pequenas e revisáveis.

Antes de cada fase:
- explique o estado atual;
- liste arquivos que pretende alterar;
- apresente riscos e plano;
- aguarde aprovação para mudanças estruturais ou destrutivas.

Ao concluir:
- liste arquivos alterados;
- informe comandos executados;
- informe testes executados e resultados reais;
- liste pendências e riscos;
- atualize a documentação.
Não declare testes como aprovados se não foram executados.
```

### Prompt 1 --- Auditoria técnica e baseline

``` text
Execute a Fase 0: auditoria técnica reproduzível do Dociê.

Não implemente funcionalidades ainda.

1. Inspecione a estrutura completa do monorepo.
2. Identifique dependências e versões reais.
3. Mapeie páginas, componentes, rotas frontend e endpoints backend.
4. Mapeie tabelas, relacionamentos, índices e migrations.
5. Identifique regras de negócio de pedidos, estoque, preços, cupons e pagamentos.
6. Identifique integrações externas e como são configuradas.
7. Verifique autenticação, autorização, armazenamento de token e CORS.
8. Localize segredos ou valores de contingência inseguros.
9. Execute instalação, lint, testes e build conforme scripts existentes.
10. Se algo falhar, registre a causa; não esconda nem corrija silenciosamente.
11. Verifique se o Docker Compose sobe o PostgreSQL e se as migrations são reproduzíveis.
12. Não altere dados de produção.

Entregue:
- mapa da arquitetura atual;
- inventário funcional;
- diagrama de dependências;
- mapa do banco;
- matriz de riscos por severidade;
- baseline de build e testes;
- lista de funcionalidades a preservar;
- plano de refatoração incremental.

Só implemente correções de ambiente se forem necessárias para reproduzir o projeto e estiverem aprovadas.
```

### Prompt 2 --- Segurança e fundação backend

``` text
Execute a Fase 1 do plano Dociê Web.

Use os achados aprovados da auditoria.

Objetivos:
1. Remover fallback inseguro de segredos em produção.
2. Validar variáveis obrigatórias no startup.
3. Revisar autenticação e ciclo de sessão.
4. Revisar autorização por perfil e por recurso.
5. Revisar CORS, Helmet, rate limit e validação de payload.
6. Padronizar tratamento de erros.
7. Adicionar logs estruturados sem dados sensíveis.
8. Criar ou revisar health check.
9. Documentar variáveis de ambiente.
10. Preparar versionamento da API em /api/v1, sem quebrar clientes existentes.

Para sessão web, avalie cookie HttpOnly, Secure e SameSite, com proteção CSRF quando necessária. Não migre o mecanismo sem analisar compatibilidade e estratégia de transição.

Crie testes para:
- login válido e inválido;
- sessão expirada/revogada;
- usuário sem permissão;
- acesso a recurso de outro tenant;
- rate limit;
- validação de payload;
- ausência de segredos obrigatórios.

Não implemente pagamento nesta fase.
```

### Prompt 3 --- Preparação multi-tenant futura

``` text
Implemente a fundação de multiestabelecimento sem construir ainda um SaaS completo.

Primeiro compare o schema atual com o modelo proposto.

Requisitos:
1. Criar entidade de tenant apenas se não existir equivalente.
2. Associar usuários a estabelecimentos sem quebrar o acesso atual.
3. Definir tenant ativo no backend a partir da sessão e das permissões.
4. Nunca confiar em tenant_id enviado livremente pelo frontend.
5. Aplicar escopo de tenant em todas as consultas de domínio.
6. Revisar índices e constraints para unicidade por tenant.
7. Criar estratégia de tenant inicial para a instalação existente.
8. Planejar migração de dados com backup, validação e rollback.
9. Criar testes automatizados de isolamento entre tenants.

Não criar planos comerciais, billing SaaS ou superadmin nesta fase.
Não executar migração destrutiva sem aprovação explícita.
```

### Prompt 4 --- Design system e frontend responsivo

``` text
Execute a fase de modernização frontend do Dociê.

Antes de codificar, inventarie o CSS, componentes, páginas e dependências atuais.

Objetivo: uma plataforma web única, mobile-first, com três áreas:
- pública: cardápio, produto, carrinho e checkout;
- administrativa: gestão e relatórios;
- operacional: fila e atualização de pedidos.

Requisitos:
1. Preservar React e Vite.
2. Migrar para TypeScript gradualmente, sem conversão em massa.
3. Organizar rotas e módulos por funcionalidade.
4. Criar tokens de cor, tipografia, espaçamento, radius e sombras.
5. Criar componentes reutilizáveis e acessíveis.
6. Padronizar loading, erro, vazio e sucesso.
7. Projetar primeiro para viewport mobile.
8. Garantir uso em tablet e desktop.
9. Evitar tabelas inutilizáveis em telas estreitas.
10. Não duplicar regras de negócio no frontend.

Entregue primeiro proposta visual e mapa de componentes. Depois implemente por área, com screenshots ou evidências de validação quando disponíveis.

Não altere endpoints ou regras de negócio nesta fase.
```

### Prompt 5 --- Catálogo, custos e estoque

``` text
Implemente a evolução dos módulos de catálogo, ficha técnica, custos e estoque.

Antes, mapeie o que já existe e reutilize serviços e tabelas válidos.

Requisitos:
- CRUD de categorias e produtos;
- disponibilidade e publicação no cardápio;
- adicionais e grupos de opções, se suportados pelo domínio;
- ingredientes e unidades;
- ficha técnica e composição;
- cálculo de custo por receita;
- sugestão de preço com margem configurável;
- movimentações de estoque;
- histórico de ajustes, perdas e entradas;
- alertas de estoque baixo.

Regras:
1. Valores monetários devem usar NUMERIC no banco e cálculos decimais confiáveis.
2. Não usar FLOAT para dinheiro.
3. Estoque deve ser atualizado por transações.
4. Toda movimentação deve ter origem, responsável, quantidade e data.
5. Impedir saldo negativo quando a regra de negócio não permitir.
6. Não apagar histórico.
7. Aplicar tenant_id em todas as operações.
8. Validar tudo no backend.

Crie testes unitários e de integração com PostgreSQL real para concorrência e consistência.
```

### Prompt 6 --- Pedidos e operação

``` text
Implemente a jornada de pedidos e o painel operacional.

Fluxo esperado:
1. Cliente consulta cardápio.
2. Seleciona produtos e adicionais.
3. Adiciona observações.
4. Informa retirada ou entrega.
5. Informa endereço e contato necessários.
6. Backend calcula preço, descontos e taxa.
7. Cliente confirma o pedido.
8. Pedido é criado com snapshot dos itens.
9. Operação recebe o pedido.
10. Operador atualiza os status.
11. Cliente acompanha o andamento.

Requisitos:
- máquina de estados explícita;
- histórico de status;
- idempotência na criação quando houver retry;
- proteção contra duplicidade;
- snapshot de preços e produtos;
- validação de disponibilidade;
- reserva/baixa de estoque consistente;
- cancelamento com movimentação compensatória;
- interface operacional responsiva.

Não confiar em preço, frete, desconto ou total enviados pelo navegador.
Não marcar pagamento como aprovado nesta fase.
Teste concorrência, duplicidade e cancelamento.
```

### Prompt 7 --- Gateway de pagamento

``` text
Implemente a integração de pagamento usando o padrão PaymentProvider.

Primeiro avalie a versão atual da documentação oficial do Mercado Pago e selecione o fluxo recomendado para o caso de uso. Comece em sandbox.

Escopo inicial:
- Checkout Pro para reduzir complexidade;
- PIX e cartão conforme meios habilitados na conta;
- criação da sessão/preferência no backend;
- referência interna do pedido;
- retorno do checkout;
- webhook;
- consulta de status;
- cancelamento/reembolso quando suportado.

Requisitos obrigatórios:
1. Credenciais somente no backend.
2. Não armazenar dados completos de cartão.
3. Validar autenticidade do webhook conforme documentação vigente.
4. Implementar idempotência por identificador de evento/pagamento.
5. Lidar com eventos duplicados e fora de ordem.
6. Confirmar pagamento consultando o provedor quando necessário.
7. Atualizar pedido e pagamento em transação.
8. Registrar tentativas e falhas sem expor dados sensíveis.
9. Separar status de pedido e status de pagamento.
10. Criar testes de aprovação, recusa, expiração, duplicidade, cancelamento e reembolso.

O retorno do navegador nunca será prova de pagamento.
Não usar credenciais de produção durante desenvolvimento.
Documente tarifas e custos como informação configurável, não como valor fixo em código.
```

### Prompt 8 --- Integrações gratuitas e notificações

``` text
Implemente a camada de integrações externas com adaptadores substituíveis.

Prioridades:
1. ViaCEP para consulta de CEP.
2. IBGE para dados de municípios quando necessário.
3. Resend para e-mail transacional, condicionado à configuração da conta.
4. Serviço de imagens selecionado após comparar Cloudinary e armazenamento compatível.
5. Mapas apenas se agregarem valor à experiência de entrega.

Requisitos:
- chamadas externas preferencialmente no backend;
- timeout e retry limitado;
- cache de respostas estáveis;
- rate limit;
- logs de integração;
- fallback manual;
- variáveis de ambiente documentadas;
- proteção de dados pessoais;
- métricas de consumo.

Não utilizar Nominatim para autocomplete.
Não realizar geocodificação em massa.
Não depender dos servidores públicos do OpenStreetMap como serviço com SLA.
Verifique termos e limites oficiais antes de habilitar cada integração em produção.
```

### Prompt 9 --- Relatórios, observabilidade e qualidade

``` text
Execute a fase de qualidade e operação.

Implemente ou revise:
- dashboard com vendas, pedidos e ticket médio;
- filtros por período;
- relatórios de produtos e estoque;
- exportação CSV;
- logs estruturados e request ID;
- métricas de erro e latência;
- alertas de webhook falho;
- health checks;
- backups e procedimento de restauração.

Crie testes E2E para:
1. Login administrativo.
2. Cadastro e publicação de produto.
3. Compra do cliente.
4. Pagamento sandbox.
5. Confirmação por webhook.
6. Pedido na fila operacional.
7. Atualização de status.
8. Baixa de estoque.
9. Cancelamento e estorno.
10. Isolamento de tenant.

Execute testes em viewport mobile e desktop.
Corrija regressões antes de declarar a fase concluída.
```

### Prompt 10 --- Homologação e publicação

``` text
Prepare o Dociê para homologação e publicação.

Não publique automaticamente.

Checklist:
1. Build de produção.
2. Testes unitários, integração e E2E.
3. Verificação de dependências vulneráveis.
4. Verificação de segredos no repositório e bundle.
5. HTTPS e cookies seguros.
6. CORS e rate limit.
7. Migrações revisadas.
8. Backup validado.
9. Webhook configurado no ambiente correto.
10. URLs de retorno corretas.
11. Logs e monitoramento.
12. Teste de restauração.
13. Teste de rollback.
14. Política de privacidade e termos revisados.
15. Teste de responsividade e acessibilidade.

Produza:
- checklist de homologação;
- manual de deploy;
- manual de rollback;
- runbook de incidentes;
- matriz de variáveis de ambiente;
- pendências conhecidas;
- recomendação objetiva de go/no-go.

Aguarde aprovação humana antes de executar deploy em produção.
```

------------------------------------------------------------------------

## 15. Prompt de revisão ao final de cada fase

Utilize este prompt depois de cada entrega do agente:

``` text
Faça uma revisão crítica da fase recém-implementada.

Não assuma que o código está correto apenas porque foi gerado.

Verifique:
1. Se os critérios de aceite foram atendidos.
2. Se existem regressões nas funcionalidades anteriores.
3. Se frontend e backend validam as mesmas regras essenciais.
4. Se há falhas de autorização ou isolamento de tenant.
5. Se há problemas de concorrência ou transação.
6. Se há segredos ou dados pessoais expostos.
7. Se os testes realmente exercitam os fluxos críticos.
8. Se migrations possuem caminho seguro de rollback.
9. Se a experiência funciona em mobile e desktop.
10. Se documentação e exemplos estão atualizados.

Execute os testes disponíveis e informe o resultado real.
Corrija apenas problemas relacionados à fase, evitando refatorações não solicitadas.
Liste riscos remanescentes e recomende aprovar, corrigir ou bloquear a próxima fase.
```

------------------------------------------------------------------------

## 16. Decisões técnicas que exigem confirmação antes da implementação

  -----------------------------------------------------------------------
  Decisão                             Recomendação inicial
  ----------------------------------- -----------------------------------
  Gateway                             Mercado Pago em sandbox; confirmar
                                      conta e tarifas antes de produção

  Checkout                            Checkout Pro primeiro

  Multi-tenant                        Preparar isolamento agora; SaaS
                                      comercial depois

  Frontend                            React/Vite existentes, TypeScript
                                      gradual

  Backend                             Express existente, modularização
                                      gradual

  Banco                               PostgreSQL atual

  Imagens                             Comparar Cloudinary e storage
                                      compatível

  E-mail                              Resend no início, com alternativa
                                      configurável

  Mapas                               Não essenciais ao MVP; ativar
                                      apenas com necessidade

  Atualização em tempo real           Começar com polling ou SSE conforme
                                      necessidade; WebSocket somente se
                                      justificado

  PWA                                 Após estabilizar a experiência web
  -----------------------------------------------------------------------

## 17. Critério de sucesso do MVP

O MVP estará apto para homologação quando um administrador conseguir
cadastrar produtos, custos e estoque; um cliente conseguir realizar um
pedido pelo navegador do celular ou computador; o gateway processar um
pagamento de teste; o webhook atualizar o pagamento com segurança; e a
equipe conseguir receber e operar o pedido sem inconsistência de
estoque.

A expansão SaaS, automações avançadas e integrações adicionais devem
acontecer depois que essa jornada estiver estável.

------------------------------------------------------------------------

## 18. Referências oficiais para validar integrações

-   Mercado Pago --- Checkout Pro:
    https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-orders/overview
-   Mercado Pago --- Checkout Transparente:
    https://www.mercadopago.com.br/developers/pt/docs/checkout-api/overview
-   Mercado Pago --- PIX:
    https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-integration/websites/pix
-   Resend --- preços e cotas: https://resend.com/pricing
-   OpenStreetMap --- política de tiles:
    https://operations.osmfoundation.org/policies/tiles/
-   Nominatim --- política de uso:
    https://operations.osmfoundation.org/policies/nominatim/
-   ViaCEP: https://viacep.com.br/
-   IBGE --- APIs: https://servicodados.ibge.gov.br/api/docs/

**Importante:** preços, cotas, disponibilidade regional e termos dos
serviços podem mudar. A equipe deve confirmar as condições vigentes
diretamente nas páginas oficiais antes de ativar integrações em
produção.
