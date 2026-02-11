import { app, safeStorage } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const AUTH_STORE_FILENAME = 'auth-store.json';
const STORAGE_VERSION = 1;

function getAuthStorePath() {
  return path.join(app.getPath('userData'), AUTH_STORE_FILENAME);
}

async function ensureAuthDir() {
  const dir = app.getPath('userData');
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

function deriveKey(salt) {
  const secret = process.env.AUTH_ENCRYPTION_SECRET || `${app.getName()}|${app.getPath('userData')}`;
  return crypto.scryptSync(secret, salt, 32);
}

function encryptWithSafeStorage(data) {
  const payload = safeStorage.encryptString(JSON.stringify(data)).toString('base64');
  return { v: STORAGE_VERSION, enc: 'safeStorage', payload };
}

function decryptWithSafeStorage(record) {
  const buffer = Buffer.from(record.payload, 'base64');
  const text = safeStorage.decryptString(buffer);
  return JSON.parse(text);
}

function encryptWithAes(data) {
  const iv = crypto.randomBytes(12);
  const salt = crypto.randomBytes(16);
  const key = deriveKey(salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    v: STORAGE_VERSION,
    enc: 'aes-256-gcm',
    payload: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    salt: salt.toString('base64'),
  };
}

function decryptWithAes(record) {
  const iv = Buffer.from(record.iv, 'base64');
  const salt = Buffer.from(record.salt, 'base64');
  const tag = Buffer.from(record.tag, 'base64');
  const payload = Buffer.from(record.payload, 'base64');
  const key = deriveKey(salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

async function writeFileAtomic(filePath, content) {
  const dir = await ensureAuthDir();
  let lastError;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const tempPath = path.join(
      dir,
      `${AUTH_STORE_FILENAME}.tmp-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    );
    try {
      await fs.writeFile(tempPath, content, 'utf8');
      try {
        await fs.rename(tempPath, filePath);
      } catch (error) {
        if (error?.code === 'EPERM' || error?.code === 'EACCES' || error?.code === 'EEXIST') {
          await fs.rm(filePath, { force: true });
          await fs.rename(tempPath, filePath);
        } else {
          throw error;
        }
      }
      return true;
    } catch (error) {
      lastError = error;
      if (error?.code === 'EPERM' || error?.code === 'EACCES') {
        await new Promise((resolve) => setTimeout(resolve, 80 * (attempt + 1)));
        continue;
      }
      break;
    } finally {
      await fs.rm(tempPath, { force: true }).catch(() => {});
    }
  }
  console.error('[auth]', { event: 'auth_write_failed', message: lastError?.message, code: lastError?.code });
  return false;
}

async function backupCorruptFile(raw) {
  const filePath = getAuthStorePath();
  const backupPath = `${filePath}.corrupt-${Date.now()}`;
  try {
    await fs.writeFile(backupPath, raw, 'utf8');
    console.warn('[auth]', { event: 'auth_corrupt_backed_up', path: backupPath });
  } catch (error) {
    console.error('[auth]', { event: 'auth_corrupt_backup_failed', message: error?.message });
  }
}

function isLegacyJson(data) {
  return data && typeof data === 'object' && data.version && Array.isArray(data.users) && !data.enc;
}

function isEncryptedRecord(data) {
  return data && typeof data === 'object' && typeof data.enc === 'string' && typeof data.payload === 'string';
}

export async function saveEncryptedAuth(data) {
  const filePath = getAuthStorePath();
  const encryptionAvailable = safeStorage.isEncryptionAvailable();
  const record = encryptionAvailable ? encryptWithSafeStorage(data) : encryptWithAes(data);
  if (!encryptionAvailable) {
    console.warn('[auth]', { event: 'encryption_fallback', mode: 'aes-256-gcm' });
  }
  const ok = await writeFileAtomic(filePath, JSON.stringify(record));
  if (ok) console.info('[auth]', { event: 'auth_saved', encryption: record.enc });
  return ok;
}

export async function loadEncryptedAuth() {
  const filePath = getAuthStorePath();
  try {
    await ensureAuthDir();
    const raw = await fs.readFile(filePath, 'utf8');
    if (!raw.trim()) return null;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      await backupCorruptFile(raw);
      return null;
    }
    if (isLegacyJson(parsed)) {
      console.info('[auth]', { event: 'auth_legacy_detected' });
      await saveEncryptedAuth(parsed);
      return parsed;
    }
    if (!isEncryptedRecord(parsed)) {
      await backupCorruptFile(raw);
      return null;
    }
    let data;
    if (parsed.enc === 'safeStorage') {
      data = decryptWithSafeStorage(parsed);
    } else if (parsed.enc === 'aes-256-gcm') {
      data = decryptWithAes(parsed);
    } else {
      console.warn('[auth]', { event: 'auth_unknown_encryption', enc: parsed.enc });
      return null;
    }
    console.info('[auth]', { event: 'auth_loaded', encryption: parsed.enc });
    return data;
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    if (error?.code === 'EPERM' || error?.code === 'EACCES') {
      console.error('[auth]', { event: 'auth_permission_error', code: error.code });
      return null;
    }
    console.error('[auth]', { event: 'auth_load_failed', message: error?.message });
    return null;
  }
}

export async function clearEncryptedAuth() {
  const filePath = getAuthStorePath();
  try {
    await fs.rm(filePath, { force: true });
    console.info('[auth]', { event: 'auth_cleared' });
    return true;
  } catch (error) {
    console.error('[auth]', { event: 'auth_clear_failed', message: error?.message });
    return false;
  }
}
