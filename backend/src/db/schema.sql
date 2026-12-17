CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  email VARCHAR(160) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'ADMIN' CHECK (role IN ('ADMIN', 'CUSTOMER')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_items (
  id SERIAL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  sku VARCHAR(60) UNIQUE,
  category VARCHAR(80) NOT NULL DEFAULT 'Ingredientes',
  unit VARCHAR(20) NOT NULL DEFAULT 'un',
  quantity NUMERIC(12, 3) NOT NULL DEFAULT 0,
  min_quantity NUMERIC(12, 3) NOT NULL DEFAULT 0,
  unit_cost NUMERIC(12, 2) NOT NULL DEFAULT 0,
  reference_cost NUMERIC(12, 2),
  network_search_query VARCHAR(255),
  network_source_url TEXT,
  network_marketplaces VARCHAR(120) NOT NULL DEFAULT 'mercadolivre,shopee,amazon',
  auto_search_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_network_price NUMERIC(12, 2),
  last_network_original_price NUMERIC(12, 2),
  is_promotion_found BOOLEAN NOT NULL DEFAULT FALSE,
  promotion_discount_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  last_network_source VARCHAR(120),
  last_network_title VARCHAR(255),
  last_network_link TEXT,
  last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  movement_type VARCHAR(30) NOT NULL CHECK (movement_type IN ('IN', 'OUT', 'ADJUSTMENT', 'ORDER_DEDUCTION', 'ORDER_RETURN')),
  quantity_delta NUMERIC(12, 3) NOT NULL,
  unit_cost_snapshot NUMERIC(12, 2),
  reason TEXT,
  order_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_price_quotes (
  id SERIAL PRIMARY KEY,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE CASCADE,
  provider VARCHAR(80) NOT NULL,
  query_used VARCHAR(255) NOT NULL,
  found_title VARCHAR(255),
  found_price NUMERIC(12, 2) NOT NULL,
  original_price NUMERIC(12, 2),
  is_promotion BOOLEAN NOT NULL DEFAULT FALSE,
  discount_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  source_url TEXT,
  applied_to_cost BOOLEAN NOT NULL DEFAULT FALSE,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS menu_items (
  id SERIAL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  category VARCHAR(80) NOT NULL DEFAULT 'Doces',
  description TEXT,
  sale_price NUMERIC(12, 2) NOT NULL,
  target_margin_pct NUMERIC(5, 2) NOT NULL DEFAULT 60.00,
  prepared_quantity INTEGER NOT NULL DEFAULT 0,
  image_url TEXT,
  available BOOLEAN NOT NULL DEFAULT TRUE,
  featured BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS menu_item_ingredients (
  id SERIAL PRIMARY KEY,
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  stock_item_id INTEGER NOT NULL REFERENCES stock_items(id) ON DELETE RESTRICT,
  quantity_required NUMERIC(12, 4) NOT NULL CHECK (quantity_required > 0),
  UNIQUE (menu_item_id, stock_item_id)
);

CREATE TABLE IF NOT EXISTS price_suggestions (
  id SERIAL PRIMARY KEY,
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  trigger_stock_item_id INTEGER REFERENCES stock_items(id) ON DELETE SET NULL,
  previous_cost NUMERIC(12, 2) NOT NULL,
  new_cost NUMERIC(12, 2) NOT NULL,
  current_sale_price NUMERIC(12, 2) NOT NULL,
  suggested_sale_price NUMERIC(12, 2) NOT NULL,
  price_diff NUMERIC(12, 2) NOT NULL,
  price_diff_pct NUMERIC(6, 2) NOT NULL,
  suggestion_type VARCHAR(30) NOT NULL CHECK (suggestion_type IN ('COST_INCREASE', 'PROMO_OPPORTUNITY', 'MARGIN_ALIGNMENT')),
  reason TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPLIED', 'DISMISSED')),
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS service_areas (
  id SERIAL PRIMARY KEY,
  neighborhood VARCHAR(140) UNIQUE NOT NULL,
  city VARCHAR(120) NOT NULL DEFAULT 'São Paulo',
  delivery_fee NUMERIC(12, 2) NOT NULL DEFAULT 0,
  free_shipping_min_order NUMERIC(12, 2),
  estimated_minutes INTEGER NOT NULL DEFAULT 40,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS coupons (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) UNIQUE NOT NULL,
  description VARCHAR(255),
  discount_type VARCHAR(20) NOT NULL CHECK (discount_type IN ('PERCENT', 'FIXED')),
  discount_value NUMERIC(12, 2) NOT NULL CHECK (discount_value > 0),
  min_order_value NUMERIC(12, 2) NOT NULL DEFAULT 0,
  max_discount_value NUMERIC(12, 2),
  max_uses INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  order_code VARCHAR(24) UNIQUE NOT NULL,
  customer_name VARCHAR(140) NOT NULL,
  customer_phone VARCHAR(40) NOT NULL,
  service_area_id INTEGER NOT NULL REFERENCES service_areas(id),
  neighborhood_snapshot VARCHAR(140) NOT NULL,
  address_street VARCHAR(200) NOT NULL,
  address_number VARCHAR(30) NOT NULL,
  address_complement VARCHAR(120),
  payment_method VARCHAR(40) NOT NULL DEFAULT 'PIX',
  pix_payload TEXT,
  pix_txid VARCHAR(35),
  notes TEXT,
  coupon_id INTEGER REFERENCES coupons(id) ON DELETE SET NULL,
  coupon_code_snapshot VARCHAR(40),
  subtotal NUMERIC(12, 2) NOT NULL,
  delivery_fee NUMERIC(12, 2) NOT NULL,
  discount_amount NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total NUMERIC(12, 2) NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE', 'CONFIRMADO', 'EM_PREPARO', 'SAIU_ENTREGA', 'ENTREGUE', 'CANCELADO')),
  stock_deducted BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS order_items (
  id SERIAL PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id INTEGER REFERENCES menu_items(id) ON DELETE SET NULL,
  item_name_snapshot VARCHAR(160) NOT NULL,
  unit_price_snapshot NUMERIC(12, 2) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  line_total NUMERIC(12, 2) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_code ON orders(order_code);
CREATE INDEX IF NOT EXISTS idx_price_suggestions_status ON price_suggestions(status);
CREATE INDEX IF NOT EXISTS idx_stock_quotes_item ON stock_price_quotes(stock_item_id, checked_at DESC);

ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS network_marketplaces VARCHAR(120) NOT NULL DEFAULT 'mercadolivre,shopee,amazon';
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS prepared_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pix_payload TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pix_txid VARCHAR(35);

CREATE TABLE IF NOT EXISTS store_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  store_name VARCHAR(120) NOT NULL DEFAULT 'Dociê Confeitaria',
  pix_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  pix_key_type VARCHAR(20) NOT NULL DEFAULT 'EMAIL' CHECK (pix_key_type IN ('CPF', 'CNPJ', 'EMAIL', 'TELEFONE', 'ALEATORIA')),
  pix_key VARCHAR(160) NOT NULL DEFAULT 'pix@docie.com.br',
  pix_merchant_name VARCHAR(25) NOT NULL DEFAULT 'DOCIE CONFEITARIA',
  pix_merchant_city VARCHAR(15) NOT NULL DEFAULT 'SAO PAULO',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO store_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS uploaded_images (
  filename VARCHAR(120) PRIMARY KEY,
  mime_type VARCHAR(60) NOT NULL,
  data BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ===== MULTICHANNEL INTEGRATIONS & SHARED INVENTORY (PHASE 1) =====
ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS inventory_mode VARCHAR(20) NOT NULL DEFAULT 'HYBRID';

ALTER TABLE orders
  ALTER COLUMN service_area_id DROP NOT NULL;
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS source_channel VARCHAR(30) NOT NULL DEFAULT 'DOCIE';
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS external_order_id VARCHAR(120);
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS external_display_id VARCHAR(40);
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS stock_conflict BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_channel_ext_id
  ON orders(source_channel, external_order_id)
  WHERE external_order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS channel_integrations (
  id SERIAL PRIMARY KEY,
  provider VARCHAR(30) UNIQUE NOT NULL CHECK (provider IN ('IFOOD', 'QUERO_DELIVERY')),
  display_name VARCHAR(80) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  sandbox_mode BOOLEAN NOT NULL DEFAULT TRUE,
  receive_mode VARCHAR(20) NOT NULL DEFAULT 'HYBRID' CHECK (receive_mode IN ('WEBHOOK', 'POLLING', 'HYBRID')),
  merchant_id VARCHAR(120),
  webhook_secret VARCHAR(160),
  credentials_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  commission_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  safety_buffer INTEGER NOT NULL DEFAULT 2,
  resume_margin INTEGER NOT NULL DEFAULT 2,
  auto_accept BOOLEAN NOT NULL DEFAULT FALSE,
  auto_pause_out_of_stock BOOLEAN NOT NULL DEFAULT TRUE,
  last_poll_at TIMESTAMPTZ,
  last_webhook_at TIMESTAMPTZ,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO channel_integrations (provider, display_name, commission_pct, safety_buffer, resume_margin)
SELECT v.provider, v.display_name, v.commission_pct, v.safety_buffer, v.resume_margin
FROM (
  VALUES
    ('IFOOD', 'iFood', 23.00, 2, 2),
    ('QUERO_DELIVERY', 'Quero Delivery', 12.00, 2, 2)
) AS v(provider, display_name, commission_pct, safety_buffer, resume_margin)
WHERE NOT EXISTS (
  SELECT 1 FROM channel_integrations ci WHERE ci.provider = v.provider
);

CREATE TABLE IF NOT EXISTS channel_menu_mappings (
  id SERIAL PRIMARY KEY,
  integration_id INTEGER NOT NULL REFERENCES channel_integrations(id) ON DELETE CASCADE,
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  external_item_id VARCHAR(120),
  external_category_id VARCHAR(120),
  channel_price NUMERIC(12, 2),
  last_published_available BOOLEAN NOT NULL DEFAULT TRUE,
  sync_status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  last_synced_at TIMESTAMPTZ,
  UNIQUE (integration_id, menu_item_id)
);

CREATE TABLE IF NOT EXISTS channel_events (
  id SERIAL PRIMARY KEY,
  provider VARCHAR(30) NOT NULL,
  external_event_id VARCHAR(160) NOT NULL,
  external_order_id VARCHAR(120),
  event_type VARCHAR(60) NOT NULL,
  source_mode VARCHAR(20) NOT NULL DEFAULT 'WEBHOOK',
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  processed_at TIMESTAMPTZ,
  ack_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, external_event_id)
);

CREATE TABLE IF NOT EXISTS channel_sync_queue (
  id SERIAL PRIMARY KEY,
  integration_id INTEGER NOT NULL REFERENCES channel_integrations(id) ON DELETE CASCADE,
  menu_item_id INTEGER REFERENCES menu_items(id) ON DELETE CASCADE,
  action VARCHAR(30) NOT NULL CHECK (action IN ('PAUSE', 'UNPAUSE', 'UPDATE_PRICE')),
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_channel_sync_status
  ON channel_sync_queue(status, created_at DESC);

-- ===== STORE PROFILE, LOGO & THEME CONFIGURATION =====
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS store_type VARCHAR(40) NOT NULL DEFAULT 'CONFEITARIA';
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS store_subtitle VARCHAR(120) NOT NULL DEFAULT 'Confeitaria artesanal';
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS store_description TEXT NOT NULL DEFAULT 'Doces preparados em pequenos lotes diários com chocolate nobre, frutas frescas e receitas autorais.';
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS logo_url TEXT;
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS theme_preset VARCHAR(40) NOT NULL DEFAULT 'patisserie';
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS theme_accent VARCHAR(20);
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS theme_radius VARCHAR(20) NOT NULL DEFAULT 'medium';
ALTER TABLE store_settings
  ADD COLUMN IF NOT EXISTS theme_font_style VARCHAR(20) NOT NULL DEFAULT 'editorial';

-- ===== FASE 1: RBAC EXPANDIDO & REVOGAÇÃO DE SESSÕES =====
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_role_check'
  ) THEN
    ALTER TABLE users DROP CONSTRAINT users_role_check;
  END IF;
  ALTER TABLE users
    ADD CONSTRAINT users_role_check
    CHECK (role IN ('OWNER', 'ADMIN', 'MANAGER', 'OPERATOR', 'CUSTOMER'));
END $$;

CREATE TABLE IF NOT EXISTS revoked_tokens (
  jti VARCHAR(64) PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires_at
  ON revoked_tokens(expires_at);

-- ===== MULTI-TENANT FOUNDATION (PROMPT 3) =====
CREATE TABLE IF NOT EXISTS tenants (
  id SERIAL PRIMARY KEY,
  slug VARCHAR(80) UNIQUE NOT NULL,
  name VARCHAR(120) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO tenants (id, slug, name, active)
VALUES (1, 'docie-principal', 'Dociê Confeitaria', TRUE)
ON CONFLICT (id) DO NOTHING;

SELECT setval(
  pg_get_serial_sequence('tenants', 'id'),
  GREATEST(COALESCE((SELECT MAX(id) FROM tenants), 1), 1),
  true
);

CREATE TABLE IF NOT EXISTS user_tenants (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  role VARCHAR(20) NOT NULL DEFAULT 'ADMIN' CHECK (role IN ('OWNER', 'ADMIN', 'MANAGER', 'OPERATOR', 'CUSTOMER')),
  is_default BOOLEAN NOT NULL DEFAULT TRUE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_user_tenants_user
  ON user_tenants(user_id, active);

INSERT INTO user_tenants (user_id, tenant_id, role, is_default, active)
SELECT u.id, 1, u.role, TRUE, TRUE
FROM users u
ON CONFLICT (user_id, tenant_id) DO NOTHING;

ALTER TABLE store_settings ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE uploaded_images ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE stock_movements ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE stock_price_quotes ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE price_suggestions ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE service_areas ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE coupons ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE channel_integrations ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE channel_events ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);
ALTER TABLE channel_sync_queue ADD COLUMN IF NOT EXISTS tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE relname = 'store_settings_id_seq') THEN
    CREATE SEQUENCE store_settings_id_seq;
  END IF;
  PERFORM setval(
    'store_settings_id_seq',
    GREATEST(COALESCE((SELECT MAX(id) FROM store_settings), 1), 1),
    true
  );
  ALTER TABLE store_settings ALTER COLUMN id SET DEFAULT nextval('store_settings_id_seq');
  ALTER TABLE store_settings DROP CONSTRAINT IF EXISTS store_settings_id_check;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'store_settings_tenant_id_key') THEN
    ALTER TABLE store_settings ADD CONSTRAINT store_settings_tenant_id_key UNIQUE (tenant_id);
  END IF;
END $$;

DO $$
BEGIN
  ALTER TABLE stock_items DROP CONSTRAINT IF EXISTS stock_items_sku_key;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stock_items_tenant_sku_key') THEN
    ALTER TABLE stock_items ADD CONSTRAINT stock_items_tenant_sku_key UNIQUE (tenant_id, sku);
  END IF;

  ALTER TABLE service_areas DROP CONSTRAINT IF EXISTS service_areas_neighborhood_key;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'service_areas_tenant_neighborhood_key') THEN
    ALTER TABLE service_areas ADD CONSTRAINT service_areas_tenant_neighborhood_key UNIQUE (tenant_id, neighborhood);
  END IF;

  ALTER TABLE coupons DROP CONSTRAINT IF EXISTS coupons_code_key;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'coupons_tenant_code_key') THEN
    ALTER TABLE coupons ADD CONSTRAINT coupons_tenant_code_key UNIQUE (tenant_id, code);
  END IF;

  ALTER TABLE channel_integrations DROP CONSTRAINT IF EXISTS channel_integrations_provider_key;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'channel_integrations_tenant_provider_key') THEN
    ALTER TABLE channel_integrations ADD CONSTRAINT channel_integrations_tenant_provider_key UNIQUE (tenant_id, provider);
  END IF;

  ALTER TABLE channel_events DROP CONSTRAINT IF EXISTS channel_events_provider_external_event_id_key;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'channel_events_tenant_provider_event_key') THEN
    ALTER TABLE channel_events ADD CONSTRAINT channel_events_tenant_provider_event_key UNIQUE (tenant_id, provider, external_event_id);
  END IF;
END $$;

DROP INDEX IF EXISTS idx_orders_channel_ext_id;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_channel_ext_id
  ON orders(tenant_id, source_channel, external_order_id)
  WHERE external_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_tenant_status_created
  ON orders(tenant_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_items_tenant_name
  ON stock_items(tenant_id, name);
CREATE INDEX IF NOT EXISTS idx_menu_items_tenant_cat
  ON menu_items(tenant_id, category, name);
CREATE INDEX IF NOT EXISTS idx_service_areas_tenant_active
  ON service_areas(tenant_id, active, neighborhood);
CREATE INDEX IF NOT EXISTS idx_coupons_tenant_active
  ON coupons(tenant_id, active);
CREATE INDEX IF NOT EXISTS idx_price_suggestions_tenant_status
  ON price_suggestions(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_item
  ON stock_movements(tenant_id, stock_item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_channel_sync_tenant_status
  ON channel_sync_queue(tenant_id, status, created_at DESC);

-- ===== PROMPT 5: CATALOGO, CUSTOS E ESTOQUE (FASE 3) =====
CREATE TABLE IF NOT EXISTS menu_categories (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  name VARCHAR(80) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_menu_categories_tenant_sort
  ON menu_categories(tenant_id, active, sort_order, name);

ALTER TABLE menu_items
  ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES menu_categories(id) ON DELETE SET NULL;

DO $$
DECLARE
  rec RECORD;
  base_slug TEXT;
  candidate_slug TEXT;
  cat_id INTEGER;
  suffix INTEGER;
BEGIN
  FOR rec IN
    SELECT DISTINCT tenant_id, TRIM(category) AS cat_name
    FROM menu_items
    WHERE category IS NOT NULL AND TRIM(category) <> ''
  LOOP
    SELECT id INTO cat_id
    FROM menu_categories
    WHERE tenant_id = rec.tenant_id AND LOWER(name) = LOWER(rec.cat_name)
    LIMIT 1;

    IF cat_id IS NULL THEN
      base_slug := regexp_replace(
        lower(translate(rec.cat_name, 'áàãâäéèêëíìîïóòõôöúùûüçñÁÀÃÂÄÉÈÊËÍÌÎÏÓÒÕÔÖÚÙÛÜÇÑ', 'aaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn')),
        '[^a-z0-9]+',
        '-',
        'g'
      );
      base_slug := trim(both '-' from base_slug);
      IF base_slug = '' THEN
        base_slug := 'categoria';
      END IF;
      candidate_slug := left(base_slug, 90);
      suffix := 2;
      WHILE EXISTS (
        SELECT 1 FROM menu_categories WHERE tenant_id = rec.tenant_id AND slug = candidate_slug
      ) LOOP
        candidate_slug := left(base_slug, 85) || '-' || suffix;
        suffix := suffix + 1;
      END LOOP;

      INSERT INTO menu_categories (tenant_id, name, slug, sort_order, active)
      VALUES (rec.tenant_id, rec.cat_name, candidate_slug, 0, TRUE)
      ON CONFLICT (tenant_id, name) DO NOTHING
      RETURNING id INTO cat_id;

      IF cat_id IS NULL THEN
        SELECT id INTO cat_id
        FROM menu_categories
        WHERE tenant_id = rec.tenant_id AND name = rec.cat_name
        LIMIT 1;
      END IF;
    END IF;

    UPDATE menu_items
    SET category_id = cat_id
    WHERE tenant_id = rec.tenant_id
      AND category_id IS NULL
      AND LOWER(TRIM(category)) = LOWER(rec.cat_name);
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS menu_option_groups (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  menu_item_id INTEGER NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  description TEXT,
  required BOOLEAN NOT NULL DEFAULT FALSE,
  min_select INTEGER NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select INTEGER NOT NULL DEFAULT 1 CHECK (max_select >= 1),
  sort_order INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (min_select <= max_select)
);

CREATE INDEX IF NOT EXISTS idx_menu_option_groups_tenant_item
  ON menu_option_groups(tenant_id, menu_item_id, sort_order, id);

CREATE TABLE IF NOT EXISTS menu_option_items (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  option_group_id INTEGER NOT NULL REFERENCES menu_option_groups(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  price_delta NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (price_delta >= 0),
  available BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_menu_option_items_tenant_group
  ON menu_option_items(tenant_id, option_group_id, sort_order, id);

ALTER TABLE stock_items
  ADD COLUMN IF NOT EXISTS allow_negative_stock BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE stock_items
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE stock_items
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_stock_items_tenant_active
  ON stock_items(tenant_id, active, name);

ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS origin VARCHAR(40) NOT NULL DEFAULT 'MANUAL';
ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS actor_name VARCHAR(120);
ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS balance_before NUMERIC(12, 3);
ALTER TABLE stock_movements
  ADD COLUMN IF NOT EXISTS balance_after NUMERIC(12, 3);

DO $$
DECLARE
  del_type "char";
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'stock_movements_movement_type_check'
  ) THEN
    ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_movement_type_check;
  END IF;
  ALTER TABLE stock_movements
    ADD CONSTRAINT stock_movements_movement_type_check
    CHECK (movement_type IN ('IN', 'OUT', 'LOSS', 'ADJUSTMENT', 'ORDER_DEDUCTION', 'ORDER_RETURN'));

  SELECT confdeltype INTO del_type
  FROM pg_constraint
  WHERE conname = 'stock_movements_stock_item_id_fkey'
  LIMIT 1;

  IF del_type IS DISTINCT FROM 'r' THEN
    IF del_type IS NOT NULL THEN
      ALTER TABLE stock_movements DROP CONSTRAINT stock_movements_stock_item_id_fkey;
    END IF;
    ALTER TABLE stock_movements
      ADD CONSTRAINT stock_movements_stock_item_id_fkey
      FOREIGN KEY (stock_item_id) REFERENCES stock_items(id) ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_type_created
  ON stock_movements(tenant_id, movement_type, created_at DESC);

ALTER TABLE stock_items DROP CONSTRAINT IF EXISTS stock_items_tenant_sku_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_stock_items_tenant_active_sku
  ON stock_items(tenant_id, sku)
  WHERE sku IS NOT NULL AND active = TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_menu_categories_tenant_lower_name
  ON menu_categories(tenant_id, LOWER(name));

-- ===== PHASE 4: ORDERS, STATE MACHINE, SNAPSHOTS & IDEMPOTENCY =====
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS fulfillment_type VARCHAR(20) NOT NULL DEFAULT 'DELIVERY'
    CHECK (fulfillment_type IN ('DELIVERY', 'PICKUP'));
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS payment_status VARCHAR(30) NOT NULL DEFAULT 'AGUARDANDO_PAGAMENTO'
    CHECK (payment_status IN ('AGUARDANDO_PAGAMENTO', 'APROVADO', 'RECUSADO', 'ESTORNADO', 'CANCELADO'));
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(120);
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS request_fingerprint VARCHAR(64);
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_tenant_idempotency_key
  ON orders(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_tenant_fingerprint_created
  ON orders(tenant_id, request_fingerprint, created_at DESC)
  WHERE request_fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_tenant_status_created
  ON orders(tenant_id, status, created_at DESC);

ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS item_description_snapshot TEXT;
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS base_unit_price_snapshot NUMERIC(12, 2);
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS options_snapshot_json JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS options_total_snapshot NUMERIC(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE order_items
  ADD COLUMN IF NOT EXISTS notes TEXT;

CREATE TABLE IF NOT EXISTS order_status_history (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status VARCHAR(30),
  to_status VARCHAR(30) NOT NULL CHECK (to_status IN ('PENDENTE', 'CONFIRMADO', 'EM_PREPARO', 'SAIU_ENTREGA', 'ENTREGUE', 'CANCELADO')),
  reason TEXT,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name VARCHAR(120) NOT NULL DEFAULT 'Sistema',
  source VARCHAR(30) NOT NULL DEFAULT 'OPERACAO',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_status_history_tenant_order
  ON order_status_history(tenant_id, order_id, created_at ASC, id ASC);

INSERT INTO order_status_history (tenant_id, order_id, from_status, to_status, reason, actor_name, source, created_at)
SELECT o.tenant_id, o.id, NULL, o.status, NULL, 'Sistema', COALESCE(o.source_channel, 'DOCIE'), o.created_at
FROM orders o
WHERE NOT EXISTS (
  SELECT 1 FROM order_status_history h WHERE h.order_id = o.id
);

-- ===== PHASE 5: PAYMENT GATEWAY (PAYMENT_PROVIDER / MERCADO PAGO) =====
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_payment_reference
  ON orders(payment_reference)
  WHERE payment_reference IS NOT NULL;

DO $$
DECLARE
  chk_name TEXT;
BEGIN
  FOR chk_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'orders'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%payment_status%'
  LOOP
    EXECUTE format('ALTER TABLE orders DROP CONSTRAINT %I', chk_name);
  END LOOP;

  ALTER TABLE orders
    ADD CONSTRAINT orders_payment_status_check
    CHECK (payment_status IN (
      'AGUARDANDO_PAGAMENTO',
      'APROVADO',
      'RECUSADO',
      'EXPIRADO',
      'ESTORNADO_PARCIAL',
      'ESTORNADO',
      'CANCELADO'
    ));
END $$;

CREATE TABLE IF NOT EXISTS payment_provider_configs (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  provider VARCHAR(40) NOT NULL CHECK (provider IN ('MERCADO_PAGO')),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  sandbox_mode BOOLEAN NOT NULL DEFAULT TRUE,
  pix_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  card_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  checkout_expiration_minutes INTEGER NOT NULL DEFAULT 30 CHECK (checkout_expiration_minutes >= 5 AND checkout_expiration_minutes <= 1440),
  fee_config_json JSONB NOT NULL DEFAULT '{"pixPct":0.99,"creditCardPct":4.98,"debitCardPct":1.99,"fixedFee":0,"settlementDaysPix":0,"settlementDaysCard":14,"notes":"Tarifas configuráveis por conta do vendedor (não fixas em código)."}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, provider)
);

INSERT INTO payment_provider_configs (tenant_id, provider, enabled, sandbox_mode)
VALUES (1, 'MERCADO_PAGO', FALSE, TRUE)
ON CONFLICT (tenant_id, provider) DO NOTHING;

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider VARCHAR(40) NOT NULL CHECK (provider IN ('MERCADO_PAGO')),
  internal_reference VARCHAR(64) UNIQUE NOT NULL,
  provider_preference_id VARCHAR(120),
  provider_payment_id VARCHAR(120),
  checkout_url TEXT,
  sandbox_mode BOOLEAN NOT NULL DEFAULT TRUE,
  status VARCHAR(30) NOT NULL DEFAULT 'AGUARDANDO_PAGAMENTO'
    CHECK (status IN (
      'AGUARDANDO_PAGAMENTO',
      'APROVADO',
      'RECUSADO',
      'EXPIRADO',
      'ESTORNADO_PARCIAL',
      'ESTORNADO',
      'CANCELADO'
    )),
  provider_status VARCHAR(60),
  provider_status_detail VARCHAR(120),
  payment_method_type VARCHAR(40),
  payment_method_id VARCHAR(40),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  refunded_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  fee_amount NUMERIC(12, 2),
  net_amount NUMERIC(12, 2),
  currency VARCHAR(10) NOT NULL DEFAULT 'BRL',
  expires_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  provider_updated_at TIMESTAMPTZ,
  last_event_at TIMESTAMPTZ,
  idempotency_key VARCHAR(120),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_tenant_order
  ON payments(tenant_id, order_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_provider_payment_id
  ON payments(provider, provider_payment_id)
  WHERE provider_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_tenant_idempotency
  ON payments(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_attempts (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  payment_id INTEGER REFERENCES payments(id) ON DELETE CASCADE,
  order_id INTEGER REFERENCES orders(id) ON DELETE CASCADE,
  provider VARCHAR(40) NOT NULL,
  action VARCHAR(40) NOT NULL,
  status VARCHAR(20) NOT NULL CHECK (status IN ('SUCCESS', 'FAILED', 'REJECTED', 'DUPLICATE')),
  http_status INTEGER,
  error_code VARCHAR(80),
  error_message TEXT,
  sanitized_meta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_attempts_payment
  ON payment_attempts(tenant_id, payment_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_refunds (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  payment_id INTEGER NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider VARCHAR(40) NOT NULL,
  provider_refund_id VARCHAR(120),
  idempotency_key VARCHAR(120),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  reason TEXT,
  status VARCHAR(30) NOT NULL DEFAULT 'APPROVED',
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_name VARCHAR(120) NOT NULL DEFAULT 'Sistema',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_refunds_tenant_idem
  ON payment_refunds(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payment_refunds_provider_id
  ON payment_refunds(provider, provider_refund_id)
  WHERE provider_refund_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  provider VARCHAR(40) NOT NULL,
  event_key VARCHAR(180) NOT NULL,
  external_event_id VARCHAR(120),
  external_resource_id VARCHAR(120),
  request_id VARCHAR(120),
  topic VARCHAR(60),
  action VARCHAR(80),
  signature_valid BOOLEAN NOT NULL DEFAULT FALSE,
  processing_status VARCHAR(30) NOT NULL DEFAULT 'RECEIVED'
    CHECK (processing_status IN ('RECEIVED', 'PROCESSED', 'DUPLICATE', 'IGNORED_OUT_OF_ORDER', 'FAILED', 'REJECTED')),
  sanitized_payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, event_key)
);

CREATE INDEX IF NOT EXISTS idx_payment_webhook_events_resource
  ON payment_webhook_events(provider, external_resource_id, created_at DESC);


-- ===== PHASE 6: EXTERNAL INTEGRATIONS & NOTIFICATIONS =====
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS customer_email VARCHAR(160);

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS address_zip VARCHAR(12);

CREATE TABLE IF NOT EXISTS integration_cache (
  cache_key VARCHAR(180) PRIMARY KEY,
  provider VARCHAR(40) NOT NULL,
  payload_json JSONB NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_integration_cache_expires
  ON integration_cache(expires_at);

CREATE TABLE IF NOT EXISTS external_integration_logs (
  id SERIAL PRIMARY KEY,
  tenant_id INTEGER NOT NULL DEFAULT 1 REFERENCES tenants(id),
  provider VARCHAR(40) NOT NULL,
  operation VARCHAR(60) NOT NULL,
  status VARCHAR(30) NOT NULL
    CHECK (status IN (
      'SUCCESS',
      'CACHE_HIT',
      'FALLBACK',
      'FAILED',
      'SKIPPED_UNCONFIGURED',
      'QUOTA_BLOCKED',
      'CIRCUIT_OPEN'
    )),
  http_status INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  cache_hit BOOLEAN NOT NULL DEFAULT FALSE,
  error_code VARCHAR(80),
  sanitized_meta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ext_int_logs_tenant_provider
  ON external_integration_logs(tenant_id, provider, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ext_int_logs_provider_status
  ON external_integration_logs(provider, status, created_at DESC);

-- ===== PHASE 7: STOCK ITEM PACKAGE WEIGHT & NETWORK NORMALIZATION =====
ALTER TABLE stock_items
  ADD COLUMN IF NOT EXISTS package_weight NUMERIC(12, 3)
    CHECK (package_weight IS NULL OR package_weight > 0);
ALTER TABLE stock_items
  ADD COLUMN IF NOT EXISTS package_weight_unit VARCHAR(10)
    CHECK (package_weight_unit IS NULL OR package_weight_unit IN ('g', 'kg', 'ml', 'L', 'un'));
