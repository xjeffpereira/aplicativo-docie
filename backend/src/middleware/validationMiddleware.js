export const ALLOWED_PAYMENT_METHODS = Object.freeze(['PIX', 'CARTAO', 'DINHEIRO', 'OUTRO']);
export const ALLOWED_FULFILLMENT_TYPES = Object.freeze(['DELIVERY', 'PICKUP']);

function sendValidationError(res, req, message, details = []) {
  return res.status(400).json({
    error: message,
    code: 'VALIDATION_ERROR',
    details,
    requestId: req.requestId,
  });
}

function collectOrderItemsErrors(items) {
  const errors = [];
  if (!Array.isArray(items) || items.length === 0) {
    errors.push({ field: 'items', message: 'O carrinho deve conter ao menos 1 item.' });
    return errors;
  }
  if (items.length > 100) {
    errors.push({ field: 'items', message: 'Quantidade máxima de itens distintos excedida (máx. 100).' });
    return errors;
  }
  items.forEach((item, idx) => {
    const menuId = Number(item?.menuItemId);
    const qty = Number(item?.quantity);
    if (!Number.isInteger(menuId) || menuId <= 0) {
      errors.push({ field: `items[${idx}].menuItemId`, message: 'menuItemId deve ser inteiro positivo.' });
    }
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) {
      errors.push({ field: `items[${idx}].quantity`, message: 'quantity deve ser inteiro entre 1 e 100.' });
    }
    if (item?.selectedOptionIds !== undefined && item?.selectedOptionIds !== null) {
      if (!Array.isArray(item.selectedOptionIds)) {
        errors.push({
          field: `items[${idx}].selectedOptionIds`,
          message: 'selectedOptionIds deve ser uma lista de IDs numéricos.',
        });
      } else if (item.selectedOptionIds.length > 50) {
        errors.push({
          field: `items[${idx}].selectedOptionIds`,
          message: 'Máximo de 50 adicionais selecionados por item.',
        });
      } else {
        item.selectedOptionIds.forEach((optId, optIdx) => {
          const parsedOptId = Number(optId);
          if (!Number.isInteger(parsedOptId) || parsedOptId <= 0) {
            errors.push({
              field: `items[${idx}].selectedOptionIds[${optIdx}]`,
              message: 'Cada adicional selecionado deve ser um inteiro positivo.',
            });
          }
        });
      }
    }
    if (item?.notes !== undefined && item?.notes !== null) {
      if (typeof item.notes !== 'string' || item.notes.trim().length > 250) {
        errors.push({
          field: `items[${idx}].notes`,
          message: 'Observação do item deve ter no máximo 250 caracteres.',
        });
      }
    }
  });
  return errors;
}

export function validateLoginPayload(req, res, next) {
  const { email, password } = req.body || {};
  const details = [];

  if (typeof email !== 'string' || !email.trim() || !email.includes('@') || email.trim().length > 160) {
    details.push({ field: 'email', message: 'Informe um e-mail válido (máx. 160 caracteres).' });
  }
  if (typeof password !== 'string' || password.length === 0 || password.length > 200) {
    details.push({ field: 'password', message: 'Informe uma senha válida (máx. 200 caracteres).' });
  }

  if (details.length > 0) {
    return sendValidationError(res, req, 'E-mail e senha válidos são obrigatórios.', details);
  }
  return next();
}

export function validateOrderQuotePayload(req, res, next) {
  const body = req.body || {};
  const details = collectOrderItemsErrors(body.items);

  if (body.fulfillmentType !== undefined && body.fulfillmentType !== null && body.fulfillmentType !== '') {
    const ft = typeof body.fulfillmentType === 'string' ? body.fulfillmentType.trim().toUpperCase() : '';
    if (!ALLOWED_FULFILLMENT_TYPES.includes(ft)) {
      details.push({
        field: 'fulfillmentType',
        message: `fulfillmentType inválido. Use: ${ALLOWED_FULFILLMENT_TYPES.join(', ')}.`,
      });
    } else if (req.body && typeof req.body === 'object') {
      req.body.fulfillmentType = ft;
    }
  }

  if (body.serviceAreaId !== undefined && body.serviceAreaId !== null && body.serviceAreaId !== '') {
    const areaId = Number(body.serviceAreaId);
    if (!Number.isInteger(areaId) || areaId <= 0) {
      details.push({ field: 'serviceAreaId', message: 'serviceAreaId deve ser inteiro positivo.' });
    }
  }

  if (body.couponCode !== undefined && body.couponCode !== null) {
    if (typeof body.couponCode !== 'string' || body.couponCode.trim().length > 40) {
      details.push({ field: 'couponCode', message: 'couponCode deve ter no máximo 40 caracteres.' });
    }
  }

  if (body.paymentMethod !== undefined && body.paymentMethod !== null && body.paymentMethod !== '') {
    const pm = String(body.paymentMethod).trim().toUpperCase();
    if (!ALLOWED_PAYMENT_METHODS.includes(pm)) {
      details.push({
        field: 'paymentMethod',
        message: `paymentMethod inválido. Use: ${ALLOWED_PAYMENT_METHODS.join(', ')}.`,
      });
    }
  }

  if (details.length > 0) {
    return sendValidationError(res, req, details[0].message, details);
  }
  return next();
}

export function validateCreateOrderPayload(req, res, next) {
  const body = req.body || {};
  const details = collectOrderItemsErrors(body.items);

  const rawFulfillment = body.fulfillmentType ?? 'DELIVERY';
  const fulfillmentType = typeof rawFulfillment === 'string' ? rawFulfillment.trim().toUpperCase() : '';
  if (!ALLOWED_FULFILLMENT_TYPES.includes(fulfillmentType)) {
    details.push({
      field: 'fulfillmentType',
      message: `Tipo de atendimento inválido. Use: ${ALLOWED_FULFILLMENT_TYPES.join(', ')}.`,
    });
  } else if (req.body && typeof req.body === 'object') {
    req.body.fulfillmentType = fulfillmentType;
  }

  const customerName = typeof body.customerName === 'string' ? body.customerName.trim() : '';
  const customerPhone = typeof body.customerPhone === 'string' ? body.customerPhone.trim() : '';
  const addressStreet = typeof body.addressStreet === 'string' ? body.addressStreet.trim() : '';
  const addressNumber = typeof body.addressNumber === 'string' ? body.addressNumber.trim() : '';

  if (customerName.length < 2 || customerName.length > 140) {
    details.push({ field: 'customerName', message: 'Nome do cliente deve ter entre 2 e 140 caracteres.' });
  }
  if (customerPhone.length < 8 || customerPhone.length > 40) {
    details.push({ field: 'customerPhone', message: 'Telefone do cliente deve ter entre 8 e 40 caracteres.' });
  }

  if (fulfillmentType === 'DELIVERY') {
    const areaId = Number(body.serviceAreaId);
    if (!Number.isInteger(areaId) || areaId <= 0) {
      details.push({ field: 'serviceAreaId', message: 'Selecione um bairro de entrega válido.' });
    }

    if (addressStreet.length < 2 || addressStreet.length > 200) {
      details.push({ field: 'addressStreet', message: 'Rua deve ter entre 2 e 200 caracteres.' });
    }
    if (addressNumber.length < 1 || addressNumber.length > 30) {
      details.push({ field: 'addressNumber', message: 'Número do endereço deve ter entre 1 e 30 caracteres.' });
    }
  } else if (body.serviceAreaId !== undefined && body.serviceAreaId !== null && body.serviceAreaId !== '') {
    const areaId = Number(body.serviceAreaId);
    if (!Number.isInteger(areaId) || areaId <= 0) {
      details.push({ field: 'serviceAreaId', message: 'serviceAreaId deve ser inteiro positivo.' });
    }
  }

  const rawIdempotency = req.get?.('idempotency-key') ?? body.idempotencyKey;
  if (rawIdempotency !== undefined && rawIdempotency !== null && String(rawIdempotency).trim() !== '') {
    if (
      typeof rawIdempotency !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,120}$/.test(rawIdempotency.trim())
    ) {
      details.push({
        field: 'idempotencyKey',
        message: 'Idempotency-Key inválida (use 1 a 120 caracteres: letras, números, ., _, :, -).',
      });
    }
  }

  if (body.addressComplement !== undefined && body.addressComplement !== null) {
    if (typeof body.addressComplement !== 'string' || body.addressComplement.trim().length > 120) {
      details.push({ field: 'addressComplement', message: 'Complemento deve ter no máximo 120 caracteres.' });
    }
  }
  if (body.notes !== undefined && body.notes !== null) {
    if (typeof body.notes !== 'string' || body.notes.trim().length > 500) {
      details.push({ field: 'notes', message: 'Observações devem ter no máximo 500 caracteres.' });
    }
  }
  if (body.couponCode !== undefined && body.couponCode !== null) {
    if (typeof body.couponCode !== 'string' || body.couponCode.trim().length > 40) {
      details.push({ field: 'couponCode', message: 'Cupom deve ter no máximo 40 caracteres.' });
    }
  }
  if (body.customerEmail !== undefined && body.customerEmail !== null && String(body.customerEmail).trim() !== '') {
    const cleanEmail = typeof body.customerEmail === 'string' ? body.customerEmail.trim() : '';
    if (!cleanEmail || cleanEmail.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      details.push({
        field: 'customerEmail',
        message: 'Informe um e-mail válido (máx. 160 caracteres).',
      });
    }
  }
  if (body.addressZip !== undefined && body.addressZip !== null && String(body.addressZip).trim() !== '') {
    const cleanZip = typeof body.addressZip === 'string' ? body.addressZip.trim() : '';
    if (!/^\d{5}-?\d{3}$/.test(cleanZip)) {
      details.push({
        field: 'addressZip',
        message: 'Informe um CEP válido com 8 dígitos numéricos (ex.: 01001-000).',
      });
    }
  }

  const rawPm = body.paymentMethod ?? 'PIX';
  const pm = typeof rawPm === 'string' ? rawPm.trim().toUpperCase() : '';
  if (!ALLOWED_PAYMENT_METHODS.includes(pm)) {
    details.push({
      field: 'paymentMethod',
      message: `Forma de pagamento inválida. Use: ${ALLOWED_PAYMENT_METHODS.join(', ')}.`,
    });
  } else if (req.body && typeof req.body === 'object') {
    req.body.paymentMethod = pm;
  }

  if (details.length > 0) {
    return sendValidationError(res, req, details[0].message, details);
  }
  return next();
}

export function validateCouponPayload(req, res, next) {
  const { code, subtotal = 0 } = req.body || {};
  const details = [];

  if (typeof code !== 'string' || !code.trim() || code.trim().length > 40) {
    details.push({ field: 'code', message: 'Informe um código de cupom válido (máx. 40 caracteres).' });
  }
  const numericSubtotal = Number(subtotal);
  if (!Number.isFinite(numericSubtotal) || numericSubtotal < 0) {
    details.push({ field: 'subtotal', message: 'Subtotal deve ser um número não negativo.' });
  }

  if (details.length > 0) {
    return sendValidationError(res, req, details[0].message, details);
  }
  return next();
}

export function validateTrackOrderCode(req, res, next) {
  const raw = String(req.params?.orderCode || '').trim();
  if (!/^[A-Za-z0-9-]{3,32}$/.test(raw)) {
    return sendValidationError(res, req, 'Código do pedido inválido.', [
      { field: 'orderCode', message: 'Código do pedido deve conter entre 3 e 32 caracteres alfanuméricos.' },
    ]);
  }
  return next();
}
