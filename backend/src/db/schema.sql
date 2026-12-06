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
