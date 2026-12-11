const jwt = require('jsonwebtoken');
const { registrarAuditoria } = require('../config/db');

const JWT_SECRET = process.env.JWT_SECRET || 'utxj_bdn_u3_secret_2026_aaron';

const VALID_ROLES = [
  'admin',
  'vendedor',
  'comprador',
  'soporte',
  'logistica',
  'auditor',
  'invitado'
];

function normalizeRole(rawRole) {
  if (!rawRole) return 'comprador';
  const r = String(rawRole).toLowerCase().trim();
  if (r.includes('admin')) return 'admin';
  if (r.includes('vend') || r.includes('sell') || r.includes('prov')) return 'vendedor';
  if (r.includes('sop') || r.includes('supp')) return 'soporte';
  if (r.includes('log') || r.includes('ship')) return 'logistica';
  if (r.includes('aud')) return 'auditor';
  if (r.includes('inv') || r.includes('guest')) return 'invitado';
  return VALID_ROLES.includes(r) ? r : 'comprador';
}

function verifyToken(req, res, next) {
  const authHeader = req.headers['authorization'] || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;

  if (!token) {
    return res.status(401).json({
      ok: false,
      error: 'Token JWT requerido en cabecera Authorization: Bearer <token>'
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({
      ok: false,
      error: 'Token JWT inválido o expirado',
      detail: err.message
    });
  }
}

function authorizeRoles(...allowedRoles) {
  return async (req, res, next) => {
    const userRole = normalizeRole(req.user?.role);
    if (userRole === 'admin' || allowedRoles.includes(userRole)) {
      return next();
    }

    await registrarAuditoria({
      operacion: req.method === 'GET' ? 'READ' : req.method === 'POST' ? 'CREATE' : req.method === 'DELETE' ? 'DELETE' : 'UPDATE',
      usuario: req.user?.email || 'desconocido',
      rol: userRole,
      ip: req.ip,
      entidad: req.baseUrl + req.path,
      descripcion: `Acceso denegado (403): rol '${userRole}' intentó acceder a recurso restringido para [${allowedRoles.join(', ')}]`,
      estado: 'DENIED',
      userId: req.user?.id || null
    });

    return res.status(403).json({
      ok: false,
      error: `Acceso denegado para el rol '${userRole}'. Roles permitidos: ${allowedRoles.join(', ')}`
    });
  };
}

module.exports = { JWT_SECRET, VALID_ROLES, normalizeRole, verifyToken, authorizeRoles };