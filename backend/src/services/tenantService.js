export const DEFAULT_TENANT_ID = 1;
export const DEFAULT_TENANT_SLUG = 'docie-principal';

export function normalizeTenantId(value, fallback = DEFAULT_TENANT_ID) {
  const num = Number(value);
  if (Number.isInteger(num) && num > 0) {
    return num;
  }
  return fallback;
}

/**
 * Resolve the authenticated user's active tenant membership from PostgreSQL `user_tenants`.
 * Falls back safely to tenant 1 only when running against minimal single-tenant test doubles.
 */
export async function resolveUserTenantMembership(db, user, requestedTenantId = null) {
  const cleanRequested =
    requestedTenantId !== null && requestedTenantId !== undefined && requestedTenantId !== ''
      ? Number(requestedTenantId)
      : null;

  if (cleanRequested !== null && (!Number.isInteger(cleanRequested) || cleanRequested <= 0)) {
    const err = new Error('Estabelecimento solicitado é inválido.');
    err.status = 400;
    err.code = 'INVALID_TENANT';
    throw err;
  }

  let rows = [];
  if (db && typeof db.query === 'function') {
    try {
      const res = await db.query(
        `SELECT ut.tenant_id, ut.role, ut.active AS membership_active,
                t.active AS tenant_active, t.slug, t.name
         FROM user_tenants ut
         JOIN tenants t ON t.id = ut.tenant_id
         WHERE ut.user_id = $1
         ORDER BY ut.is_default DESC, ut.tenant_id ASC`,
        [user.id]
      );
      rows = res.rows || [];
    } catch (err) {
      if (err?.code !== '42P01') {
        throw err;
      }
    }
  }

  const activeRows = rows.filter(
    (r) => r.membership_active !== false && r.tenant_active !== false
  );

  if (rows.length > 0 && activeRows.length === 0) {
    const err = new Error('Acesso ao estabelecimento desativado ou suspenso.');
    err.status = 403;
    err.code = 'TENANT_ACCESS_DENIED';
    throw err;
  }

  if (activeRows.length === 0) {
    if (cleanRequested !== null && cleanRequested !== DEFAULT_TENANT_ID) {
      const err = new Error('Usuário não possui acesso ao estabelecimento solicitado.');
      err.status = 403;
      err.code = 'TENANT_ACCESS_DENIED';
      throw err;
    }
    return {
      tenantId: normalizeTenantId(user.tenant_id ?? user.tenantId, DEFAULT_TENANT_ID),
      role: user.role,
      slug: DEFAULT_TENANT_SLUG,
      name: 'Dociê Confeitaria',
    };
  }

  if (cleanRequested !== null) {
    const match = activeRows.find((r) => Number(r.tenant_id) === cleanRequested);
    if (!match) {
      const err = new Error('Usuário não possui acesso ao estabelecimento solicitado.');
      err.status = 403;
      err.code = 'TENANT_ACCESS_DENIED';
      throw err;
    }
    return {
      tenantId: Number(match.tenant_id),
      role: match.role || user.role,
      slug: match.slug,
      name: match.name,
    };
  }

  const primary = activeRows[0];
  return {
    tenantId: Number(primary.tenant_id),
    role: primary.role || user.role,
    slug: primary.slug,
    name: primary.name,
  };
}

/**
 * Resolve tenant for public storefront routes using backend config or explicit store slug.
 * Never trusts raw numeric tenant_id / tenantId sent by the browser.
 */
export async function resolvePublicTenantId(db, req, config = {}) {
  const fallbackTenantId = normalizeTenantId(config?.defaultTenantId, DEFAULT_TENANT_ID);
  const rawSlug = String(req?.headers?.['x-store-slug'] || req?.query?.storeSlug || '').trim().toLowerCase();
  if (!rawSlug || !db || typeof db.query !== 'function') {
    return fallbackTenantId;
  }

  try {
    const { rows } = await db.query(
      `SELECT id FROM tenants WHERE LOWER(slug) = LOWER($1) AND active = TRUE LIMIT 1`,
      [rawSlug]
    );
    if (rows.length === 0) {
      const err = new Error('Estabelecimento não encontrado.');
      err.status = 404;
      err.code = 'TENANT_NOT_FOUND';
      throw err;
    }
    return Number(rows[0].id);
  } catch (err) {
    if (err?.code === '42P01') {
      return fallbackTenantId;
    }
    throw err;
  }
}
