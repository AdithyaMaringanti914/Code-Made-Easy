import express from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
import path from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import { OAuthApp } from '@octokit/oauth-app';
import { Octokit } from '@octokit/rest';
import { assertValidRole, normalizeRole } from './roleValidation.js';

const envCandidates = [
  path.join(process.cwd(), '.env'),
  path.join(process.cwd(), '.env.local'),
  path.join(process.cwd(), '..', '.env'),
  path.join(process.cwd(), '..', '.env.local'),
];
for (const candidate of envCandidates) {
  dotenv.config({ path: candidate });
}

const {
  DB_HOST,
  DB_USER,
  DB_PASSWORD,
  DB_NAME,
  DB_PORT,
  JWT_ACCESS_SECRET,
  JWT_REFRESH_SECRET,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GITHUB_CLIENT_ID,
  GITHUB_CLIENT_SECRET,
  AUTH_SERVER_PORT,
} = process.env;

const normalizeEnv = (value) => (typeof value === 'string' ? value.trim() : value);
const DB_HOST_T = normalizeEnv(DB_HOST);
const DB_USER_T = normalizeEnv(DB_USER);
const DB_PASSWORD_T = normalizeEnv(DB_PASSWORD);
const DB_NAME_T = normalizeEnv(DB_NAME);
const JWT_ACCESS_SECRET_T = normalizeEnv(JWT_ACCESS_SECRET);
const JWT_REFRESH_SECRET_T = normalizeEnv(JWT_REFRESH_SECRET);
const GOOGLE_CLIENT_ID_T = normalizeEnv(GOOGLE_CLIENT_ID);
const GOOGLE_CLIENT_SECRET_T = normalizeEnv(GOOGLE_CLIENT_SECRET);
const GITHUB_CLIENT_ID_T = normalizeEnv(GITHUB_CLIENT_ID);
const GITHUB_CLIENT_SECRET_T = normalizeEnv(GITHUB_CLIENT_SECRET);

const configErrors = [];
if (!DB_HOST_T || !DB_USER_T || !DB_NAME_T) {
  configErrors.push('Missing database configuration');
}
if (!JWT_ACCESS_SECRET_T || !JWT_REFRESH_SECRET_T) {
  configErrors.push('Missing JWT secrets');
}
const CONFIG_OK = configErrors.length === 0;
if (!CONFIG_OK) {
  console.error('[auth]', { level: 'ERROR', event: 'config_invalid', errors: configErrors });
}

const ACCESS_TTL_SECONDS = 15 * 60;
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const OAUTH_STATE_TTL_MS = 5 * 60 * 1000;
const OAUTH_STATE_CLEANUP_INTERVAL_MS = 60 * 1000;
const OAUTH_STATE_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const OAUTH_STATE_RATE_LIMIT_MAX = 10;
const TELEMETRY_URL = process.env.AUTH_TELEMETRY_URL || null;
const SIMULATE_SERVER_ERROR = process.env.AUTH_SIMULATE_SERVER_ERROR === '1';
const SIMULATE_TIMEOUT = process.env.AUTH_SIMULATE_TIMEOUT === '1';
const app = express();

const pool = CONFIG_OK
  ? mysql.createPool({
      host: DB_HOST_T,
      user: DB_USER_T,
      password: DB_PASSWORD_T,
      database: DB_NAME_T,
      port: DB_PORT ? Number(DB_PORT) : 3306,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
    })
  : null;

const googleClient = GOOGLE_CLIENT_ID_T && GOOGLE_CLIENT_SECRET_T
  ? new OAuth2Client(GOOGLE_CLIENT_ID_T, GOOGLE_CLIENT_SECRET_T)
  : null;

const githubApp = GITHUB_CLIENT_ID_T && GITHUB_CLIENT_SECRET_T
  ? new OAuthApp({ clientType: 'oauth-app', clientId: GITHUB_CLIENT_ID_T, clientSecret: GITHUB_CLIENT_SECRET_T })
  : null;

app.use(express.json({ limit: '1mb' }));
const diagnostics = {
  startedAt: Date.now(),
  counters: {
    requests: 0,
    signup: 0,
    login: 0,
    oauthState: 0,
    oauthGoogle: 0,
    oauthGithub: 0,
    refresh: 0,
    logout: 0,
  },
  lastError: null,
  lastErrorAt: null,
};

function recordError(error, context) {
  const message = error instanceof Error ? error.message : String(error);
  diagnostics.lastError = { message, context };
  diagnostics.lastErrorAt = new Date().toISOString();
}

async function emitTelemetry(event) {
  if (!TELEMETRY_URL) return;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    await fetch(TELEMETRY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      signal: controller.signal,
    });
    clearTimeout(timeout);
  } catch {
  }
}

app.use(async (req, res, next) => {
  diagnostics.counters.requests += 1;
  if (SIMULATE_TIMEOUT) {
    await new Promise((resolve) => setTimeout(resolve, 12000));
  }
  if (SIMULATE_SERVER_ERROR) {
    return res.status(503).json({ error: 'simulated_server_error' });
  }
  if (!CONFIG_OK && req.path !== '/health' && req.path !== '/auth/health') {
    return res.status(503).json({ error: 'config_invalid', details: configErrors });
  }
  return next();
});

const oauthStateStore = new Map();
const oauthRateLimitStore = new Map();

function getDeviceKey(req) {
  const userAgent = req.headers['user-agent'] || 'unknown';
  return `${req.ip || 'unknown'}:${userAgent}`;
}

function logOAuthState(event, payload = {}) {
  console.info('[oauth_state]', { event, ...payload });
}

function purgeExpiredStates() {
  const now = Date.now();
  let removed = 0;
  for (const [state, record] of oauthStateStore.entries()) {
    if (!record || record.expiresAt <= now) {
      oauthStateStore.delete(state);
      removed += 1;
    }
  }
  if (removed > 0) {
    logOAuthState('cleanup', { removed });
  }
}

const oauthStateStoreApi = {
  createState(deviceKey) {
    purgeExpiredStates();
    const state = crypto.randomBytes(24).toString('hex');
    oauthStateStore.set(state, {
      deviceKey,
      expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
      used: false,
    });
    logOAuthState('created', { deviceKey });
    return state;
  },
  validateState(deviceKey, state) {
    purgeExpiredStates();
    if (!state) return { ok: false, error: 'oauth_state_missing' };
    const record = oauthStateStore.get(state);
    if (!record) return { ok: false, error: 'oauth_state_mismatch' };
    if (record.deviceKey !== deviceKey) return { ok: false, error: 'oauth_state_mismatch' };
    if (record.expiresAt <= Date.now()) return { ok: false, error: 'oauth_state_expired' };
    if (record.used) return { ok: false, error: 'oauth_state_used' };
    return { ok: true };
  },
  consumeState(deviceKey, state) {
    const validation = this.validateState(deviceKey, state);
    if (!validation.ok) return validation;
    const record = oauthStateStore.get(state);
    if (!record) return { ok: false, error: 'oauth_state_mismatch' };
    record.used = true;
    logOAuthState('validated', { deviceKey });
    return { ok: true };
  },
  cleanupExpiredStates() {
    purgeExpiredStates();
  },
};

function sendOAuthStateError(res, code) {
  logOAuthState('rejected', { reason: code });
  return res.status(401).json({ error: code, message: 'oauth_state_invalid' });
}

function getRateLimitKey(req) {
  return getDeviceKey(req);
}

function checkRateLimit(req) {
  const key = getRateLimitKey(req);
  const now = Date.now();
  const record = oauthRateLimitStore.get(key) || { windowStart: now, count: 0 };
  if (now - record.windowStart >= OAUTH_STATE_RATE_LIMIT_WINDOW_MS) {
    record.windowStart = now;
    record.count = 0;
  }
  record.count += 1;
  oauthRateLimitStore.set(key, record);
  const allowed = record.count <= OAUTH_STATE_RATE_LIMIT_MAX;
  if (!allowed) {
    logOAuthState('rate_limited', { deviceKey: key });
  }
  return { allowed, remaining: Math.max(0, OAUTH_STATE_RATE_LIMIT_MAX - record.count) };
}

async function ensureSchema() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255),
      provider VARCHAR(50),
      provider_id VARCHAR(255),
      role VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS sessions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT,
      refresh_token VARCHAR(255),
      expires_at DATETIME,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
  `);
}

function sanitizeUser(user) {
  return {
    id: user.id,
    email: user.email,
    provider: user.provider || 'local',
    providerId: user.provider_id || user.providerId,
    role: user.role || 'developer',
    name: user.name || user.email?.split('@')[0],
    avatar: user.avatar || null,
  };
}

function hashRefreshToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user.id),
      email: user.email,
      role: user.role,
      provider: user.provider,
    },
    JWT_ACCESS_SECRET,
    { expiresIn: ACCESS_TTL_SECONDS },
  );
}

function createRefreshToken(user) {
  return jwt.sign(
    {
      sub: String(user.id),
      type: 'refresh',
      jti: crypto.randomUUID(),
    },
    JWT_REFRESH_SECRET,
    { expiresIn: Math.floor(REFRESH_TTL_MS / 1000) },
  );
}

async function findUserByEmail(email) {
  const [rows] = await pool.execute('SELECT * FROM users WHERE email = ?', [email]);
  return rows[0] || null;
}

async function findUserByProvider(provider, providerId) {
  const [rows] = await pool.execute('SELECT * FROM users WHERE provider = ? AND provider_id = ?', [provider, providerId]);
  return rows[0] || null;
}

async function findUserById(id) {
  const [rows] = await pool.execute('SELECT * FROM users WHERE id = ?', [id]);
  return rows[0] || null;
}

async function saveSession(userId, refreshToken) {
  const hash = hashRefreshToken(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  await pool.execute(
    'INSERT INTO sessions (user_id, refresh_token, expires_at) VALUES (?, ?, ?)',
    [userId, hash, expiresAt],
  );
  return { hash, expiresAt };
}

async function rotateSession(sessionId, refreshToken) {
  const hash = hashRefreshToken(refreshToken);
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS);
  await pool.execute(
    'UPDATE sessions SET refresh_token = ?, expires_at = ? WHERE id = ?',
    [hash, expiresAt, sessionId],
  );
}

async function deleteSessionByToken(refreshToken) {
  const hash = hashRefreshToken(refreshToken);
  await pool.execute('DELETE FROM sessions WHERE refresh_token = ?', [hash]);
}

async function issueTokens(user) {
  const accessToken = createAccessToken(user);
  const refreshToken = createRefreshToken(user);
  await saveSession(user.id, refreshToken);
  return {
    accessToken,
    refreshToken,
    tokenType: 'Bearer',
    expiresIn: ACCESS_TTL_SECONDS,
  };
}

async function upsertOAuthUser({ provider, providerId, email }) {
  const byProvider = await findUserByProvider(provider, providerId);
  if (byProvider) return byProvider;
  const byEmail = await findUserByEmail(email);
  if (byEmail) {
    await pool.execute(
      'UPDATE users SET provider = ?, provider_id = ? WHERE id = ?',
      [provider, providerId, byEmail.id],
    );
    return { ...byEmail, provider, provider_id: providerId, role: byEmail.role };
  }
  const resolvedRole = normalizeRole();
  const [result] = await pool.execute(
    'INSERT INTO users (email, password_hash, provider, provider_id, role) VALUES (?, ?, ?, ?, ?)',
    [email, null, provider, providerId, resolvedRole],
  );
  return { id: result.insertId, email, provider, provider_id: providerId, role: resolvedRole };
}

app.post('/auth/signup', async (req, res) => {
  diagnostics.counters.signup += 1;
  try {
    const { email, password, role } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'missing_credentials' });
    let resolvedRole = normalizeRole();
    if (role !== undefined && role !== null && role !== '') {
      try {
        resolvedRole = assertValidRole(role);
      } catch {
        void emitTelemetry({ type: 'auth_signup', ok: false, error: 'invalid_role' });
        return res.status(400).json({ error: 'invalid_role', message: 'invalid_role' });
      }
    }
    const existing = await findUserByEmail(email);
    if (existing) {
      void emitTelemetry({ type: 'auth_signup', ok: false, error: 'email_exists' });
      return res.status(409).json({ error: 'email_exists' });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const [result] = await pool.execute(
      'INSERT INTO users (email, password_hash, provider, provider_id, role) VALUES (?, ?, ?, ?, ?)',
      [email, passwordHash, 'local', null, resolvedRole],
    );
    const user = { id: result.insertId, email, provider: 'local', provider_id: null, role: resolvedRole };
    const tokens = await issueTokens(user);
    void emitTelemetry({ type: 'auth_signup', ok: true, provider: 'local' });
    return res.json({ user: sanitizeUser(user), ...tokens });
  } catch (error) {
    recordError(error, 'auth_signup');
    void emitTelemetry({ type: 'auth_signup', ok: false, error: 'signup_failed' });
    return res.status(500).json({ error: 'signup_failed' });
  }
});

app.post('/auth/login', async (req, res) => {
  diagnostics.counters.login += 1;
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'missing_credentials' });
    const user = await findUserByEmail(email);
    if (!user || user.provider !== 'local' || !user.password_hash) {
      void emitTelemetry({ type: 'auth_login', ok: false, provider: 'local', error: 'invalid_credentials' });
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      void emitTelemetry({ type: 'auth_login', ok: false, provider: 'local', error: 'invalid_credentials' });
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    const tokens = await issueTokens(user);
    void emitTelemetry({ type: 'auth_login', ok: true, provider: 'local' });
    return res.json({ user: sanitizeUser(user), ...tokens });
  } catch (error) {
    recordError(error, 'auth_login');
    void emitTelemetry({ type: 'auth_login', ok: false, provider: 'local', error: 'login_failed' });
    return res.status(500).json({ error: 'login_failed' });
  }
});

app.post('/auth/oauth/state', (req, res) => {
  diagnostics.counters.oauthState += 1;
  const limit = checkRateLimit(req);
  if (!limit.allowed) {
    void emitTelemetry({ type: 'oauth_state', ok: false, error: 'oauth_state_rate_limited' });
    return res.status(429).json({ error: 'oauth_state_rate_limited', message: 'oauth_state_rate_limited' });
  }
  const state = oauthStateStoreApi.createState(getDeviceKey(req));
  void emitTelemetry({ type: 'oauth_state', ok: true });
  return res.json({ state, expiresIn: Math.floor(OAUTH_STATE_TTL_MS / 1000) });
});

app.post('/auth/oauth/google', async (req, res) => {
  diagnostics.counters.oauthGoogle += 1;
  try {
    if (!googleClient) {
      void emitTelemetry({ type: 'oauth_google', ok: false, provider: 'google', error: 'google_not_configured' });
      return res.status(500).json({ error: 'google_not_configured' });
    }
    const { code, redirectUri, state } = req.body || {};
    if (!code || !redirectUri) return res.status(400).json({ error: 'missing_code' });
    const stateCheck = oauthStateStoreApi.consumeState(getDeviceKey(req), state);
    if (!stateCheck.ok) return sendOAuthStateError(res, stateCheck.error);
    const { tokens } = await googleClient.getToken({ code, redirect_uri: redirectUri });
    if (!tokens?.id_token) return res.status(400).json({ error: 'missing_id_token' });
    const ticket = await googleClient.verifyIdToken({
      idToken: tokens.id_token,
      audience: GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    if (!payload?.sub || !payload?.email) return res.status(400).json({ error: 'missing_profile' });
    const providerUser = await upsertOAuthUser({
      provider: 'google',
      providerId: payload.sub,
      email: payload.email,
    });
    const tokensOut = await issueTokens(providerUser);
    void emitTelemetry({ type: 'oauth_google', ok: true, provider: 'google' });
    return res.json({
      user: {
        ...sanitizeUser(providerUser),
        name: payload.name || payload.email?.split('@')[0],
        avatar: payload.picture || null,
      },
      ...tokensOut,
      scope: tokens.scope || null,
    });
  } catch (error) {
    recordError(error, 'oauth_google');
    void emitTelemetry({ type: 'oauth_google', ok: false, provider: 'google', error: 'oauth_failed' });
    return res.status(500).json({ error: 'oauth_failed' });
  }
});

app.post('/auth/oauth/github', async (req, res) => {
  diagnostics.counters.oauthGithub += 1;
  try {
    if (!githubApp) {
      void emitTelemetry({ type: 'oauth_github', ok: false, provider: 'github', error: 'github_not_configured' });
      return res.status(500).json({ error: 'github_not_configured' });
    }
    const { code, state } = req.body || {};
    if (!code) return res.status(400).json({ error: 'missing_code' });
    const stateCheck = oauthStateStoreApi.consumeState(getDeviceKey(req), state);
    if (!stateCheck.ok) return sendOAuthStateError(res, stateCheck.error);
    const { authentication } = await githubApp.createToken({ code });
    const octokit = new Octokit({ auth: authentication.token });
    const { data: userData } = await octokit.request('GET /user');
    const { data: emails } = await octokit.request('GET /user/emails');
    const primaryEmail = emails.find((entry) => entry.primary && entry.verified) || emails.find((entry) => entry.verified);
    const email = primaryEmail?.email || userData.email || `${userData.login}@users.noreply.github.com`;
    const providerUser = await upsertOAuthUser({
      provider: 'github',
      providerId: String(userData.id),
      email,
    });
    const tokensOut = await issueTokens(providerUser);
    void emitTelemetry({ type: 'oauth_github', ok: true, provider: 'github' });
    return res.json({
      user: {
        ...sanitizeUser(providerUser),
        name: userData.name || userData.login,
        avatar: userData.avatar_url || null,
      },
      ...tokensOut,
    });
  } catch (error) {
    recordError(error, 'oauth_github');
    void emitTelemetry({ type: 'oauth_github', ok: false, provider: 'github', error: 'oauth_failed' });
    return res.status(500).json({ error: 'oauth_failed' });
  }
});

app.post('/auth/refresh', async (req, res) => {
  diagnostics.counters.refresh += 1;
  try {
    const { refreshToken } = req.body || {};
    if (!refreshToken) return res.status(400).json({ error: 'missing_refresh' });
    const payload = jwt.verify(refreshToken, JWT_REFRESH_SECRET);
    if (payload?.type !== 'refresh') return res.status(401).json({ error: 'invalid_refresh' });
    const hash = hashRefreshToken(refreshToken);
    const [rows] = await pool.execute('SELECT * FROM sessions WHERE refresh_token = ?', [hash]);
    const session = rows[0];
    if (!session) return res.status(401).json({ error: 'refresh_revoked' });
    if (new Date(session.expires_at).getTime() <= Date.now()) {
      await pool.execute('DELETE FROM sessions WHERE id = ?', [session.id]);
      return res.status(401).json({ error: 'refresh_expired' });
    }
    const user = await findUserById(session.user_id);
    if (!user) return res.status(401).json({ error: 'user_missing' });
    const accessToken = createAccessToken(user);
    const newRefreshToken = createRefreshToken(user);
    await rotateSession(session.id, newRefreshToken);
    void emitTelemetry({ type: 'auth_refresh', ok: true });
    return res.json({
      user: sanitizeUser(user),
      accessToken,
      refreshToken: newRefreshToken,
      tokenType: 'Bearer',
      expiresIn: ACCESS_TTL_SECONDS,
    });
  } catch (error) {
    recordError(error, 'auth_refresh');
    void emitTelemetry({ type: 'auth_refresh', ok: false, error: 'refresh_invalid' });
    return res.status(401).json({ error: 'refresh_invalid' });
  }
});

app.post('/auth/logout', async (req, res) => {
  diagnostics.counters.logout += 1;
  try {
    const { refreshToken } = req.body || {};
    if (!refreshToken) return res.status(400).json({ error: 'missing_refresh' });
    await deleteSessionByToken(refreshToken);
    void emitTelemetry({ type: 'auth_logout', ok: true });
    return res.json({ ok: true });
  } catch (error) {
    recordError(error, 'auth_logout');
    void emitTelemetry({ type: 'auth_logout', ok: false, error: 'logout_failed' });
    return res.status(500).json({ error: 'logout_failed' });
  }
});

const healthHandler = (_req, res) => res.json({
  ok: true,
  uptime: process.uptime(),
  diagnostics: {
    startedAt: diagnostics.startedAt,
    counters: diagnostics.counters,
    lastError: diagnostics.lastError,
    lastErrorAt: diagnostics.lastErrorAt,
  },
  config: {
    ok: CONFIG_OK,
    errors: configErrors,
  },
});
app.get('/health', healthHandler);
app.get('/auth/health', healthHandler);

if (CONFIG_OK) {
  await ensureSchema();
}
const port = AUTH_SERVER_PORT ? Number(AUTH_SERVER_PORT) : 4001;
app.listen(port, () => {
  console.log(`auth server listening on ${port}`);
  console.log(`auth health ready at http://localhost:${port}/health`);
  console.log(`auth health ready at http://localhost:${port}/auth/health`);
});

setInterval(() => {
  oauthStateStoreApi.cleanupExpiredStates();
}, OAUTH_STATE_CLEANUP_INTERVAL_MS);
