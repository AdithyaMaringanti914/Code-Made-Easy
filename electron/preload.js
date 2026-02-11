import { contextBridge, ipcRenderer } from 'electron';

function safeInvoke(channel, payload) {
  return ipcRenderer.invoke(channel, payload);
}

function safeOn(channel, callback) {
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

let sessionToken = null;

async function invokeCommand(commandId, payload, meta) {
  try {
    const result = await safeInvoke('ipc:execute', { commandId, payload, meta });
    if (result && typeof result === 'object' && result.__ipcError) {
      throw new Error(result.__ipcError);
    }
    return result;
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    if (rawMessage.includes('offline')) {
      throw new Error('offline');
    }
    const normalized = rawMessage.replace(/^Error invoking remote method 'ipc:execute':\s*/i, '');
    throw new Error(normalized || 'ipc_error');
  }
}

const ideAPI = {
  async openFolder(meta) {
    const result = await invokeCommand('open-folder', {}, meta);
    if (result?.token) sessionToken = result.token;
    return result;
  },
  async readFile(filePath, meta) {
    return invokeCommand('read-file', { filePath, token: sessionToken }, meta);
  },
  async saveFile(filePath, content, meta) {
    return invokeCommand('save-file', { filePath, content, token: sessionToken }, meta);
  },
  async getSystemInfo(meta) {
    return invokeCommand('get-system-info', {}, meta);
  },
  async appHealth(meta) {
    return invokeCommand('app:health', {}, meta);
  },
  async getWorkspaceMetadata(meta) {
    return invokeCommand('workspace:metadata', {}, meta);
  },
  async beginAuth(provider, role) {
    return invokeCommand('auth:begin', { provider, role });
  },
  async getCurrentUser() {
    return invokeCommand('auth:current', {});
  },
  async localSignup(payload) {
    return invokeCommand('auth:local-signup', payload);
  },
  async localLogin(payload) {
    return invokeCommand('auth:local-login', payload);
  },
  async logoutAuth() {
    return invokeCommand('auth:logout', {});
  },
  async authSave(token) {
    return invokeCommand('auth:save', token);
  },
  async authLoad() {
    return invokeCommand('auth:load', {});
  },
  async authClear() {
    return invokeCommand('auth:clear', {});
  },
  async setPermissionContext(context) {
    return safeInvoke('permission:set-context', context);
  },
  async clearPermissionContext() {
    sessionToken = null;
    return safeInvoke('permission:clear-context');
  },
  onFolderData(callback) {
    return safeOn('folder-data', callback);
  },
  onFileContent(callback) {
    return safeOn('file-content', callback);
  },
  onWindowState(callback) {
    return safeOn('window-state', callback);
  },
  onAuthStatus(callback) {
    return safeOn('auth-status', callback);
  },
  async minimizeWindow(meta) {
    return invokeCommand('window:minimize', {}, meta);
  },
  async toggleMaximizeWindow(meta) {
    return invokeCommand('window:toggle-maximize', {}, meta);
  },
  async closeWindow(meta) {
    return invokeCommand('window:close', {}, meta);
  },
  async isMaximized(meta) {
    return invokeCommand('window:is-maximized', {}, meta);
  },
};

contextBridge.exposeInMainWorld('ideAPI', ideAPI);
