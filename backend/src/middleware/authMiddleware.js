import { SESSION_COOKIE_NAME, parseCookies, verifyToken } from '../services/authService.js';
import { DEFAULT_TENANT_ID } from '../services/tenantService.js';

export const ROLE_GROUPS = Object.freeze({
  STAFF: ['OWNER', 'ADMIN', 'MANAGER', 'OPERATOR'],
  MANAGEMENT: ['OWNER', 'ADMIN', 'MANAGER'],
  ADMIN_ONLY: ['OWNER', 'ADMIN'],
});

export function extractAuthCredential(req) {
  const authHeader = req.headers?.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, source: 'bearer' };
  }
  const cookies = parseCookies(req.headers?.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], source: 'cookie' };
  }
  return { token: null, source: null };
}

export function extractTokenFromRequest(req) {
  return extractAuthCredential(req).token;
}

export function isAllowedOrigin(req, allowedOrigins) {
  if (allowedOrigins === '*') return true;
  const allowlist = Array.isArray(allowedOrigins)
    ? allowedOrigins
    : typeof allowedOrigins === 'string' && allowedOrigins.trim()
    ? allowedOrigins.split(',').map((o) => o.trim()).filter(Boolean)
    : [];
  if (allowlist.includes('*')) return true;

  let origin = req.headers?.origin ? String(req.headers.origin).trim() : '';
  if (!origin && req.headers?.referer) {
    try {
      origin = new URL(String(req.headers.referer)).origin;
    } catch {
      return false;
    }
  }
  if (!origin) return false;
  return allowlist.includes(origin);
}

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function createAuthenticate({ getJwtSecret, revocationStore, allowedOrigins } = {}) {
  return async function authenticate(req, res, next) {
    try {
      const { token, source } = extractAuthCredential(req);
      if (!token) {
        return res.status(401).json({
          error: 'Autenticação necessária.',
          code: 'UNAUTHORIZED',
          requestId: req.requestId,
        });
      }

      const method = (req.method || 'GET').toUpperCase();
      if (source === 'cookie' && !SAFE_HTTP_METHODS.has(method) && !isAllowedOrigin(req, allowedOrigins)) {
        return res.status(403).json({
          error: 'Origem não autorizada para sessão por cookie.',
          code: 'CSRF_REJECTED',
          requestId: req.requestId,
        });
      }

      const secret = typeof getJwtSecret === 'function' ? getJwtSecret() : undefined;
      const payload = verifyToken(token, secret);
      if (!payload) {
        return res.status(401).json({
          error: 'Sessão inválida ou expirada.',
          code: 'SESSION_INVALID',
          requestId: req.requestId,
        });
      }

      if (payload.jti && revocationStore && (await revocationStore.isRevoked(payload.jti))) {
        return res.status(401).json({
          error: 'Sessão revogada. Faça login novamente.',
          code: 'SESSION_REVOKED',
          requestId: req.requestId,
        });
      }

      const tokenTenantId = Number(payload.tenantId ?? DEFAULT_TENANT_ID);
      if (!Number.isInteger(tokenTenantId) || tokenTenantId <= 0) {
        return res.status(401).json({
          error: 'Sessão sem contexto de estabelecimento válido.',
          code: 'SESSION_INVALID',
          requestId: req.requestId,
        });
      }

      req.user = { ...payload, tenantId: tokenTenantId };
      req.tenantId = tokenTenantId;
      req.authToken = token;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function requireRoles(allowedRoles = []) {
  return function authorizeRoles(req, res, next) {
    if (!req.user) {
      return res.status(401).json({
        error: 'Autenticação necessária.',
        code: 'UNAUTHORIZED',
        requestId: req.requestId,
      });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: 'Sem permissão para acessar este recurso.',
        code: 'FORBIDDEN',
        requestId: req.requestId,
      });
    }
    return next();
  };
}

export function requireSameTenant(resolveResourceTenantId) {
  return async function authorizeTenant(req, res, next) {
    try {
      if (!req.user) {
        return res.status(401).json({
          error: 'Autenticação necessária.',
          code: 'UNAUTHORIZED',
          requestId: req.requestId,
        });
      }
      const userTenantId = Number(req.user.tenantId ?? 1);
      const resourceTenantId = Number(await resolveResourceTenantId(req));
      if (!Number.isInteger(resourceTenantId) || userTenantId !== resourceTenantId) {
        return res.status(403).json({
          error: 'Acesso negado a recurso de outro estabelecimento.',
          code: 'TENANT_FORBIDDEN',
          requestId: req.requestId,
        });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function requireAdmin(req, res, next) {
  const token = extractTokenFromRequest(req);
  if (!token) {
    return res.status(401).json({
      error: 'Autenticação necessária. Faça login como administrador.',
      code: 'UNAUTHORIZED',
      requestId: req.requestId,
    });
  }

  const payload = verifyToken(token);
  if (!payload || !ROLE_GROUPS.ADMIN_ONLY.includes(payload.role)) {
    return res.status(403).json({
      error: 'Sessão inválida ou sem permissão de administrador.',
      code: 'FORBIDDEN',
      requestId: req.requestId,
    });
  }

  req.user = payload;
  req.authToken = token;
  return next();
}
