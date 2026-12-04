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

## Deploy Gratuito com Firebase Hosting (Plano Spark)

O **Firebase App Hosting** exige o plano pago Blaze. Para usar o **plano gratuito (Spark)**, este projeto está configurado com o **Firebase Hosting clássico** (`firebase.json` apontando para `frontend/dist`).

### 1. Autenticar e selecionar seu projeto Firebase
*(Se `npx` estiver disponível, você pode usar `npx -y firebase-tools@latest`; caso contrário, use `pnpm dlx firebase-tools@latest`.)*

```bash
pnpm dlx firebase-tools@latest login
pnpm dlx firebase-tools@latest use SEU_FIREBASE_PROJECT_ID
```

### 2. Configurar a URL da API em produção
Crie `frontend/.env.production` (baseado em `frontend/.env.example`) apontando para onde o backend Node.js + PostgreSQL estiver hospedado:

```env
VITE_API_URL=https://sua-api.exemplo.com/api
```

No backend (`.env` de produção), inclua os domínios do Firebase Hosting em `CORS_ORIGIN`:

```env
CORS_ORIGIN=http://localhost:5173,https://SEU_FIREBASE_PROJECT_ID.web.app,https://SEU_FIREBASE_PROJECT_ID.firebaseapp.com
```

### 3. Testar localmente no Emulador e fazer Deploy
```bash
pnpm build
pnpm dlx firebase-tools@latest emulators:start --only hosting
pnpm dlx firebase-tools@latest deploy --only hosting
```


