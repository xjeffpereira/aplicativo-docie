import { verifyToken } from '../services/authService.js';

export function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

  if (!token) {
    return res.status(401).json({ error: 'Autenticação necessária. Faça login como administrador.' });
  }

  const payload = verifyToken(token);
  if (!payload || payload.role !== 'ADMIN') {
    return res.status(403).json({ error: 'Sessão inválida ou sem permissão de administrador.' });
  }

  req.user = payload;
  next();
}
