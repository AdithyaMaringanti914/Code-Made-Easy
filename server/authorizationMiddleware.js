import jwt from 'jsonwebtoken';

const { JWT_ACCESS_SECRET } = process.env;

function getBearerToken(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim() || null;
}

function logAuthz(event, payload = {}) {
  console.warn('[authz]', { event, ...payload });
}

export function requireRole(allowedRoles = []) {
  const allowed = Array.isArray(allowedRoles) ? allowedRoles : [];
  const allowedSet = new Set(allowed);

  return (req, res, next) => {
    const token = getBearerToken(req);
    if (!token) {
      logAuthz('missing_token');
      return res.status(403).json({
        error: true,
        code: 'INSUFFICIENT_ROLE',
        message: 'User role does not have permission',
      });
    }
    if (!JWT_ACCESS_SECRET) {
      logAuthz('missing_secret');
      return res.status(403).json({
        error: true,
        code: 'INSUFFICIENT_ROLE',
        message: 'User role does not have permission',
      });
    }
    try {
      const payload = jwt.verify(token, JWT_ACCESS_SECRET);
      const role = payload?.role;
      if (!role) {
        logAuthz('missing_role_claim');
        return res.status(403).json({
          error: true,
          code: 'INSUFFICIENT_ROLE',
          message: 'User role does not have permission',
        });
      }
      if (allowedSet.size > 0 && !allowedSet.has(role)) {
        logAuthz('role_denied', { role });
        return res.status(403).json({
          error: true,
          code: 'INSUFFICIENT_ROLE',
          message: 'User role does not have permission',
        });
      }
      return next();
    } catch (error) {
      logAuthz('invalid_token', { reason: error?.name || 'invalid' });
      return res.status(403).json({
        error: true,
        code: 'INSUFFICIENT_ROLE',
        message: 'User role does not have permission',
      });
    }
  };
}
