export type AppMode = 'store' | 'track' | 'ops' | 'admin';

export type UserRole = 'OWNER' | 'ADMIN' | 'MANAGER' | 'OPERATOR' | 'CUSTOMER';

export interface UserSession {
  id: number;
  name: string;
  email: string;
  role: UserRole;
  tenantId?: number;
}

export type OrderStatus =
  | 'PENDENTE'
  | 'CONFIRMADO'
  | 'EM_PREPARO'
  | 'SAIU_ENTREGA'
  | 'ENTREGUE'
  | 'CANCELADO';

export type OrderChannel = 'DOCIE' | 'IFOOD' | 'QUERO_DELIVERY';

export type FulfillmentType = 'DELIVERY' | 'PICKUP';

export type PaymentStatus =
  | 'AGUARDANDO_PAGAMENTO'
  | 'APROVADO'
  | 'RECUSADO'
  | 'ESTORNADO'
  | 'CANCELADO';

export interface OrderItemOptionSnapshot {
  optionGroupId?: number;
  groupName: string;
  optionItemId?: number;
  optionName: string;
  priceDelta: number | string;
}

export interface OrderStatusHistoryEntry {
  id: number;
  order_id?: number;
  from_status: OrderStatus | string | null;
  to_status: OrderStatus | string;
  reason?: string | null;
  actor_name?: string | null;
  source?: string | null;
  created_at: string;
}

export interface OrderItem {
  id: number | string;
  menu_item_id?: number;
  item_name_snapshot: string;
  item_description_snapshot?: string | null;
  base_unit_price_snapshot?: number | string | null;
  options_snapshot_json?: OrderItemOptionSnapshot[];
  options_total_snapshot?: number | string | null;
  quantity: number;
  unit_price_snapshot: number | string;
  line_total: number | string;
  notes?: string | null;
}

export interface Order {
  id: number;
  order_code: string;
  status: OrderStatus;
  fulfillment_type?: FulfillmentType;
  payment_status?: PaymentStatus;
  source_channel?: OrderChannel | string;
  external_display_id?: string | null;
  customer_name: string;
  customer_phone?: string | null;
  address_street?: string | null;
  address_number?: string | null;
  address_complement?: string | null;
  neighborhood_snapshot: string;
  delivery_summary?: string | null;
  estimated_minutes?: number | null;
  notes?: string | null;
  cancellation_reason?: string | null;
  payment_method: string;
  subtotal: number | string;
  delivery_fee: number | string;
  discount_amount: number | string;
  coupon_code_snapshot?: string | null;
  total: number | string;
  stock_conflict?: boolean;
  created_at: string;
  items?: OrderItem[];
  statusHistory?: OrderStatusHistoryEntry[];
  allowedNextStatuses?: OrderStatus[];
  pix?: {
    payload?: string;
    qr_code_data_url?: string;
    qrCodeDataUrl?: string;
    key_value?: string;
    merchant_name?: string;
    amount?: number;
  } | null;
}

export interface StoreProfile {
  store_name: string;
  store_type: string;
  store_subtitle?: string | null;
  store_description?: string | null;
  logo_url?: string | null;
  theme_preset?: string;
  theme_accent?: string | null;
  theme_radius?: string;
  theme_font_style?: string;
}

export type ToastType = 'info' | 'success' | 'error' | 'warning';

export interface ToastMessage {
  message: string;
  type?: ToastType;
}

export type ShowToastFn = (message: string, type?: ToastType) => void;
