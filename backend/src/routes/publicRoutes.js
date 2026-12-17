import { Router } from 'express';
import QRCode from 'qrcode';
import { createAuthenticate, extractAuthCredential, isAllowedOrigin } from '../middleware/authMiddleware.js';
import {
  validateCouponPayload,
  validateCreateOrderPayload,
  validateLoginPayload,
  validateOrderQuotePayload,
  validateTrackOrderCode,
} from '../middleware/validationMiddleware.js';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  signToken,
  verifyPassword,
  verifyToken,
} from '../services/authService.js';
import {
  getOptionGroupsByMenuItemIds,
  listCategories,
} from '../services/catalogService.js';
import { validateAndCalculateCoupon } from '../services/couponService.js';
import { createOrder, quoteOrder } from '../services/orderService.js';
import { dispatchOrderLifecycleEmail } from '../services/integrations/emailProvider.js';
import { BRAZIL_STATES, listMunicipalitiesByUf } from '../services/integrations/ibgeLocationProvider.js';
import { lookupCep } from '../services/integrations/postalCodeProvider.js';
import {
  createPaymentSession,
  getPublicPaymentConfig,
} from '../services/payments/paymentService.js';
import { generatePixCharge, getStorePixSettings } from '../services/pixService.js';
import { getPublicStoreProfile } from '../services/storeProfileService.js';
import { resolvePublicTenantId, resolveUserTenantMembership } from '../services/tenantService.js';

const passthrough = (_req, _res, next) => next();

export function createPublicRouter(db, options = {}) {
  const router = Router();
  const config = options.config || {};
  const fetcher = options.fetcher || globalThis.fetch;
  const revocationStore = options.revocationStore;
  const rateLimiters = options.rateLimiters || {};
  const getJwtSecret = () => config.jwtSecret;
  const authenticate = createAuthenticate({
    getJwtSecret,
    revocationStore,
    allowedOrigins: options.allowedOrigins,
  });

  async function handleLegacyHealthCheck(_req, res) {
    try {
      await db.query('SELECT 1');
      res.json({ ok: true, database: 'connected' });
    } catch {
      res.status(503).json({ ok: false, database: 'unavailable' });
    }
  }

  async function handleReadinessCheck(_req, res) {
    const startNs = process.hrtime.bigint();
    try {
      await db.query('SELECT 1');
      const dbLatencyMs =
        Math.round((Number(process.hrtime.bigint() - startNs) / 1e6) * 100) / 100;
      res.json({
        ok: true,
        status: 'ok',
        database: 'connected',
        dbLatencyMs,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        ok: false,
        status: 'degraded',
        database: 'unavailable',
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      });
    }
  }

  // Healthcheck (nunca expõe err.message interno)
  router.get('/health', handleLegacyHealthCheck);
  router.get('/health/ready', handleReadinessCheck);
  router.get('/health/live', (_req, res) => {
    res.json({
      ok: true,
      status: 'alive',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Admin / Staff Login
  router.post(
    '/auth/login',
    rateLimiters.login || passthrough,
    validateLoginPayload,
    async (req, res, next) => {
      try {
        const { email, password } = req.body || {};
        const { rows } = await db.query(
          `SELECT id, name, email, password_hash, role FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
          [email.trim()]
        );
        if (rows.length === 0 || !verifyPassword(password, rows[0].password_hash)) {
          return res.status(401).json({
            error: 'E-mail ou senha inválidos.',
            code: 'INVALID_CREDENTIALS',
            requestId: req.requestId,
          });
        }
        const user = rows[0];
        const membership = await resolveUserTenantMembership(db, user, req.body?.tenantId);
        const ttl = config.jwtTtlSeconds || 60 * 60 * 12;
        const token = signToken(
          {
            sub: user.id,
            email: user.email,
            name: user.name,
            role: membership.role,
            tenantId: membership.tenantId,
          },
          ttl,
          config.jwtSecret
        );
        res.setHeader(
          'Set-Cookie',
          buildSessionCookie(token, { maxAge: ttl, secure: Boolean(config.isProduction) })
        );
        res.json({
          token,
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: membership.role,
            tenantId: membership.tenantId,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Logout com revogação de sessão (jti)
  router.post('/auth/logout', async (req, res, next) => {
    try {
      const { token, source } = extractAuthCredential(req);
      if (source === 'cookie' && !isAllowedOrigin(req, options.allowedOrigins)) {
        return res.status(403).json({
          error: 'Origem não autorizada para encerrar sessão por cookie.',
          code: 'CSRF_REJECTED',
          requestId: req.requestId,
        });
      }
      if (token && revocationStore) {
        const payload = verifyToken(token, config.jwtSecret);
        if (payload?.jti) {
          await revocationStore.revoke(payload.jti, payload.exp);
        }
      }
      res.setHeader(
        'Set-Cookie',
        buildClearSessionCookie({ secure: Boolean(config.isProduction) })
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // Sessão autenticada atual
  router.get('/auth/me', authenticate, (req, res) => {
    res.json({
      user: {
        id: req.user.sub,
        email: req.user.email,
        name: req.user.name,
        role: req.user.role,
        tenantId: req.user.tenantId ?? 1,
      },
    });
  });

  // Public Store Profile & Theme Configuration
  router.get('/store-profile', async (req, res, next) => {
    try {
      const tenantId = await resolvePublicTenantId(db, req, config);
      const profile = await getPublicStoreProfile(db, tenantId);
      res.json({ profile });
    } catch (err) {
      next(err);
    }
  });

  // Active Categories for public storefront
  router.get('/categories', async (req, res, next) => {
    try {
      const tenantId = await resolvePublicTenantId(db, req, config);
      const categories = await listCategories(db, tenantId, { onlyActive: true });
      res.json({ categories });
    } catch (err) {
      next(err);
    }
  });

  // Public Menu (only items available or all with availability badge so customers see catalog)
  router.get('/menu', async (req, res, next) => {
    try {
      const tenantId = await resolvePublicTenantId(db, req, config);
      const { category, search } = req.query;
      const params = [tenantId];
      const conditions = ['tenant_id = $1'];

      if (category && category !== 'Todos') {
        params.push(category);
        conditions.push(`category = $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        conditions.push(`(name ILIKE $${params.length} OR COALESCE(description, '') ILIKE $${params.length})`);
      }

      const whereClause = `WHERE ${conditions.join(' AND ')}`;
      const { rows } = await db.query(
        `SELECT id, name, category, category_id, description, sale_price, prepared_quantity, image_url, available, featured
         FROM menu_items
         ${whereClause}
         ORDER BY featured DESC, available DESC, category ASC, name ASC`,
        params
      );

      const optionGroupsMap =
        rows.length > 0
          ? await getOptionGroupsByMenuItemIds(
              db,
              rows.map((r) => r.id),
              tenantId,
              { onlyActive: true }
            )
          : new Map();

      res.json({
        items: rows.map((item) => ({
          ...item,
          optionGroups: optionGroupsMap.get(item.id) || [],
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Active Service Areas (neighborhoods) for delivery fee calculation
  router.get('/service-areas', async (req, res, next) => {
    try {
      const tenantId = await resolvePublicTenantId(db, req, config);
      const { rows } = await db.query(
        `SELECT id, neighborhood, city, delivery_fee, free_shipping_min_order, estimated_minutes, notes
         FROM service_areas
         WHERE active = TRUE AND tenant_id = $1
         ORDER BY neighborhood ASC`,
        [tenantId]
      );
      res.json({ areas: rows });
    } catch (err) {
      next(err);
    }
  });

  // Validate coupon for cart subtotal
  router.post(
    '/coupons/validate',
    rateLimiters.coupons || passthrough,
    validateCouponPayload,
    async (req, res, next) => {
      try {
        const tenantId = await resolvePublicTenantId(db, req, config);
        const { code, subtotal = 0 } = req.body || {};
        const result = await validateAndCalculateCoupon(db, code, Number(subtotal), tenantId);
        if (!result.valid) {
          return res.status(400).json({ valid: false, error: result.error, code: 'INVALID_COUPON' });
        }
        res.json({
          valid: true,
          code: result.coupon.code,
          description: result.coupon.description,
          discountType: result.coupon.discount_type,
          discountValue: result.coupon.discount_value,
          discountAmount: result.discountAmount,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Quote cart totals (subtotal + delivery fee - coupon discount) + live PIX preview when PIX selected
  router.post('/orders/quote', validateOrderQuotePayload, async (req, res, next) => {
    try {
      const tenantId = await resolvePublicTenantId(db, req, config);
      const body = req.body || {};
      const quote = await quoteOrder(db, { ...body, tenantId });

      let pix = null;
      if (body.paymentMethod === 'PIX' && quote.total > 0) {
        const settings = await getStorePixSettings(db, tenantId);
        if (settings?.pix_enabled && settings?.pix_key) {
          pix = await generatePixCharge({
            pixKey: settings.pix_key,
            keyType: settings.pix_key_type,
            merchantName: settings.pix_merchant_name || settings.store_name,
            merchantCity: settings.pix_merchant_city,
            amount: quote.total,
            txid: 'SACOLA',
            description: 'Pedido Docie',
          });
        }
      }

      res.json({
        fulfillmentType: quote.fulfillmentType,
        items: quote.items.map((line) => ({
          menuItemId: line.menuItem.id,
          name: line.menuItem.name,
          baseUnitPrice: line.baseUnitPrice,
          optionsTotal: line.optionsTotal,
          unitPrice: line.unitPrice,
          quantity: line.quantity,
          lineTotal: line.lineTotal,
          optionsSnapshot: line.optionsSnapshot,
          notes: line.notes,
        })),
        subtotal: quote.subtotal,
        deliveryFee: quote.deliveryFee,
        freeShippingApplied: quote.freeShippingApplied,
        discountAmount: quote.discountAmount,
        couponError: quote.couponError,
        couponApplied: quote.coupon
          ? { code: quote.coupon.code, description: quote.coupon.description }
          : null,
        total: quote.total,
        serviceArea: quote.serviceArea,
        pix,
      });
    } catch (err) {
      next(err);
    }
  });

  // Create customer order (with Idempotency-Key replay & duplicate guard)
  router.post(
    '/orders',
    rateLimiters.orders || passthrough,
    validateCreateOrderPayload,
    async (req, res, next) => {
      try {
        const tenantId = await resolvePublicTenantId(db, req, config);
        const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || null;
        const order = await createOrder(db, req.body || {}, tenantId, { idempotencyKey });
        if (order.idempotentReplay) {
          res.setHeader('X-Idempotent-Replay', 'true');
          return res.status(200).json({ order, idempotentReplay: true });
        }
        if (order.customer_email) {
          await dispatchOrderLifecycleEmail(
            db,
            { eventType: 'ORDER_CREATED', order, tenantId },
            { config, fetcher }
          );
        }
        return res.status(201).json({ order, idempotentReplay: false });
      } catch (err) {
        next(err);
      }
    }
  );

  // Track order by code (customer view - projeção mínima sem PII por LGPD)
  router.get(
    '/orders/track/:orderCode',
    rateLimiters.track || passthrough,
    validateTrackOrderCode,
    async (req, res, next) => {
      try {
        const tenantId = await resolvePublicTenantId(db, req, config);
        const code = String(req.params.orderCode || '').trim().toUpperCase();
        const { rows } = await db.query(
          `SELECT o.id, o.order_code, o.fulfillment_type, o.neighborhood_snapshot, o.payment_method,
                  o.payment_status, o.pix_payload, o.pix_txid, o.coupon_code_snapshot,
                  o.subtotal, o.delivery_fee, o.discount_amount, o.total,
                  o.status, o.created_at, o.updated_at, sa.estimated_minutes
           FROM orders o
           LEFT JOIN service_areas sa ON sa.id = o.service_area_id
           WHERE UPPER(o.order_code) = $1 AND o.tenant_id = $2
           LIMIT 1`,
          [code, tenantId]
        );
        if (rows.length === 0) {
          return res.status(404).json({
            error: 'Pedido não encontrado. Verifique o código informado.',
            code: 'ORDER_NOT_FOUND',
            requestId: req.requestId,
          });
        }
        const row = rows[0];
        const { rows: items } = await db.query(
          `SELECT id, item_name_snapshot, base_unit_price_snapshot, options_snapshot_json,
                  options_total_snapshot, unit_price_snapshot, quantity, line_total
           FROM order_items
           WHERE order_id = $1
           ORDER BY id`,
          [row.id]
        );

        const { rows: statusHistory } = await db.query(
          `SELECT id, from_status, to_status, created_at
           FROM order_status_history
           WHERE order_id = $1 AND tenant_id = $2
           ORDER BY created_at ASC, id ASC`,
          [row.id, tenantId]
        );

        const { rows: latestPayRows } = await db.query(
          `SELECT id, provider, status, sandbox_mode, checkout_url, expires_at, paid_at, created_at
           FROM payments
           WHERE order_id = $1 AND tenant_id = $2
           ORDER BY created_at DESC, id DESC
           LIMIT 1`,
          [row.id, tenantId]
        );
        const rawLatestPay = latestPayRows[0] || null;
        const payExpired =
          rawLatestPay?.expires_at && new Date(rawLatestPay.expires_at).getTime() <= Date.now();
        const latestPayment = rawLatestPay
          ? {
              id: rawLatestPay.id,
              provider: rawLatestPay.provider,
              status: rawLatestPay.status,
              sandboxMode: Boolean(rawLatestPay.sandbox_mode),
              checkoutUrl:
                rawLatestPay.status === 'AGUARDANDO_PAGAMENTO' && !payExpired
                  ? rawLatestPay.checkout_url || null
                  : null,
              expiresAt: rawLatestPay.expires_at || null,
              paidAt: rawLatestPay.paid_at || null,
              createdAt: rawLatestPay.created_at,
            }
          : null;

        let pix = null;
        if (row.status === 'PENDENTE' && row.payment_method === 'PIX' && row.pix_payload) {
          const settings = await getStorePixSettings(db, tenantId);
          const qrCodeDataUrl = await QRCode.toDataURL(row.pix_payload, {
            width: 260,
            margin: 2,
            errorCorrectionLevel: 'M',
          });
          pix = {
            payload: row.pix_payload,
            qrCodeDataUrl,
            txid: row.pix_txid,
            pixKey: settings.pix_key,
            merchantName: settings.pix_merchant_name,
            amount: Number(row.total),
          };
        }

        const fulfillmentType = row.fulfillment_type || 'DELIVERY';
        const deliverySummary =
          fulfillmentType === 'PICKUP'
            ? 'Retirada no balcão'
            : row.neighborhood_snapshot
            ? `Entrega em ${row.neighborhood_snapshot}`
            : 'Entrega';

        res.json({
          order: {
            id: row.id,
            order_code: row.order_code,
            fulfillment_type: fulfillmentType,
            neighborhood_snapshot: row.neighborhood_snapshot,
            delivery_summary: deliverySummary,
            payment_method: row.payment_method,
            payment_status: row.payment_status || (row.status === 'CANCELADO' ? 'CANCELADO' : 'AGUARDANDO_PAGAMENTO'),
            coupon_code_snapshot: row.coupon_code_snapshot,
            subtotal: row.subtotal,
            delivery_fee: row.delivery_fee,
            discount_amount: row.discount_amount,
            total: row.total,
            status: row.status,
            estimated_minutes: fulfillmentType === 'PICKUP' ? null : row.estimated_minutes,
            created_at: row.created_at,
            updated_at: row.updated_at,
            items: items.map((it) => ({
              id: it.id,
              item_name_snapshot: it.item_name_snapshot,
              base_unit_price_snapshot: it.base_unit_price_snapshot ?? it.unit_price_snapshot,
              options_snapshot_json: Array.isArray(it.options_snapshot_json)
                ? it.options_snapshot_json
                : [],
              options_total_snapshot: Number(it.options_total_snapshot || 0),
              unit_price_snapshot: it.unit_price_snapshot,
              quantity: it.quantity,
              line_total: it.line_total,
            })),
            statusHistory,
            latestPayment,
            pix,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // On-demand postal code lookup (ViaCEP + cache + tenant service area match)
  router.get('/lookup/cep/:cep', rateLimiters.cepLookup || passthrough, async (req, res, next) => {
    try {
      const tenantId = await resolvePublicTenantId(db, req, config);
      const result = await lookupCep(db, req.params.cep, { tenantId, config, fetcher });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // Static Brazilian states list & cached IBGE municipalities lookup
  router.get('/locations/states', (_req, res) => {
    res.json({ states: BRAZIL_STATES });
  });

  router.get(
    '/locations/states/:uf/municipalities',
    rateLimiters.locations || passthrough,
    async (req, res, next) => {
      try {
        const tenantId = await resolvePublicTenantId(db, req, config);
        const result = await listMunicipalitiesByUf(db, req.params.uf, {
          tenantId,
          config,
          fetcher,
        });
        res.json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  // Public payment gateway availability (no secrets or fees exposed)
  router.get('/payment-config', async (req, res, next) => {
    try {
      const tenantId = await resolvePublicTenantId(db, req, config);
      const paymentConfig = await getPublicPaymentConfig(db, tenantId, config);
      res.json({ paymentConfig });
    } catch (err) {
      next(err);
    }
  });

  // Create Checkout Pro payment session for a customer order
  router.post(
    '/orders/:orderCode/payment-session',
    rateLimiters.payments || passthrough,
    validateTrackOrderCode,
    async (req, res, next) => {
      try {
        const tenantId = await resolvePublicTenantId(db, req, config);
        const orderCode = String(req.params.orderCode || '').trim().toUpperCase();
        const idempotencyKey = req.get('idempotency-key') || req.body?.idempotencyKey || null;
        const result = await createPaymentSession(
          db,
          {
            orderCode,
            provider: req.body?.provider || config.paymentProvider || 'MERCADO_PAGO',
            idempotencyKey,
          },
          tenantId,
          { config, fetcher, publicView: true }
        );
        if (result.idempotentReplay) {
          res.setHeader('X-Idempotent-Replay', 'true');
          return res.status(200).json(result);
        }
        return res.status(201).json(result);
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
