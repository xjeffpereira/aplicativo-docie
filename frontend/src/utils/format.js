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

export const SUGGESTION_TYPE_META = {
  COST_INCREASE: { label: 'Aumento de Custo', color: 'badge-red' },
  PROMO_OPPORTUNITY: { label: 'Promoção no Insumo', color: 'badge-green' },
  MARGIN_ALIGNMENT: { label: 'Ajuste de Margem', color: 'badge-amber' },
};
