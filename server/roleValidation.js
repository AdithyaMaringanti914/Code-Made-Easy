const ALLOWED_ROLES = Object.freeze(['developer', 'tester', 'deployer', 'beginner']);
const DEFAULT_ROLE = 'beginner';
const allowedRoleSet = new Set(ALLOWED_ROLES);

function sanitizeRole(input) {
  if (typeof input !== 'string') return null;
  const normalized = input.trim().toLowerCase();
  if (!normalized) return null;
  return normalized;
}

export function getAllowedRoles() {
  return ALLOWED_ROLES;
}

export function isValidRole(role) {
  const normalized = sanitizeRole(role);
  return Boolean(normalized && allowedRoleSet.has(normalized));
}

export function normalizeRole(role) {
  const normalized = sanitizeRole(role);
  if (!normalized || !allowedRoleSet.has(normalized)) return DEFAULT_ROLE;
  return normalized;
}

export function assertValidRole(role) {
  const normalized = sanitizeRole(role);
  if (!normalized || !allowedRoleSet.has(normalized)) {
    const error = new Error('invalid_role');
    error.code = 'invalid_role';
    throw error;
  }
  return normalized;
}
