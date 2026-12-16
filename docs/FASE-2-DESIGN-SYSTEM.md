# Fase 2 — Design System e Frontend Responsivo (Prompt 4)

## Resumo da Entrega

Evolução da interface web do Dociê mantendo React 19 + Vite 6 e 100% de compatibilidade com a API existente e os temas dinâmicos (`storeThemes.js`).

### 1. Design System e Tokens Mobile-First
- **`frontend/src/styles/tokens.css`**: tokens semânticos de cor (preservando `--bg`, `--surface`, `--accent`, `--radius`, `--font-display`, `--font-sans` sob controle de `applyStoreTheme()`), escala tipográfica fluida, espaçamento em múltiplos de `4px`, alvos de toque mínimos (`--touch-target: 44px`), z-index padronizado, `:focus-visible` e suporte a `prefers-reduced-motion` e `data-theme-mode="dark"`.
- **`frontend/src/styles/primitives.css`**: estilos modulares dos componentes de UI com breakpoints mobile-first (`640px`, `768px`, `1024px`, `1280px`).
- **`frontend/src/styles/layouts.css`**: layouts dedicados para a Área Operacional (`#/operacao`) e Shell Administrativo Responsivo (`Drawer` mobile + sidebar fixa no desktop).
- **`frontend/src/main.jsx`**: ordem determinística de importação (`tokens.css` → `index.css` → `primitives.css` → `layouts.css`).

### 2. Migração Gradual para TypeScript
- **`frontend/tsconfig.json`**: `allowJs: true`, `checkJs: false`, `strict: true` para novos módulos `.ts` e `.tsx`, preservando os arquivos `.jsx` legados sem conversão em massa.
- **Scripts adicionados**:
  - `frontend/package.json`: `"typecheck": "tsc --noEmit"`
  - `package.json`: `"typecheck": "pnpm --filter ./frontend typecheck"`
- **Tipagem**:
  - `frontend/src/types/domain.ts`: tipos de domínio (`Order`, `OrderStatus`, `UserSession`, `UserRole`, `StoreProfile`, `AppMode`).
  - `frontend/src/types/legacy-modules.d.ts` e `frontend/src/types/vite-env.d.ts`.

### 3. Componentes Reutilizáveis Acessíveis (`frontend/src/components/ui/`)
- `Button.tsx`: variantes (`primary`, `secondary`, `ghost`, `success`, `danger`), tamanhos (`sm`, `md`, `lg`), estado `loading` e suporte a `ref`.
- `Badge.tsx`: selos semânticos (`neutral`, `accent`, `success`, `warning`, `danger`, `info`, `purple`).
- `Card.tsx`: contêiner padronizado com cabeçalho, subtítulo e ações.
- `FormField.tsx`: associação automática `htmlFor`/`aria-invalid`/`aria-describedby` com rótulo, dica e erro inline.
- `PageState.tsx`: estados padronizados `LoadingState`, `EmptyState`, `ErrorState` e `StatusBanner`.
- `ConfirmDialog.tsx`: diálogo modal acessível (`role="dialog"`, `aria-modal="true"`, fechamento com `Escape`, bloqueio de scroll e restauração de foco).
- `Drawer.tsx`: gaveta lateral acessível para navegação mobile.
- `ResponsiveDataView.tsx`: renderiza cards estruturados em telas estreitas (`< 768px`) e tabela alinhada em desktop (`>= 768px`), eliminando tabelas inutilizáveis no celular.

### 4. As 3 Áreas Responsivas
1. **Área Pública (`#/` e `#/track`)**:
   - `StorefrontPage.jsx`: vitrine mobile-first, barra inferior fixa de sacola, `LoadingState`, `ErrorState` (com tentar novamente) e `EmptyState` (com limpar filtros).
   - `TrackOrderPage.jsx`: itens do pedido migrados para `ResponsiveDataView`, erro via `StatusBanner` e carregamento via `LoadingState`.
2. **Área Operacional (`#/operacao`)**:
   - `OperationsPage.tsx`: fila otimizada para cozinha e expedição em celular/tablet, contadores de ativos, filtros por etapa e canal, botões principais `lg` (48px) para avanço em um toque e cancelamento protegido por `ConfirmDialog`.
3. **Área Administrativa (`#/admin`)**:
   - `AdminPage.jsx`: remoção da dica de senha padrão (`admin123`) no login, verificação de papel via `api.getMe()` (bloqueando abas exclusivas de `ADMIN`/`OWNER` para `MANAGER` e direcionando `OPERATOR` para `#/operacao`), navegação mobile via `Drawer` e sidebar fixa no desktop.
   - Tabelas substituídas por `ResponsiveDataView` e exclusões protegidas por `ConfirmDialog` em: `OrdersTab.jsx`, `MenuTab.jsx`, `StockTab.jsx`, `CouponsTab.jsx`, `ServiceAreasTab.jsx`, `SuggestionsTab.jsx` e `IntegrationsTab.jsx`.

### 5. Validações e Revisão Sênior
- **Correções pós-review aplicadas**:
  - `App.jsx`, `AdminPage.jsx`, `OperationsPage.tsx` e `Header.jsx`: callbacks de autenticação estabilizados (eliminando re-fetch em cascata), verificação RBAC estritamente *fail-closed* quando `/auth/me` falha, fonte única de verdade (`isAuthenticated`) sincronizada com logout e limpeza imediata da senha em memória após login.
  - `ConfirmDialog.tsx`, `Drawer.tsx`, `OrdersTab.jsx` e `OperationsPage.tsx`: callbacks/loading estabilizados com `useRef`, *focus trap* (`Tab`/`Shift+Tab`), limpeza de timer no unmount e fechamento do modal apenas após conclusão da operação assíncrona.
  - `useMediaQuery.ts` + `ResponsiveDataView.tsx`: renderização condicional apenas da visão ativa (cards `< 768px` ou tabela `>= 768px`) sem duplicar nós/inputs no DOM.
  - `StockTab.jsx`, `StorefrontPage.jsx`, `tokens.css` e `layouts.css`: modal acessível para movimentação de estoque (sem `window.prompt`), proteção contra unmount em `loadInitial`, `.track-status-banner`, `--topbar-height` e badge de alertas no botão `Menu` mobile.
- `pnpm --filter ./frontend typecheck`: verificação estrita dos arquivos TypeScript.
- `pnpm build`: compilação de produção com Vite 6.
- `pnpm test`: suíte de testes automatizados do backend preservada sem alterações em endpoints ou regras de negócio.
