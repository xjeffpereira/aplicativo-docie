import { Router } from 'express';
import QRCode from 'qrcode';
import { verifyPassword, signToken } from '../services/authService.js';
import { validateAndCalculateCoupon } from '../services/couponService.js';
import { createOrder, quoteOrder } from '../services/orderService.js';
import { generatePixCharge, getStorePixSettings } from '../services/pixService.js';
import { getPublicStoreProfile } from '../services/storeProfileService.js';

export function createPublicRouter(db) {
  const router = Router();

  // Healthcheck
  router.get('/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ ok: true, database: 'connected' });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Admin Login
  router.post('/auth/login', async (req, res, next) => {
    try {
      const { email, password } = req.body || {};
      if (!email || !password) {
        return res.status(400).json({ error: 'E-mail e senha são obrigatórios.' });
      }
      const { rows } = await db.query(
        `SELECT id, name, email, password_hash, role FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
        [email.trim()]
      );
      if (rows.length === 0 || !verifyPassword(password, rows[0].password_hash)) {
        return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
      }
      const user = rows[0];
      const token = signToken({ sub: user.id, email: user.email, name: user.name, role: user.role });
      res.json({
        token,
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
      });
    } catch (err) {
      next(err);
    }
  });

  // Public Store Profile & Theme Configuration
  router.get('/store-profile', async (_req, res, next) => {
    try {
      const profile = await getPublicStoreProfile(db);
      res.json({ profile });
    } catch (err) {
      next(err);
    }
  });

  // Public Menu (only items available or all with availability badge so customers see catalog)
  router.get('/menu', async (req, res, next) => {
    try {
      const { category, search } = req.query;
      const params = [];
      const conditions = [];

      if (category && category !== 'Todos') {
        params.push(category);
        conditions.push(`category = $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        conditions.push(`(name ILIKE $${params.length} OR COALESCE(description, '') ILIKE $${params.length})`);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const { rows } = await db.query(
        `SELECT id, name, category, description, sale_price, prepared_quantity, image_url, available, featured
         FROM menu_items
         ${whereClause}
         ORDER BY featured DESC, available DESC, category ASC, name ASC`,
        params
      );
      res.json({ items: rows });
    } catch (err) {
      next(err);
    }
  });

  // Active Service Areas (neighborhoods) for delivery fee calculation
  router.get('/service-areas', async (_req, res, next) => {
    try {
      const { rows } = await db.query(
        `SELECT id, neighborhood, city, delivery_fee, free_shipping_min_order, estimated_minutes, notes
         FROM service_areas
         WHERE active = TRUE
         ORDER BY neighborhood ASC`
      );
      res.json({ areas: rows });
    } catch (err) {
      next(err);
    }
  });

  // Validate coupon for cart subtotal
  router.post('/coupons/validate', async (req, res, next) => {
    try {
      const { code, subtotal = 0 } = req.body || {};
      const result = await validateAndCalculateCoupon(db, code, Number(subtotal));
      if (!result.valid) {
        return res.status(400).json({ valid: false, error: result.error });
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
  });

  // Quote cart totals (subtotal + delivery fee - coupon discount) + live PIX preview when PIX selected
  router.post('/orders/quote', async (req, res, next) => {
    try {
      const body = req.body || {};
      const quote = await quoteOrder(db, body);

      let pix = null;
      if (body.paymentMethod === 'PIX' && quote.total > 0) {
        const settings = await getStorePixSettings(db);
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

  // Create customer order
  router.post('/orders', async (req, res, next) => {
    try {
      const order = await createOrder(db, req.body || {});
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  });

  // Track order by code (customer view)
  router.get('/orders/track/:orderCode', async (req, res, next) => {
    try {
      const code = String(req.params.orderCode || '').trim().toUpperCase();
      const { rows } = await db.query(
        `SELECT o.*, sa.estimated_minutes
         FROM orders o
         LEFT JOIN service_areas sa ON sa.id = o.service_area_id
         WHERE UPPER(o.order_code) = $1
         LIMIT 1`,
        [code]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Pedido não encontrado. Verifique o código informado.' });
      }
      const order = rows[0];
      const { rows: items } = await db.query(
        `SELECT * FROM order_items WHERE order_id = $1 ORDER BY id`,
        [order.id]
      );

      let pix = null;
      if (order.payment_method === 'PIX' && order.pix_payload) {
        const settings = await getStorePixSettings(db);
        const qrCodeDataUrl = await QRCode.toDataURL(order.pix_payload, {
          width: 260,
          margin: 2,
          errorCorrectionLevel: 'M',
        });
        pix = {
          payload: order.pix_payload,
          qrCodeDataUrl,
          txid: order.pix_txid,
          pixKey: settings.pix_key,
          merchantName: settings.pix_merchant_name,
          amount: Number(order.total),
        };
      }

      res.json({ order: { ...order, items, pix } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
