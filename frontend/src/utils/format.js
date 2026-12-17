export function formatBRL(value) {
  const num = Number(value || 0);
  return num.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

export function formatDateTime(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ORDER_STATUS_META = {
  PENDENTE: { label: 'Pendente', color: 'badge-amber' },
  CONFIRMADO: { label: 'Confirmado', color: 'badge-blue' },
  EM_PREPARO: { label: 'Em Preparo', color: 'badge-purple' },
  SAIU_ENTREGA: { label: 'Saiu para Entrega', color: 'badge-teal' },
  ENTREGUE: { label: 'Entregue', color: 'badge-green' },
  CANCELADO: { label: 'Cancelado', color: 'badge-red' },
};

export const PAYMENT_STATUS_META = {
  AGUARDANDO_PAGAMENTO: { label: 'Pagamento pendente', color: 'badge-amber', tone: 'warning' },
  APROVADO: { label: 'Pagamento aprovado', color: 'badge-green', tone: 'success' },
  RECUSADO: { label: 'Pagamento recusado', color: 'badge-red', tone: 'danger' },
  EXPIRADO: { label: 'Pagamento expirado', color: 'badge-red', tone: 'danger' },
  ESTORNADO_PARCIAL: { label: 'Estorno parcial', color: 'badge-amber', tone: 'warning' },
  ESTORNADO: { label: 'Pagamento estornado', color: 'badge-neutral', tone: 'neutral' },
  CANCELADO: { label: 'Pagamento cancelado', color: 'badge-red', tone: 'danger' },
};

export const FULFILLMENT_TYPE_META = {
  DELIVERY: { label: 'Entrega', color: 'badge-neutral', tone: 'neutral' },
  PICKUP: { label: 'Retirada no balcão', color: 'badge-purple', tone: 'purple' },
};

export const SUGGESTION_TYPE_META = {
  COST_INCREASE: { label: 'Aumento de Custo', color: 'badge-red' },
  PROMO_OPPORTUNITY: { label: 'Promoção no Insumo', color: 'badge-green' },
  MARGIN_ALIGNMENT: { label: 'Ajuste de Margem', color: 'badge-amber' },
};
