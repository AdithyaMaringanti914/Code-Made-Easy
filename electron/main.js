import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import http from 'node:http';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { loadEncryptedAuth, saveEncryptedAuth } from './authStorageService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = !app.isPackaged;
const DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL || 'http://localhost:8080';

const allowedRootsByWebContentsId = new Map();
const permissionContextByWebContentsId = new Map();

const BOOTSTRAP_SCHEMA = {
  type: 'object',
  required: ['actorId', 'actorType', 'assignedRole'],
  properties: {
    actorId: { type: 'string' },
    actorType: { type: 'string' },
    assignedRole: { type: 'string' },
    metadata: { type: 'object' },
    source: { type: 'string' },
    executionChainId: { type: 'string' },
    contextIdentifier: { type: 'string' },
  },
};

const PRE_IDENTITY_COMMANDS = new Set([
  'app:health',
  'workspace:metadata',
  'auth:begin',
  'auth:current',
  'auth:logout',
  'auth:local-signup',
  'auth:local-login',
  'auth:save',
  'auth:load',
  'auth:clear',
  'window:minimize',
  'window:toggle-maximize',
  'window:close',
  'window:is-maximized',
]);

const AUTH_STORE_VERSION = 1;
const LOCAL_SESSION_DAYS = 30;
const OFFLINE_TOLERANCE_MS = 5 * 60 * 1000;
const HEALTH_CHECK_TIMEOUT_MS = 4000;
const HEALTH_CHECK_BASE_DELAY_MS = 400;
const HEALTH_CHECK_MAX_RETRIES = 4;
const AUTH_API_TIMEOUT_MS = 8000;
const AUTH_API_RETRY_BASE_DELAY_MS = 300;
const AUTH_API_MAX_RETRIES = 2;
const DEFAULT_OAUTH_CALLBACK_PORT = 17177;

const runtimeState = {
  env: {
    sources: [],
    conflicts: [],
  },
  config: {
    ok: false,
    errors: [],
    warnings: [],
    values: {},
  },
  authStatus: {
    online: false,
    checking: false,
    lastCheckedAt: null,
    latencyMs: null,
    errorType: null,
    message: null,
  },
};

function logEvent(level, event, payload = {}) {
  const entry = { level, event, ...payload };
  if (level === 'ERROR') {
    console.error('[auth]', entry);
  } else if (level === 'WARN') {
    console.warn('[auth]', entry);
  } else {
    console.info('[auth]', entry);
  }
}

async function loadDotEnv() {
  const baseEnv = new Map(Object.entries(process.env));
  const candidates = [
    path.join(__dirname, '..', '.env.local'),
    path.join(process.cwd(), '.env.local'),
    path.join(app.getAppPath(), '.env.local'),
    path.join(__dirname, '..', '.env'),
    path.join(process.cwd(), '.env'),
    path.join(app.getAppPath(), '.env'),
  ];
  for (const candidate of candidates) {
    try {
      const raw = await fs.readFile(candidate, 'utf8');
      const lines = raw.split(/\r?\n/);
      let loaded = false;
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const sep = trimmed.indexOf('=');
        if (sep <= 0) continue;
        const key = trimmed.slice(0, sep).trim();
        const value = trimmed.slice(sep + 1).trim();
        if (!key) continue;
        const existing = process.env[key];
        if (existing !== undefined) {
          if (existing !== value) runtimeState.env.conflicts.push({ key, source: candidate });
          continue;
        }
        process.env[key] = value;
        loaded = true;
      }
      if (loaded) runtimeState.env.sources.push(candidate);
    } catch {
    }
  }
  if (runtimeState.env.sources.length === 0) {
    runtimeState.env.sources.push('process.env');
  }
  logEvent('INFO', 'env_loaded', { sources: runtimeState.env.sources, conflicts: runtimeState.env.conflicts.length });
}

function resolveAuthApiBaseUrl() {
  return runtimeState.config.values.authApiBaseUrl ?? null;
}

function getSimulationConfig() {
  return {
    offline: process.env.AUTH_SIMULATE_OFFLINE === '1',
    timeout: process.env.AUTH_SIMULATE_TIMEOUT === '1',
    serverError: process.env.AUTH_SIMULATE_SERVER_ERROR === '1',
  };
}

function createAuthError({ type, code, message, status, cause }) {
  return { type, code, message, status, cause: cause ? String(cause) : undefined };
}

function broadcastAuthStatus(payload) {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send('auth-status', payload);
  }
}

function updateAuthStatus(next) {
  runtimeState.authStatus = { ...runtimeState.authStatus, ...next };
  broadcastAuthStatus(runtimeState.authStatus);
}

function isRetryableNetworkError(error) {
  if (!error) return false;
  if (error.name === 'AbortError') return true;
  const message = String(error.message || error);
  if (message.includes('fetch failed')) return true;
  if (message.includes('ECONNREFUSED') || message.includes('ENOTFOUND') || message.includes('ECONNRESET')) return true;
  return false;
}

function parseIsoTimestamp(value) {
  if (!value) return null;
  const ts = Date.parse(value);
  return Number.isNaN(ts) ? null : ts;
}

function isHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function validateConfig() {
  const requiredKeys = [
    'AUTH_API_BASE_URL',
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'GITHUB_CLIENT_ID',
    'GITHUB_CLIENT_SECRET',
    'OAUTH_CALLBACK_PORT',
  ];
  const errors = [];
  const warnings = [];
  const values = {};
  for (const key of requiredKeys) {
    const value = process.env[key];
    if (!value) errors.push(`${key} is missing`);
  }
  if (process.env.AUTH_API_BASE_URL && !isHttpUrl(process.env.AUTH_API_BASE_URL)) {
    errors.push('AUTH_API_BASE_URL must be a valid http(s) URL');
  }
  const portValue = Number(process.env.OAUTH_CALLBACK_PORT);
  if (process.env.OAUTH_CALLBACK_PORT && (!Number.isInteger(portValue) || portValue < 1 || portValue > 65535)) {
    errors.push('OAUTH_CALLBACK_PORT must be a valid port');
  }
  values.authApiBaseUrl = process.env.AUTH_API_BASE_URL ?? null;
  values.oauthCallbackPort = Number.isInteger(portValue) ? portValue : DEFAULT_OAUTH_CALLBACK_PORT;
  values.googleClientId = process.env.GOOGLE_CLIENT_ID ?? null;
  values.googleClientSecret = process.env.GOOGLE_CLIENT_SECRET ?? null;
  values.githubClientId = process.env.GITHUB_CLIENT_ID ?? null;
  values.githubClientSecret = process.env.GITHUB_CLIENT_SECRET ?? null;
  runtimeState.config = { ok: errors.length === 0, errors, warnings, values };
  logEvent(runtimeState.config.ok ? 'INFO' : 'ERROR', 'config_validation', {
    ok: runtimeState.config.ok,
    errors: runtimeState.config.errors,
    warnings: runtimeState.config.warnings,
  });
  return runtimeState.config;
}

function checkPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1' }, () => {
      server.close(() => resolve(true));
    });
  });
}

async function pingAuthServer() {
  const baseUrl = resolveAuthApiBaseUrl();
  if (!baseUrl) {
    return { ok: false, error: createAuthError({ type: 'config', code: 'CONFIG_MISSING', message: 'AUTH_API_BASE_URL missing' }) };
  }
  const url = new URL('/health', baseUrl).toString();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HEALTH_CHECK_TIMEOUT_MS);
  const startedAt = Date.now();
  try {
    const simulation = getSimulationConfig();
    if (simulation.offline) throw new Error('Simulated offline');
    if (simulation.timeout) {
      return { ok: false, error: createAuthError({ type: 'network', code: 'TIMEOUT', message: 'Health check timeout' }) };
    }
    if (simulation.serverError) {
      return { ok: false, error: createAuthError({ type: 'server', code: 'SERVER_ERROR', message: 'Auth server error' }) };
    }
    const response = await fetch(url, { method: 'GET', signal: controller.signal });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) {
      return { ok: false, error: createAuthError({ type: 'server', code: 'HEALTH_INVALID', message: 'Invalid health response', status: response.status }) };
    }
    if (data?.config?.ok === false) {
      return {
        ok: false,
        error: createAuthError({
          type: 'config',
          code: 'CONFIG_INVALID',
          message: data?.config?.errors?.join('; ') || 'Auth server misconfigured',
        }),
      };
    }
    return { ok: true, latencyMs: Date.now() - startedAt };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return { ok: false, error: createAuthError({ type: 'network', code: 'TIMEOUT', message: 'Health check timeout', cause: error }) };
    }
    const message = String(error?.message || error);
    const code = message.includes('ENOTFOUND') ? 'DNS_FAILURE' : message.includes('ECONNREFUSED') ? 'ECONNREFUSED' : 'OFFLINE';
    return { ok: false, error: createAuthError({ type: 'network', code, message: 'Auth server unreachable', cause: error }) };
  } finally {
    clearTimeout(timeout);
  }
}

async function validatePortAvailability() {
  const port = runtimeState.config.values.oauthCallbackPort;
  const ok = await checkPortAvailable(port);
  if (!ok) runtimeState.config.errors.push(`OAUTH_CALLBACK_PORT ${port} is unavailable`);
  runtimeState.config.ok = runtimeState.config.errors.length === 0;
  return ok;
}

async function refreshAuthHealthWithRetry() {
  updateAuthStatus({ checking: true });
  let attempt = 0;
  while (attempt <= HEALTH_CHECK_MAX_RETRIES) {
    const result = await pingAuthServer();
    if (result.ok) {
      updateAuthStatus({
        online: true,
        checking: false,
        lastCheckedAt: new Date().toISOString(),
        latencyMs: result.latencyMs ?? null,
        errorType: null,
        message: null,
      });
      logEvent('INFO', 'auth_health_ok', { attempt, latencyMs: result.latencyMs ?? null });
      return true;
    }
    const delay = HEALTH_CHECK_BASE_DELAY_MS * Math.pow(2, attempt);
    updateAuthStatus({
      online: false,
      checking: attempt < HEALTH_CHECK_MAX_RETRIES,
      lastCheckedAt: new Date().toISOString(),
      latencyMs: null,
      errorType: result.error?.code ?? 'OFFLINE',
      message: result.error?.message ?? 'Auth server unreachable',
    });
    logEvent('WARN', 'auth_health_failed', {
      attempt,
      errorType: result.error?.code ?? 'OFFLINE',
      message: result.error?.message ?? 'Auth server unreachable',
    });
    if (attempt >= HEALTH_CHECK_MAX_RETRIES) return false;
    await new Promise((resolve) => setTimeout(resolve, delay));
    attempt += 1;
  }
  return false;
}

function createEmptyAuthStore() {
  return { version: AUTH_STORE_VERSION, users: [], lastUserId: null, tokenData: null };
}

async function loadAuthStore() {
  const store = await loadEncryptedAuth();
  if (!store) return createEmptyAuthStore();
  if (!store || store.version !== AUTH_STORE_VERSION || !Array.isArray(store.users)) {
    console.warn('[auth]', { event: 'auth_store_invalid' });
    return createEmptyAuthStore();
  }
  return store;
}

async function saveAuthStore(store) {
  const ok = await saveEncryptedAuth(store);
  return ok;
}

function buildTokenData({ userId, provider, expiresInSeconds, ttlDays, accessToken, refreshToken, tokenType, scope }) {
  const issuedAt = new Date().toISOString();
  let expiresAt = null;
  if (expiresInSeconds) {
    expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();
  } else if (ttlDays) {
    expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
  }
  return { userId, provider, issuedAt, expiresAt, accessToken, refreshToken, tokenType, scope };
}

function isTokenValid(tokenData) {
  if (!tokenData) return false;
  if (!tokenData.expiresAt) return true;
  return new Date(tokenData.expiresAt).getTime() > Date.now();
}

async function saveAuthToken(tokenData) {
  const store = await loadAuthStore();
  store.tokenData = tokenData;
  if (tokenData?.userId) store.lastUserId = tokenData.userId;
  const ok = await saveAuthStore(store);
  if (ok) console.info('[auth]', { event: 'auth_token_saved', provider: tokenData?.provider });
  return ok;
}

async function loadAuthToken() {
  const store = await loadAuthStore();
  const token = store?.tokenData ?? null;
  if (!token) return null;
  if (!isTokenValid(token)) {
    console.warn('[auth]', { event: 'auth_token_expired', provider: token.provider });
    await clearAuthToken();
    return null;
  }
  console.info('[auth]', { event: 'auth_token_loaded', provider: token.provider });
  return token;
}

async function clearAuthToken() {
  const store = await loadAuthStore();
  store.lastUserId = null;
  store.tokenData = null;
  const ok = await saveAuthStore(store);
  if (ok) console.info('[auth]', { event: 'auth_token_cleared' });
  return ok;
}

async function refreshProviderToken(provider, tokenData) {
  if (!tokenData?.refreshToken) return null;
  try {
    const data = await callAuthApi('/auth/refresh', { refreshToken: tokenData.refreshToken });
    const expiresInSeconds = Number.isFinite(Number(data.expiresIn)) ? Number(data.expiresIn) : null;
    return buildTokenData({
      userId: data.user?.id ? `${data.user.provider}:${data.user.providerId}` : tokenData.userId,
      provider: data.user?.provider ?? provider,
      accessToken: data.accessToken,
      refreshToken: data.refreshToken,
      tokenType: data.tokenType ?? tokenData.tokenType,
      scope: data.scope ?? tokenData.scope,
      expiresInSeconds: expiresInSeconds ?? undefined,
      ttlDays: expiresInSeconds ? undefined : LOCAL_SESSION_DAYS,
    });
  } catch (error) {
    console.warn('[auth]', { event: 'auth_refresh_failed', provider, message: error?.message });
  }
  return null;
}

async function validateSession() {
  const store = await loadAuthStore();
  const tokenData = store?.tokenData;
  if (!tokenData) return true;
  if (!isTokenValid(tokenData)) {
    console.info('[auth]', { event: 'auth_token_expired', provider: tokenData.provider });
    const refreshed = await refreshProviderToken(tokenData.provider, tokenData);
    if (refreshed) {
      store.tokenData = refreshed;
      store.lastUserId = refreshed.userId ?? store.lastUserId;
      await saveAuthStore(store);
      console.info('[auth]', { event: 'auth_token_refreshed', provider: tokenData.provider });
      return true;
    }
    await clearAuthToken();
    return false;
  }
  return true;
}

async function callAuthApi(pathname, payload) {
  const baseUrl = resolveAuthApiBaseUrl();
  if (!baseUrl) {
    throw new Error('AUTH_API_BASE_URL missing');
  }
  const lastCheckedAt = parseIsoTimestamp(runtimeState.authStatus.lastCheckedAt);
  if (!runtimeState.authStatus.online || (lastCheckedAt && Date.now() - lastCheckedAt > OFFLINE_TOLERANCE_MS)) {
    const healthy = await refreshAuthHealthWithRetry();
    if (!healthy) {
      const offlineError = new Error('offline');
      throw offlineError;
    }
  }
  const url = new URL(pathname, baseUrl).toString();
  let attempt = 0;
  while (attempt <= AUTH_API_MAX_RETRIES) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), AUTH_API_TIMEOUT_MS);
    try {
      const simulation = getSimulationConfig();
      if (simulation.offline) {
        throw new Error('fetch failed');
      }
      if (simulation.timeout) {
        const timeoutError = new Error('Simulated timeout');
        timeoutError.name = 'AbortError';
        throw timeoutError;
      }
      if (simulation.serverError) {
        throw new Error('simulated_server_error');
      }
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = data?.error || data?.message || 'auth_api_failed';
        throw new Error(message);
      }
      updateAuthStatus({
        online: true,
        checking: false,
        lastCheckedAt: new Date().toISOString(),
        latencyMs: null,
        errorType: null,
        message: null,
      });
      return data;
    } catch (error) {
      if (isRetryableNetworkError(error)) {
        updateAuthStatus({
          online: false,
          checking: attempt < AUTH_API_MAX_RETRIES,
          lastCheckedAt: new Date().toISOString(),
          latencyMs: null,
          errorType: 'OFFLINE',
          message: 'Auth server unreachable',
        });
        if (attempt >= AUTH_API_MAX_RETRIES) {
          const offlineError = new Error('offline');
          offlineError.cause = error;
          throw offlineError;
        }
        const delay = AUTH_API_RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
        await new Promise((resolve) => setTimeout(resolve, delay));
        attempt += 1;
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}

function buildTokenDataFromApi({ data, user }) {
  const expiresInSeconds = Number.isFinite(Number(data.expiresIn)) ? Number(data.expiresIn) : null;
  return buildTokenData({
    userId: `${user.provider}:${user.providerId}`,
    provider: user.provider,
    accessToken: data.accessToken,
    refreshToken: data.refreshToken,
    tokenType: data.tokenType,
    scope: data.scope,
    expiresInSeconds: expiresInSeconds ?? undefined,
    ttlDays: expiresInSeconds ? undefined : LOCAL_SESSION_DAYS,
  });
}

async function tryOfflineLogin(email) {
  const store = await loadAuthStore();
  if (!store?.tokenData || !isTokenValid(store.tokenData)) return null;
  const user = store.users.find((entry) => entry.email === email);
  if (!user) return null;
  console.warn('[auth]', { event: 'auth_offline_login', email });
  return sanitizeUser(user);
}

function normalizeRole(role) {
  if (!role) return 'developer';
  return Object.keys(ROLE_CAPABILITIES).includes(role) ? role : 'developer';
}

function sanitizeUser(user) {
  return {
    id: user.id,
    provider: user.provider,
    name: user.name,
    email: user.email,
    avatar: user.avatar ?? null,
    role: user.lastRole ?? 'developer',
  };
}

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function createPasswordRecord(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPassword(password, salt);
  return { passwordSalt: salt, passwordHash: hash };
}

function verifyPassword(password, user) {
  if (!user.passwordSalt || !user.passwordHash) return false;
  const hash = hashPassword(password, user.passwordSalt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.passwordHash, 'hex'));
}

function createOAuthServer() {
  let resolveCode;
  let rejectCode;
  const codePromise = new Promise((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      if (url.pathname !== '/oauth/callback') {
        res.writeHead(404);
        res.end();
        return;
      }
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      const error = url.searchParams.get('error');
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body>Login complete. You can close this window.</body></html>');
      resolveCode({ code, state, error });
    } catch (err) {
      rejectCode(err);
    } finally {
      setTimeout(() => server.close(), 50);
    }
  });
  const ready = new Promise((resolve, reject) => {
    server.on('error', reject);
    const preferredPort = runtimeState.config.values.oauthCallbackPort || DEFAULT_OAUTH_CALLBACK_PORT;
    server.listen(preferredPort, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Unable to determine OAuth callback port'));
        return;
      }
      resolve({
        redirectUri: `http://127.0.0.1:${address.port}/oauth/callback`,
        waitForCode: codePromise,
        close: () => server.close(),
      });
    });
  });
  return ready;
}

async function upsertUser({ provider, providerId, email, name, avatar, role, passwordRecord, tokenData }) {
  const store = await loadAuthStore();
  const id = `${provider}:${providerId}`;
  const now = new Date().toISOString();
  let user = store.users.find((entry) => entry.id === id || (entry.email === email && entry.provider === provider));
  if (!user) {
    user = {
      id,
      provider,
      providerId,
      email,
      name,
      avatar,
      createdAt: now,
      lastLoginAt: now,
      lastRole: role,
      ...passwordRecord,
    };
    store.users.push(user);
  } else {
    user.email = email;
    user.name = name;
    user.avatar = avatar;
    user.lastLoginAt = now;
    user.lastRole = role;
    if (passwordRecord) {
      user.passwordSalt = passwordRecord.passwordSalt;
      user.passwordHash = passwordRecord.passwordHash;
    }
  }
  store.lastUserId = user.id;
  if (tokenData) {
    store.tokenData = tokenData;
  } else if (store.tokenData?.userId !== user.id) {
    store.tokenData = buildTokenData({ userId: user.id, provider, ttlDays: LOCAL_SESSION_DAYS });
  }
  await saveAuthStore(store);
  return sanitizeUser(user);
}

async function getCurrentUser() {
  await validateSession();
  const store = await loadAuthStore();
  if (store.tokenData && !isTokenValid(store.tokenData)) {
    console.warn('[auth]', { event: 'auth_token_expired', provider: store.tokenData.provider });
    await clearAuthToken();
    return null;
  }
  const user = store.users.find((entry) => entry.id === store.lastUserId) ?? null;
  return user ? sanitizeUser(user) : null;
}

async function clearCurrentUser() {
  const store = await loadAuthStore();
  const refreshToken = store.tokenData?.refreshToken ?? null;
  store.lastUserId = null;
  store.tokenData = null;
  await saveAuthStore(store);
  if (refreshToken) {
    try {
      await callAuthApi('/auth/logout', { refreshToken });
    } catch (error) {
      console.warn('[auth]', { event: 'auth_logout_failed', message: error?.message });
    }
  }
  return { ok: true };
}

function buildOAuthUrl(provider, { clientId, redirectUri, state }) {
  if (provider === 'google') {
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'read:user user:email',
    state,
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

function resolveOAuthConfig(provider) {
  if (provider === 'google') {
    const clientId = runtimeState.config.values.googleClientId;
    const clientSecret = runtimeState.config.values.googleClientSecret;
    if (!clientId || !clientSecret) throw new Error('Missing Google OAuth configuration');
    return { clientId, clientSecret };
  }
  if (provider === 'github') {
    const clientId = runtimeState.config.values.githubClientId;
    const clientSecret = runtimeState.config.values.githubClientSecret;
    if (!clientId || !clientSecret) throw new Error('Missing GitHub OAuth configuration');
    return { clientId, clientSecret };
  }
  throw new Error('Unsupported provider');
}

const ROLE_CAPABILITIES = {
  developer: [
    'OPEN_PROJECT',
    'OPEN_FILE',
    'SET_ACTIVE_FILE',
    'EDIT_FILE',
    'SAVE_FILE',
    'CLOSE_FILE',
    'EXECUTE_TERMINAL',
    'RUN_ASSISTANT_TOOL',
    'ACCESS_WORKSPACE_SETTINGS',
    'MODIFY_PROJECT_STRUCTURE',
    'UPDATE_WORKSPACE_INDEX',
  ],
  tester: [
    'OPEN_PROJECT',
    'OPEN_FILE',
    'SET_ACTIVE_FILE',
    'EDIT_FILE',
    'SAVE_FILE',
    'CLOSE_FILE',
    'EXECUTE_TERMINAL',
    'RUN_ASSISTANT_TOOL',
    'UPDATE_WORKSPACE_INDEX',
  ],
  deployer: [
    'OPEN_PROJECT',
    'OPEN_FILE',
    'SET_ACTIVE_FILE',
    'CLOSE_FILE',
    'EXECUTE_TERMINAL',
    'RUN_ASSISTANT_TOOL',
    'ACCESS_WORKSPACE_SETTINGS',
    'UPDATE_WORKSPACE_INDEX',
  ],
  beginner: [
    'OPEN_PROJECT',
    'OPEN_FILE',
    'SET_ACTIVE_FILE',
    'CLOSE_FILE',
    'RUN_ASSISTANT_TOOL',
  ],
  system: [
    'OPEN_PROJECT',
    'OPEN_FILE',
    'SET_ACTIVE_FILE',
    'EDIT_FILE',
    'SAVE_FILE',
    'CLOSE_FILE',
    'EXECUTE_TERMINAL',
    'RUN_ASSISTANT_TOOL',
    'ACCESS_WORKSPACE_SETTINGS',
    'MODIFY_PROJECT_STRUCTURE',
    'UPDATE_WORKSPACE_INDEX',
  ],
  anonymous: [],
};

const disableHardwareAcceleration =
  process.env.ELECTRON_DISABLE_HARDWARE_ACCELERATION === '1' ||
  process.env.ELECTRON_DISABLE_HARDWARE_ACCELERATION === 'true';
if (disableHardwareAcceleration) {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
}

function normalizeForCompare(p) {
  return path.resolve(p);
}

function isPathInsideRoot(root, candidatePath) {
  const rootResolved = normalizeForCompare(root);
  const candidateResolved = normalizeForCompare(candidatePath);
  const rel = path.relative(rootResolved, candidateResolved);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function resolveWithinRoot(rootPath, candidatePath) {
  if (!path.isAbsolute(candidatePath)) throw new Error('Path must be absolute');
  const rootRealPath = await fs.realpath(rootPath);
  let targetResolved;
  try {
    targetResolved = await fs.realpath(candidatePath);
  } catch {
    targetResolved = path.resolve(candidatePath);
  }
  if (!isPathInsideRoot(rootRealPath, targetResolved)) throw new Error('Path outside opened folder');
  return { rootRealPath, targetResolved };
}

function validateSchema(schema, value, pathLabel = 'payload') {
  if (!schema) return [];
  const errors = [];
  const type = schema.type;
  const isArray = Array.isArray(value);
  const isObject = value && typeof value === 'object' && !isArray;

  if (type === 'array' && !isArray) errors.push(`${pathLabel} must be array`);
  if (type === 'object' && !isObject) errors.push(`${pathLabel} must be object`);
  if (type === 'string' && typeof value !== 'string') errors.push(`${pathLabel} must be string`);
  if (type === 'number' && typeof value !== 'number') errors.push(`${pathLabel} must be number`);
  if (type === 'boolean' && typeof value !== 'boolean') errors.push(`${pathLabel} must be boolean`);
  if (type === 'null' && value !== null) errors.push(`${pathLabel} must be null`);

  if (schema.enum && !schema.enum.includes(value)) errors.push(`${pathLabel} must be one of ${schema.enum.join(', ')}`);

  if (schema.properties && isObject) {
    if (schema.required) {
      for (const key of schema.required) {
        if (!(key in value)) errors.push(`${pathLabel}.${key} is required`);
      }
    }
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      if (key in value) {
        errors.push(...validateSchema(propSchema, value[key], `${pathLabel}.${key}`));
      }
    }
  }

  if (schema.items && isArray) {
    value.forEach((item, index) => {
      errors.push(...validateSchema(schema.items, item, `${pathLabel}[${index}]`));
    });
  }

  return errors;
}

const IPC_COMMANDS = new Map();

function registerCommand(command) {
  IPC_COMMANDS.set(command.id, command);
}

function getRoleCapabilities(roleId) {
  return ROLE_CAPABILITIES[roleId] ?? [];
}

function authorizeCommand({ command, identity, meta }) {
  const required = command.capabilities ?? [];
  const actorRole = identity?.assignedRole ?? 'anonymous';
  const capabilities = getRoleCapabilities(actorRole);
  const matched = required.filter((cap) => capabilities.includes(cap));
  const granted = required.every((cap) => capabilities.includes(cap));
  return {
    granted,
    reason: granted ? undefined : identity ? 'missing_capability' : 'missing_identity',
    matchedCapabilities: matched,
    source: meta?.source ?? identity?.source ?? 'ui',
  };
}

function emitAuditEvent(event, sender) {
  sender.send('ipc:audit-event', event);
}

// Trust boundary: renderer starts anonymous with zero capabilities until bootstrap sets identity.
function getAnonymousContext() {
  return {
    actorId: 'anonymous',
    actorType: 'anonymous',
    assignedRole: 'anonymous',
    source: 'system',
  };
}

// Context reset is the only way to allow re-bootstrap; it also clears workspace roots/tokens.
function resetSecurityContext(webContentsId) {
  permissionContextByWebContentsId.set(webContentsId, getAnonymousContext());
  allowedRootsByWebContentsId.delete(webContentsId);
}

function isAnonymousContext(identity) {
  return !identity || identity.assignedRole === 'anonymous';
}

function getIndexHtmlPath() {
  return path.join(app.getAppPath(), 'dist', 'index.html');
}

function randomToken() {
  return crypto.randomBytes(16).toString('hex');
}

async function readDirTree(rootPath, options) {
  const { maxDepth, maxEntries, ignore } = options;
  let entryCount = 0;

  async function walk(dirPath, depth) {
    if (depth > maxDepth) return [];
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const nodes = [];

    for (const entry of entries) {
      if (entryCount >= maxEntries) break;
      const name = entry.name;
      if (ignore.has(name)) continue;

      const fullPath = path.join(dirPath, name);
      entryCount += 1;

      if (entry.isDirectory()) {
        nodes.push({
          type: 'directory',
          name,
          path: fullPath,
          children: await walk(fullPath, depth + 1),
        });
      } else if (entry.isFile()) {
        nodes.push({
          type: 'file',
          name,
          path: fullPath,
        });
      }
    }

    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return nodes;
  }

  return {
    rootPath,
    nodes: await walk(rootPath, 0),
    truncated: entryCount >= maxEntries,
  };
}

function registerIpcCommands() {
  registerCommand({
    id: 'app:health',
    capabilities: [],
    scope: { type: 'system' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async () => ({
      ok: true,
      uptime: process.uptime(),
      version: app.getVersion(),
      config: {
        ok: runtimeState.config.ok,
        errors: runtimeState.config.errors,
        warnings: runtimeState.config.warnings,
        sources: runtimeState.env.sources,
      },
    }),
  });

  registerCommand({
    id: 'workspace:metadata',
    capabilities: [],
    scope: { type: 'workspace' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async ({ event }) => {
      const root = allowedRootsByWebContentsId.get(event.sender.id);
      if (!root) return { hasWorkspace: false, projectName: null };
      const projectName = path.basename(root.rootPath);
      return { hasWorkspace: true, projectName };
    },
  });

  registerCommand({
    id: 'auth:current',
    capabilities: [],
    scope: { type: 'system' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async () => {
      const user = await getCurrentUser();
      return user;
    },
  });

  registerCommand({
    id: 'auth:logout',
    capabilities: [],
    scope: { type: 'system' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async () => clearCurrentUser(),
  });

  registerCommand({
    id: 'auth:save',
    capabilities: [],
    scope: { type: 'system' },
    schema: {
      type: 'object',
      required: ['userId', 'provider', 'issuedAt'],
      properties: {
        userId: { type: 'string' },
        provider: { type: 'string' },
        issuedAt: { type: 'string' },
        expiresAt: { type: ['string', 'null'] },
        accessToken: { type: ['string', 'null'] },
        refreshToken: { type: ['string', 'null'] },
        tokenType: { type: ['string', 'null'] },
        scope: { type: ['string', 'null'] },
      },
    },
    handler: async ({ payload }) => ({ ok: await saveAuthToken(payload) }),
  });

  registerCommand({
    id: 'auth:load',
    capabilities: [],
    scope: { type: 'system' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async () => loadAuthToken(),
  });

  registerCommand({
    id: 'auth:clear',
    capabilities: [],
    scope: { type: 'system' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async () => ({ ok: await clearAuthToken() }),
  });

  registerCommand({
    id: 'auth:local-signup',
    capabilities: [],
    scope: { type: 'system' },
    schema: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string' },
        password: { type: 'string' },
        name: { type: 'string' },
        role: { type: 'string' },
      },
    },
    handler: async ({ payload }) => {
      try {
        const role = normalizeRole(payload.role);
        const response = await callAuthApi('/auth/signup', {
          email: payload.email,
          password: payload.password,
          role,
          name: payload.name,
        });
        const user = response.user;
        const tokenData = buildTokenDataFromApi({ data: response, user });
        return upsertUser({
          provider: user.provider,
          providerId: user.providerId,
          email: user.email,
          name: user.name,
          avatar: user.avatar ?? null,
          role: normalizeRole(user.role),
          tokenData,
        });
      } catch (error) {
        if (error?.message === 'offline') return { __ipcError: 'offline' };
        throw error;
      }
    },
  });

  registerCommand({
    id: 'auth:local-login',
    capabilities: [],
    scope: { type: 'system' },
    schema: {
      type: 'object',
      required: ['email', 'password'],
      properties: {
        email: { type: 'string' },
        password: { type: 'string' },
        role: { type: 'string' },
      },
    },
    handler: async ({ payload }) => {
      try {
        const response = await callAuthApi('/auth/login', {
          email: payload.email,
          password: payload.password,
          role: payload.role,
        });
        const user = response.user;
        const tokenData = buildTokenDataFromApi({ data: response, user });
        return upsertUser({
          provider: user.provider,
          providerId: user.providerId,
          email: user.email,
          name: user.name,
          avatar: user.avatar ?? null,
          role: normalizeRole(user.role),
          tokenData,
        });
      } catch (error) {
        if (error?.message === 'offline') {
          const offlineUser = await tryOfflineLogin(payload.email);
          if (offlineUser) return offlineUser;
          return { __ipcError: 'offline' };
        }
        throw error;
      }
    },
  });

  registerCommand({
    id: 'auth:begin',
    capabilities: [],
    scope: { type: 'system' },
    schema: {
      type: 'object',
      required: ['provider'],
      properties: {
        provider: { type: 'string' },
        role: { type: 'string' },
      },
    },
    handler: async ({ payload }) => {
      try {
        const provider = payload.provider;
        if (!['google', 'github'].includes(provider)) throw new Error('Unsupported provider');
        const { clientId } = resolveOAuthConfig(provider);
        const { redirectUri, waitForCode, close } = await createOAuthServer();
        const { state } = await callAuthApi('/auth/oauth/state', {});
        const authUrl = buildOAuthUrl(provider, { clientId, redirectUri, state });
        const authWindow = new BrowserWindow({
          width: 520,
          height: 720,
          resizable: true,
          show: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        authWindow.loadURL(authUrl);
        const timeout = new Promise((_, reject) => {
          setTimeout(() => reject(new Error('OAuth timeout')), 120000);
        });
        const closed = new Promise((_, reject) => {
          authWindow.on('closed', () => reject(new Error('Login window closed')));
        });
        let result;
        try {
          result = await Promise.race([waitForCode, timeout, closed]);
        } finally {
          close();
          authWindow.close();
        }
        if (result?.error) throw new Error(result.error);
        if (!result?.code || result.state !== state) throw new Error('Invalid OAuth response');
        const response = await callAuthApi(`/auth/oauth/${provider}`, {
          code: result.code,
          redirectUri,
          role: payload.role,
          state,
        });
        const user = response.user;
        const tokenData = buildTokenDataFromApi({ data: response, user });
        return upsertUser({
          provider: user.provider,
          providerId: user.providerId,
          email: user.email,
          name: user.name,
          avatar: user.avatar ?? null,
          role: normalizeRole(user.role),
          tokenData,
        });
      } catch (error) {
        if (error?.message === 'offline') return { __ipcError: 'offline' };
        throw error;
      }
    },
  });

  registerCommand({
    id: 'open-folder',
    capabilities: ['OPEN_PROJECT'],
    scope: { type: 'workspace' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async ({ event }) => {
      const webContentsId = event.sender.id;
      const { canceled, filePaths } = await dialog.showOpenDialog({
        properties: ['openDirectory'],
        title: 'Open Folder',
      });
      if (canceled || filePaths.length === 0) return null;
      const rootPath = filePaths[0];
      const rootRealPath = await fs.realpath(rootPath);
      const token = randomToken();
      allowedRootsByWebContentsId.set(webContentsId, { rootPath: rootRealPath, token });
      const tree = await readDirTree(rootRealPath, {
        maxDepth: 10,
        maxEntries: 5000,
        ignore: new Set(['node_modules', '.git', 'dist', 'build', '.next', '.turbo']),
      });
      event.sender.send('folder-data', { ...tree, token });
      return { ...tree, token };
    },
  });

  registerCommand({
    id: 'read-file',
    capabilities: ['OPEN_FILE'],
    scope: { type: 'workspace', resource: 'file', requiresRoot: true },
    schema: {
      type: 'object',
      required: ['filePath', 'token'],
      properties: {
        filePath: { type: 'string' },
        token: { type: 'string' },
      },
    },
    handler: async ({ event, payload }) => {
      const root = allowedRootsByWebContentsId.get(event.sender.id);
      if (!root) throw new Error('No folder opened');
      if (payload.token !== root.token) throw new Error('Invalid token');
      const { targetResolved } = await resolveWithinRoot(root.rootPath, payload.filePath);
      const stat = await fs.stat(targetResolved);
      if (!stat.isFile()) throw new Error('Not a file');
      if (stat.size > 10 * 1024 * 1024) throw new Error('File too large');
      const content = await fs.readFile(targetResolved, 'utf8');
      const message = { filePath: targetResolved, content };
      event.sender.send('file-content', message);
      return message;
    },
  });

  registerCommand({
    id: 'save-file',
    capabilities: ['SAVE_FILE'],
    scope: { type: 'workspace', resource: 'file', requiresRoot: true },
    schema: {
      type: 'object',
      required: ['filePath', 'content', 'token'],
      properties: {
        filePath: { type: 'string' },
        content: { type: 'string' },
        token: { type: 'string' },
      },
    },
    handler: async ({ event, payload }) => {
      const root = allowedRootsByWebContentsId.get(event.sender.id);
      if (!root) throw new Error('No folder opened');
      if (payload.token !== root.token) throw new Error('Invalid token');
      const { targetResolved } = await resolveWithinRoot(root.rootPath, payload.filePath);
      await fs.writeFile(targetResolved, payload.content, 'utf8');
      return { ok: true };
    },
  });

  registerCommand({
    id: 'get-system-info',
    capabilities: ['ACCESS_WORKSPACE_SETTINGS'],
    scope: { type: 'system' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async ({ event }) => {
      const info = {
        platform: process.platform,
        arch: process.arch,
        release: os.release(),
        hostname: os.hostname(),
        cpuModel: os.cpus()?.[0]?.model || null,
        totalMem: os.totalmem(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
      };
      event.sender.send('system-info', info);
      return info;
    },
  });

  registerCommand({
    id: 'window:minimize',
    capabilities: [],
    scope: { type: 'window' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async ({ event }) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      win?.minimize();
      return { ok: true };
    },
  });

  registerCommand({
    id: 'window:toggle-maximize',
    capabilities: [],
    scope: { type: 'window' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async ({ event }) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win) return { ok: false };
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return { ok: true, maximized: win.isMaximized() };
    },
  });

  registerCommand({
    id: 'window:close',
    capabilities: [],
    scope: { type: 'window' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async ({ event }) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      win?.close();
      return { ok: true };
    },
  });

  registerCommand({
    id: 'window:is-maximized',
    capabilities: [],
    scope: { type: 'window' },
    schema: { type: 'object', properties: {}, required: [] },
    handler: async ({ event }) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      return { maximized: Boolean(win?.isMaximized()) };
    },
  });

  registerCommand({
    id: 'terminal:execute',
    capabilities: ['EXECUTE_TERMINAL'],
    scope: { type: 'workspace', requiresRoot: true, resource: 'terminal' },
    schema: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
      },
    },
    handler: async () => ({ ok: false, reason: 'Command execution disabled by sandbox' }),
  });
}

function createSplashWindow() {
  const splash = new BrowserWindow({
    width: 420,
    height: 260,
    frame: false,
    transparent: false,
    resizable: false,
    movable: true,
    alwaysOnTop: false,
    backgroundColor: '#07060e',
    show: false,
  });

  const html = `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;" />
        <title>Loading</title>
        <style>
          :root { color-scheme: dark; }
          body {
            margin: 0;
            height: 100vh;
            display: grid;
            place-items: center;
            font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;
            background: transparent;
          }
          .card {
            width: 360px;
            height: 200px;
            border-radius: 18px;
            background: rgba(10, 9, 22, 0.88);
            border: 1px solid rgba(255, 255, 255, 0.08);
            backdrop-filter: blur(14px);
            box-shadow: 0 24px 60px rgba(0,0,0,0.45);
            display: flex;
            flex-direction: column;
            justify-content: center;
            align-items: center;
            gap: 12px;
          }
          .title { font-size: 15px; font-weight: 650; letter-spacing: 0.2px; color: rgba(255,255,255,0.9); }
          .sub { font-size: 12px; color: rgba(255,255,255,0.55); }
          .bar {
            width: 200px;
            height: 6px;
            border-radius: 999px;
            background: rgba(255,255,255,0.08);
            overflow: hidden;
          }
          .bar > div {
            height: 100%;
            width: 40%;
            border-radius: 999px;
            background: linear-gradient(90deg, #6366F1, #A855F7);
            animation: move 1.1s ease-in-out infinite;
          }
          @keyframes move {
            0% { transform: translateX(-120%); }
            100% { transform: translateX(280%); }
          }
        </style>
      </head>
      <body>
        <div class="card">
          <div class="title">AI Multi-Role Intelligent IDE Desktop</div>
          <div class="sub">Starting up…</div>
          <div class="bar"><div></div></div>
        </div>
      </body>
    </html>
  `;

  splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  splash.once('ready-to-show', () => splash.show());
  return splash;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function createErrorHtml({ title, details }) {
  const safeTitle = escapeHtml(title);
  const safeDetails = escapeHtml(details);
  return `
    <!doctype html>
    <html>
      <head>
        <meta charset="utf-8" />
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';" />
        <title>${safeTitle}</title>
        <style>
          :root { color-scheme: dark; }
          body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; background: #07060e; color: rgba(255,255,255,0.85); }
          .wrap { padding: 18px; }
          .title { font-size: 14px; font-weight: 650; margin-bottom: 10px; }
          .hint { font-size: 12px; color: rgba(255,255,255,0.55); margin-bottom: 14px; }
          pre { white-space: pre-wrap; word-break: break-word; background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 12px; font-size: 11px; color: rgba(255,255,255,0.75); }
        </style>
      </head>
      <body>
        <div class="wrap">
          <div class="title">${safeTitle}</div>
          <div class="hint">If you are running desktop dev mode, ensure the Vite server is running on ${escapeHtml(
            DEV_SERVER_URL,
          )}.</div>
          <pre>${safeDetails}</pre>
        </div>
      </body>
    </html>
  `;
}

async function createMainWindow() {
  const preloadPath = path.join(__dirname, 'preload.js');
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1200,
    minHeight: 800,
    backgroundColor: '#07060e',
    frame: false,
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      devTools: isDev,
    },
  });

  let hasShownErrorPage = false;
  const showAnywayTimeout = setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) win.show();
  }, 3500);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('did-fail-load', async (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (hasShownErrorPage) return;
    hasShownErrorPage = true;
    const html = createErrorHtml({
      title: 'Failed to load the app',
      details: `URL: ${validatedURL}\nError: ${errorCode} ${errorDescription}`,
    });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (isDev) return;
    const isFile = url.startsWith('file:');
    if (!isFile) event.preventDefault();
  });
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('auth-status', runtimeState.authStatus);
  });

  try {
    if (isDev) {
      await win.loadURL(DEV_SERVER_URL);
    } else {
      await win.loadFile(getIndexHtmlPath());
    }
  } catch (err) {
    if (!hasShownErrorPage) {
      hasShownErrorPage = true;
      const html = createErrorHtml({
        title: 'App initialization error',
        details: err instanceof Error ? err.stack || err.message : String(err),
      });
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    }
  }

  win.once('ready-to-show', () => {
    clearTimeout(showAnywayTimeout);
    win.show();
  });

  win.on('maximize', () => win.webContents.send('window-state', { maximized: true }));
  win.on('unmaximize', () => win.webContents.send('window-state', { maximized: false }));

  return win;
}

function registerIpcHandlers() {
  registerIpcCommands();

  async function executeIpcCommand(event, commandId, payload, meta) {
    if (typeof commandId !== 'string') throw new Error('Invalid commandId');
    const command = IPC_COMMANDS.get(commandId);
    if (!command) throw new Error('Command not allowed');

    const schemaErrors = validateSchema(command.schema, payload ?? {});
    if (schemaErrors.length) throw new Error(`Invalid payload: ${schemaErrors.join('; ')}`);

    const identity = permissionContextByWebContentsId.get(event.sender.id) || null;
    if (isAnonymousContext(identity) && !PRE_IDENTITY_COMMANDS.has(commandId)) {
      emitAuditEvent(
        {
          actorId: identity?.actorId ?? 'anonymous',
          actorType: identity?.actorType ?? 'anonymous',
          assignedRole: identity?.assignedRole ?? 'anonymous',
          source: meta?.source ?? 'system',
          operation: commandId,
          target: command.scope?.type ?? 'system',
          result: 'denied',
          timestamp: new Date().toISOString(),
          matchedCapabilities: [],
          requiredCapabilities: command.capabilities ?? [],
          reason: 'identity_required',
          executionChainId: meta?.executionChainId,
          contextIdentifier: meta?.contextIdentifier,
        },
        event.sender,
      );
      throw new Error('Identity required');
    }
    const authorization = authorizeCommand({ command, identity, meta });
    if (!authorization.granted) {
      emitAuditEvent(
        {
          actorId: identity?.actorId ?? 'anonymous',
          actorType: identity?.actorType ?? 'anonymous',
          assignedRole: identity?.assignedRole ?? 'anonymous',
          source: authorization.source,
          operation: commandId,
          target: command.scope?.type ?? 'system',
          result: 'denied',
          timestamp: new Date().toISOString(),
          matchedCapabilities: authorization.matchedCapabilities,
          requiredCapabilities: command.capabilities ?? [],
          reason: authorization.reason ?? 'denied',
          executionChainId: meta?.executionChainId,
          contextIdentifier: meta?.contextIdentifier,
        },
        event.sender,
      );
      throw new Error(authorization.reason ?? 'Permission denied');
    }

    try {
      const result = await command.handler({ event, payload, meta });
      emitAuditEvent(
        {
          actorId: identity?.actorId ?? 'anonymous',
          actorType: identity?.actorType ?? 'anonymous',
          assignedRole: identity?.assignedRole ?? 'anonymous',
          source: authorization.source,
          operation: commandId,
          target: command.scope?.type ?? 'system',
          result: 'granted',
          timestamp: new Date().toISOString(),
          matchedCapabilities: authorization.matchedCapabilities,
          requiredCapabilities: command.capabilities ?? [],
          executionChainId: meta?.executionChainId,
          contextIdentifier: meta?.contextIdentifier,
        },
        event.sender,
      );
      return result;
    } catch (error) {
      emitAuditEvent(
        {
          actorId: identity?.actorId ?? 'anonymous',
          actorType: identity?.actorType ?? 'anonymous',
          assignedRole: identity?.assignedRole ?? 'anonymous',
          source: authorization.source,
          operation: commandId,
          target: command.scope?.type ?? 'system',
          result: 'denied',
          timestamp: new Date().toISOString(),
          matchedCapabilities: authorization.matchedCapabilities,
          requiredCapabilities: command.capabilities ?? [],
          reason: error instanceof Error ? error.message : 'Execution failed',
          executionChainId: meta?.executionChainId,
          contextIdentifier: meta?.contextIdentifier,
        },
        event.sender,
      );
      throw error;
    }
  }

  ipcMain.handle('permission:set-context', (event, payload) => {
    const schemaErrors = validateSchema(BOOTSTRAP_SCHEMA, payload ?? {});
    if (schemaErrors.length) throw new Error(`Invalid payload: ${schemaErrors.join('; ')}`);
    const { actorId, actorType, assignedRole, metadata, source, executionChainId, contextIdentifier } = payload;
    const allowedRoles = Object.keys(ROLE_CAPABILITIES);
    if (!allowedRoles.includes(assignedRole)) throw new Error('Invalid assignedRole');
    const current = permissionContextByWebContentsId.get(event.sender.id);
    if (!isAnonymousContext(current)) {
      emitAuditEvent(
        {
          actorId: current?.actorId ?? 'anonymous',
          actorType: current?.actorType ?? 'anonymous',
          assignedRole: current?.assignedRole ?? 'anonymous',
          source: current?.source ?? 'system',
          operation: 'permission:set-context',
          target: 'system',
          result: 'denied',
          timestamp: new Date().toISOString(),
          matchedCapabilities: [],
          requiredCapabilities: [],
          reason: 'bootstrap_already_bound',
          executionChainId,
          contextIdentifier,
        },
        event.sender,
      );
      throw new Error('Context already bound');
    }

    permissionContextByWebContentsId.set(event.sender.id, {
      actorId,
      actorType,
      assignedRole,
      metadata: metadata && typeof metadata === 'object' ? metadata : undefined,
      source: source || 'ui',
      executionChainId,
      contextIdentifier,
    });
    emitAuditEvent(
      {
        actorId,
        actorType,
        assignedRole,
        source: source || 'ui',
        operation: 'permission:set-context',
        target: 'system',
        result: 'granted',
        timestamp: new Date().toISOString(),
        matchedCapabilities: [],
        requiredCapabilities: [],
        executionChainId,
        contextIdentifier,
      },
      event.sender,
    );
    return { ok: true };
  });

  ipcMain.handle('permission:clear-context', (event) => {
    resetSecurityContext(event.sender.id);
    return { ok: true };
  });

  ipcMain.handle('ipc:execute', async (event, request) => {
    if (!request || typeof request !== 'object') throw new Error('Invalid request');
    const { commandId, payload, meta } = request;
    return executeIpcCommand(event, commandId, payload, meta);
  });

  const legacyCommands = [
    'open-folder',
    'read-file',
    'save-file',
    'get-system-info',
    'window:minimize',
    'window:toggle-maximize',
    'window:close',
    'window:is-maximized',
    'auth:load',
    'auth:save',
    'auth:clear',
  ];
  for (const channel of legacyCommands) {
    ipcMain.handle(channel, (event, payload) => executeIpcCommand(event, channel, payload));
  }
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  contents.on('destroyed', () => resetSecurityContext(contents.id));
  contents.on('render-process-gone', () => resetSecurityContext(contents.id));
  contents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) resetSecurityContext(contents.id);
  });
  resetSecurityContext(contents.id);
});

app.whenReady().then(async () => {
  nativeTheme.themeSource = 'dark';

  await loadDotEnv();
  validateConfig();
  await validatePortAvailability();
  void refreshAuthHealthWithRetry();
  registerIpcHandlers();

  const splash = createSplashWindow();
  const mainWindow = await createMainWindow();

  mainWindow.webContents.once('did-finish-load', () => {
    if (splash && !splash.isDestroyed()) splash.close();
  });
  mainWindow.once('ready-to-show', () => {
    if (splash && !splash.isDestroyed()) splash.close();
  });
  setTimeout(() => {
    if (splash && !splash.isDestroyed()) splash.close();
  }, 8000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
