<<<<<<< HEAD
# aplicativo-docie
=======
# Dociê — Gestão de Pedidos, Estoque Inteligente & Cardápio Online

Aplicação web full-stack desenvolvida com **React + JavaScript**, **Node.js (Express)** e **PostgreSQL**.

## Funcionalidades

### 1. Visão do Cliente (Realização e Acompanhamento de Pedidos)
- Consulta ao cardápio com busca por texto, filtro por categoria e status de disponibilidade.
- Carrinho de pedidos com adição, remoção e controle de quantidades.
- **Cálculo automático de frete por bairro** (áreas de atendimento configuradas pelo admin, incluindo suporte a regra de frete grátis acima de valor mínimo).
- **Campo de cupom de desconto** validado no backend (percentual ou valor fixo, pedido mínimo, teto de desconto, limite de usos e validade).
- Soma transparente (`Subtotal + Frete - Desconto = Total`) e geração de código de acompanhamento (`DOC-XXXXXX`).

### 2. Painel Administrativo (Controle Completo)
- **Gestão de Pedidos**: acompanhamento da fila (`Pendente`, `Confirmado`, `Em Preparo`, `Saiu para Entrega`, `Entregue`, `Cancelado`) com baixa automática dos insumos no estoque ao criar o pedido e estorno automático ao cancelar.
- **Controle de Estoque & Busca Automática na Rede**:
  - Cadastro de insumos/produtos com unidade de medida, estoque mínimo (alertas), custo unitário, termo de busca na rede ou URL monitorada.
  - Consulta individual ou em lote na rede para identificar promoções e cotações atualizadas, com histórico de preços (`stock_price_quotes`).
- **Cardápio, Ficha Técnica & Sugestões de Preço**:
  - Cada item do cardápio possui ficha técnica vinculada aos insumos do estoque e uma **margem alvo (%)**.
  - Sempre que o custo de um insumo sobe ou cai por promoção na rede, o sistema calcula automaticamente o novo custo da receita e gera **sugestões de alteração de preço** (`COST_INCREASE` ou `PROMO_OPPORTUNITY`) para o admin aplicar com 1 clique.
- **Área de Atendimento por Bairro**: cadastro de bairros atendidos, valor do frete, prazo estimado e frete grátis condicional.
- **Cupons de Desconto**: cadastro e controle completo pelo perfil admin.

---

## Como Executar

### 1. Subir o banco PostgreSQL
```bash
cp .env.example .env
docker compose up -d postgres
```

### 2. Instalar dependências
```bash
pnpm install
```

### 3. Aplicar migrações e dados iniciais (seed)
```bash
pnpm migrate
pnpm seed
```

### 4. Iniciar Backend e Frontend em desenvolvimento
Em dois terminais:
```bash
pnpm dev:backend
pnpm dev:frontend
```
- Loja do Cliente: `http://localhost:5173/#/`
- Painel Admin: `http://localhost:5173/#/admin` (usuário inicial: `admin@docie.com.br` / senha: `admin123`)

### 5. Executar testes automatizados
```bash
pnpm test
```

---

## Deploy 100% Gratuito (Firebase Spark + Render Free + Neon PostgreSQL)

O **Firebase App Hosting** exige o plano pago Blaze. Para publicar tudo **gratuitamente**, o projeto combina:
- **Banco PostgreSQL gratuito e permanente**: [Neon](https://neon.tech) (plano Free)
- **Backend Node.js (Express)**: [Render](https://render.com) (plano Free via `render.yaml`)
- **Frontend React/Vite**: **Firebase Hosting** no plano gratuito **Spark** (`docie-1b382`)

### Passo 1 — Criar o PostgreSQL gratuito no Neon
1. Crie um projeto gratuito em [neon.tech](https://neon.tech) e copie a **Connection String** (`postgresql://...?sslmode=require`).

### Passo 2 — Publicar o Backend gratuito no Render
1. Faça push do repositório para o GitHub (`git push origin main`).
2. No [Render Dashboard](https://dashboard.render.com), clique em **New + → Blueprint** e selecione este repositório (`render.yaml` já está configurado).
3. Preencha as variáveis solicitadas:
   - `DATABASE_URL`: cole a URL do Neon.
   - `ADMIN_PASSWORD`: senha desejada para o painel admin.
4. Após o deploy, o Render criará a API em `https://docie-api.onrender.com` (as tabelas, o admin inicial e o seed são aplicados automaticamente no boot).

### Passo 3 — Publicar o Frontend no Firebase Hosting (Plano Spark)
1. Crie `frontend/.env.production` apontando para a URL da sua API no Render:
   ```env
   VITE_API_URL=https://docie-api.onrender.com/api
   ```
2. Faça login no Firebase (se ainda não estiver autenticado) e publique:
   ```bash
   pnpm dlx firebase-tools@latest login
   pnpm dlx firebase-tools@latest use docie-1b382
   pnpm firebase:deploy
   ```
3. Seu aplicativo estará no ar em `https://docie-1b382.web.app` e `https://docie-1b382.firebaseapp.com`.


