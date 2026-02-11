/// <reference types="vite/client" />

type IDEFileNode =
  | {
      type: "directory";
      name: string;
      path: string;
      children: IDEFileNode[];
    }
  | {
      type: "file";
      name: string;
      path: string;
    };

type IDEFolderData = {
  rootPath: string;
  nodes: IDEFileNode[];
  truncated: boolean;
  token: string;
};

type IDEFileContent = {
  filePath: string;
  content: string;
};

type IDESystemInfo = {
  platform: string;
  arch: string;
  release: string;
  hostname: string;
  cpuModel: string | null;
  totalMem: number;
  electron: string;
  chrome: string;
  node: string;
};

type IDEHealthInfo = {
  ok: boolean;
  uptime: number;
  version: string;
};

type IDEWorkspaceMetadata = {
  hasWorkspace: boolean;
  projectName: string | null;
};

type IDEAuthProvider = "google" | "github" | "local";

type IDEAuthUser = {
  id: string;
  provider: IDEAuthProvider;
  name: string;
  email: string;
  avatar: string | null;
  role: IDEPermissionContext["assignedRole"];
};

type IDEAuthToken = {
  userId: string;
  provider: IDEAuthProvider;
  issuedAt: string;
  expiresAt: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  tokenType?: string | null;
  scope?: string | null;
};

type IDEWindowState = {
  maximized: boolean;
};

type IDEAuthStatus = {
  online: boolean;
  checking: boolean;
  lastCheckedAt: string | null;
  latencyMs: number | null;
  errorType: string | null;
  message: string | null;
};

type IDEPermissionContext = {
  actorId: string;
  actorType: string;
  assignedRole: "developer" | "tester" | "deployer" | "beginner" | "system" | "anonymous";
  metadata?: Record<string, unknown>;
  source?: "ui" | "assistant" | "ipc" | "system";
  executionChainId?: string;
  contextIdentifier?: string;
};

type IDECommandMeta = {
  source?: "ui" | "assistant" | "ipc" | "system";
  executionChainId?: string;
  contextIdentifier?: string;
};

interface Window {
  ideAPI?: {
    openFolder: (meta?: IDECommandMeta) => Promise<IDEFolderData | null>;
    readFile: (filePath: string, meta?: IDECommandMeta) => Promise<IDEFileContent>;
    saveFile: (filePath: string, content: string, meta?: IDECommandMeta) => Promise<{ ok: boolean }>;
    getSystemInfo: (meta?: IDECommandMeta) => Promise<IDESystemInfo>;
    appHealth: (meta?: IDECommandMeta) => Promise<IDEHealthInfo>;
    getWorkspaceMetadata: (meta?: IDECommandMeta) => Promise<IDEWorkspaceMetadata>;
    beginAuth: (provider: IDEAuthProvider, role?: IDEPermissionContext["assignedRole"]) => Promise<IDEAuthUser>;
    getCurrentUser: () => Promise<IDEAuthUser | null>;
    localSignup: (payload: { email: string; password: string; name?: string; role?: IDEPermissionContext["assignedRole"] }) => Promise<IDEAuthUser>;
    localLogin: (payload: { email: string; password: string; role?: IDEPermissionContext["assignedRole"] }) => Promise<IDEAuthUser>;
    logoutAuth: () => Promise<{ ok: boolean }>;
    authSave: (token: IDEAuthToken) => Promise<{ ok: boolean }>;
    authLoad: () => Promise<IDEAuthToken | null>;
    authClear: () => Promise<{ ok: boolean }>;
    setPermissionContext: (context: IDEPermissionContext) => Promise<{ ok: boolean }>;
    clearPermissionContext: () => Promise<{ ok: boolean }>;
    onFolderData: (cb: (data: IDEFolderData) => void) => () => void;
    onFileContent: (cb: (data: IDEFileContent) => void) => () => void;
    onWindowState: (cb: (data: IDEWindowState) => void) => () => void;
    onAuthStatus: (cb: (data: IDEAuthStatus) => void) => () => void;
    minimizeWindow: (meta?: IDECommandMeta) => Promise<{ ok: boolean }>;
    toggleMaximizeWindow: (meta?: IDECommandMeta) => Promise<{ ok: boolean; maximized?: boolean }>;
    closeWindow: (meta?: IDECommandMeta) => Promise<{ ok: boolean }>;
    isMaximized: (meta?: IDECommandMeta) => Promise<{ maximized: boolean }>;
  };
}
