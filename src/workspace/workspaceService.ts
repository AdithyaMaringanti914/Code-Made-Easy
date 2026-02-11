import {
  AssistantContextProvider,
  EditorSession,
  FileMetadata,
  FileNode,
  IndexEvictionStats,
  IndexMemoryMetrics,
  IndexDriftStatus,
  IndexValidationState,
  Project,
  SymbolPlaceholder,
  SymbolStoreEntry,
  Workspace,
  WorkspaceIndex,
} from './domain';
import { permissionSystem } from '@/permissions/system';
import type { PermissionGateway } from '@/permissions/system';
import { TerminalExecutionService, type TerminalExecutionRequest, type TerminalExecutionResult } from '@/terminal/terminalService';

/** Snapshot contract exposed to UI and Zustand without allowing direct mutation. */
export interface WorkspaceSnapshot {
  workspace: Workspace;
  activeFilePath: string | null;
  activeSession: EditorSession | null;
  fileTreeTruncated: boolean;
  lastError: string | null;
  version: number;
}

/** Default assistant context generator using workspace domain models only. */
export class DefaultAssistantContextProvider implements AssistantContextProvider {
  buildContext(workspace: Workspace): string {
    const project = workspace.activeProject;
    const projectName = project?.projectName ?? 'No Project';
    const rootPath = project?.rootPath ?? 'N/A';
    const openFiles = workspace.openEditorSessions.map((s) => s.filePath);
    const index = workspace.workspaceIndex;
    const indexedCount = index.indexedFiles.length;
    const dirtyCount = workspace.openEditorSessions.filter((s) => s.isDirty).length;
    const languages = summarizeLanguageStats(index.languageStats);
    const stability = index.validation.status;
    const drift = index.driftStatus;

    return [
      `Project: ${projectName}`,
      `Root: ${rootPath}`,
      `Open Files: ${openFiles.length ? openFiles.join(', ') : 'None'}`,
      `Dirty Files: ${dirtyCount}`,
      `Index Status: ${index.indexingStatus}`,
      `Index Stability: ${stability}`,
      `Index Drift: ${drift}`,
      `Indexed Files: ${indexedCount}`,
      `Index Version: ${index.indexVersion}`,
      `Languages: ${languages}`,
    ].join('\n');
  }
}

/** Central workspace service acting as the single source of truth. */
class WorkspaceService {
  private workspace: Workspace;
  private activeFilePath: string | null = null;
  private fileTreeTruncated = false;
  private lastError: string | null = null;
  private subscribers = new Set<(snapshot: WorkspaceSnapshot) => void>();
  private assistantProvider: AssistantContextProvider;
  private permissionGateway: PermissionGateway;
  private snapshotVersion = 0;
  private requestSeq = 0;
  private activeRootNormalized: string | null = null;
  private openFileRequests = new Map<string, number>();
  private saveFileRequests = new Map<string, number>();
  private openProjectRequestId = 0;
  private indexEngine: WorkspaceIndexEngine;
  private indexQuery: WorkspaceIndexQueryService;
  private terminalService: TerminalExecutionService;

  constructor(provider: AssistantContextProvider, permissionGateway: PermissionGateway) {
    this.assistantProvider = provider;
    this.permissionGateway = permissionGateway;
    this.workspace = {
      activeProject: null,
      openEditorSessions: [],
      workspaceSettings: {
        autosaveEnabled: false,
        maxOpenEditors: 20,
      },
      workspaceIndex: createEmptyIndex(),
    };
    this.indexEngine = new WorkspaceIndexEngine(() => this.workspace, (next) => this.applyIndex(next));
    this.indexQuery = new WorkspaceIndexQueryService(
      () => this.workspace.workspaceIndex,
      () => this.workspace.openEditorSessions,
    );
    this.terminalService = new TerminalExecutionService({
      permissionGateway,
      permissionContext: permissionSystem.context,
      auditLogger: permissionSystem.audit,
      getWorkspaceRoot: () => this.activeRootNormalized,
      getWorkspaceIndex: () => this.workspace.workspaceIndex,
    });
  }

  subscribe(listener: (snapshot: WorkspaceSnapshot) => void) {
    this.subscribers.add(listener);
    listener(this.getSnapshot());
    return () => this.subscribers.delete(listener);
  }

  getSnapshot(): WorkspaceSnapshot {
    /* Snapshot is deeply frozen to prevent UI mutation of domain state. */
    const snapshot: WorkspaceSnapshot = {
      workspace: cloneWorkspace(this.workspace),
      activeFilePath: this.activeFilePath,
      activeSession: this.activeFilePath
        ? this.workspace.openEditorSessions.find((s) => s.filePath === this.activeFilePath) ?? null
        : null,
      fileTreeTruncated: this.fileTreeTruncated,
      lastError: this.lastError,
      version: this.snapshotVersion,
    };
    return deepFreeze(snapshot);
  }

  getAssistantContext(): string {
    return this.assistantProvider.buildContext(this.workspace);
  }

  async openProject(): Promise<boolean> {
    /* Request sequencing prevents stale async open results from overriding newer state. */
    const requestId = ++this.openProjectRequestId;
    try {
      if (!this.authorizeOperation('OPEN_PROJECT', { type: 'project' })) return false;
      if (!window.ideAPI) {
        this.setError('Desktop APIs are not available in browser mode.');
        return false;
      }
      const result = await window.ideAPI.openFolder();
      if (!result) return false;
      if (requestId !== this.openProjectRequestId) return false;
      /* Root path is normalized once and reused for boundary enforcement. */
      const normalizedRoot = normalizePath(result.rootPath);
      const projectName = basename(result.rootPath);
      const project: Project = {
        rootPath: normalizedRoot,
        projectName,
        fileTree: mapFileTree(result.nodes),
        projectMetadata: {
          loadedAt: new Date().toISOString(),
          truncated: result.truncated,
        },
      };
      this.workspace.activeProject = project;
      this.workspace.openEditorSessions = [];
      this.activeFilePath = null;
      this.activeRootNormalized = normalizedRoot;
      this.fileTreeTruncated = result.truncated;
      this.lastError = null;
      this.updateWorkspaceIndex();
      this.notify();
      return true;
    } catch (err) {
      this.setError(err instanceof Error ? err.message : 'Failed to open folder');
      return false;
    }
  }

  async openFile(filePath: string): Promise<boolean> {
    /* Sequenced request id ensures latest open is authoritative for this path. */
    const requestId = ++this.requestSeq;
    try {
      if (!this.authorizeOperation('OPEN_FILE', { type: 'file', path: filePath })) return false;
      if (!window.ideAPI) {
        this.setError('Desktop APIs are not available in browser mode.');
        return false;
      }
      /* Normalization and boundary validation guard IPC access. */
      const normalizedPath = this.normalizeAndValidatePath(filePath);
      if (!normalizedPath) return false;
      this.openFileRequests.set(normalizedPath, requestId);
      const existing = this.workspace.openEditorSessions.find((s) => s.filePath === normalizedPath);
      if (existing) {
        this.activeFilePath = normalizedPath;
        this.lastError = null;
        this.indexEngine.scheduleFileUpdate(normalizedPath, existing.content);
        this.notify();
        return true;
      }
      const file = await window.ideAPI.readFile(normalizedPath);
      if (this.openFileRequests.get(normalizedPath) !== requestId) return false;
      const session: EditorSession = {
        filePath: normalizedPath,
        content: file.content,
        isDirty: false,
        language: languageFromPath(normalizedPath),
        cursorPosition: { line: 1, column: 1 },
        lastSavedTimestamp: Date.now(),
      };
      const nextSessions = [...this.workspace.openEditorSessions, session];
      const maxEditors = this.workspace.workspaceSettings.maxOpenEditors;
      this.workspace.openEditorSessions = nextSessions.slice(-maxEditors);
      this.activeFilePath = normalizedPath;
      this.lastError = null;
      this.indexEngine.scheduleFileUpdate(normalizedPath, file.content);
      this.notify();
      return true;
    } catch (err) {
      this.setError(err instanceof Error ? err.message : 'Failed to read file');
      return false;
    }
  }

  setActiveFile(filePath: string) {
    if (!this.authorizeOperation('SET_ACTIVE_FILE', { type: 'file', path: filePath })) return;
    const normalizedPath = normalizePath(filePath);
    if (!this.workspace.openEditorSessions.some((s) => s.filePath === normalizedPath)) return;
    this.activeFilePath = normalizedPath;
    this.notify();
  }

  closeFile(filePath: string) {
    if (!this.authorizeOperation('CLOSE_FILE', { type: 'file', path: filePath })) return;
    const normalizedPath = normalizePath(filePath);
    const nextSessions = this.workspace.openEditorSessions.filter((s) => s.filePath !== normalizedPath);
    if (nextSessions.length === this.workspace.openEditorSessions.length) return;
    this.workspace.openEditorSessions = nextSessions;
    if (this.activeFilePath === normalizedPath) {
      this.activeFilePath = nextSessions[nextSessions.length - 1]?.filePath ?? null;
    }
    this.notify();
  }

  updateFileContent(filePath: string, content: string) {
    if (!this.authorizeOperation('EDIT_FILE', { type: 'file', path: filePath })) return;
    const normalizedPath = normalizePath(filePath);
    const session = this.workspace.openEditorSessions.find((s) => s.filePath === normalizedPath);
    if (!session) return;
    session.content = content;
    session.isDirty = true;
    this.indexEngine.scheduleFileUpdate(normalizedPath, content);
    this.notify();
  }

  async saveFile(filePath: string): Promise<boolean> {
    /* Sequenced request id prevents stale saves from clearing dirty state. */
    const requestId = ++this.requestSeq;
    try {
      if (!this.authorizeOperation('SAVE_FILE', { type: 'file', path: filePath })) return false;
      if (!window.ideAPI) {
        this.setError('Desktop APIs are not available in browser mode.');
        return false;
      }
      /* Normalization and boundary validation guard IPC access. */
      const normalizedPath = this.normalizeAndValidatePath(filePath);
      if (!normalizedPath) return false;
      this.saveFileRequests.set(normalizedPath, requestId);
      const session = this.workspace.openEditorSessions.find((s) => s.filePath === normalizedPath);
      if (!session) return false;
      await window.ideAPI.saveFile(normalizedPath, session.content);
      if (this.saveFileRequests.get(normalizedPath) !== requestId) return false;
      session.isDirty = false;
      session.lastSavedTimestamp = Date.now();
      this.lastError = null;
      this.indexEngine.scheduleFileUpdate(normalizedPath, session.content);
      this.notify();
      return true;
    } catch (err) {
      this.setError(err instanceof Error ? err.message : 'Failed to save file');
      return false;
    }
  }

  async saveActiveFile(): Promise<boolean> {
    if (!this.activeFilePath) return false;
    return this.saveFile(this.activeFilePath);
  }

  updateWorkspaceIndex() {
    if (!this.authorizeOperation('UPDATE_WORKSPACE_INDEX', { type: 'index' })) return;
    this.indexEngine.scheduleFullIndex();
  }

  searchFilesByPattern(pattern: string, limit = 200) {
    return this.indexQuery.searchByPattern(pattern, limit);
  }

  searchFilesByLanguage(language: string, limit = 200) {
    return this.indexQuery.searchByLanguage(language, limit);
  }

  lookupSymbols(query: string, limit = 200) {
    return this.indexQuery.lookupSymbols(query, limit);
  }

  getIndexedContext(filePath: string, maxLines = 40, maxChars = 4000) {
    return this.indexQuery.extractContext(filePath, maxLines, maxChars);
  }

  getSemanticProjectSlice(options?: { pattern?: string; language?: string; limit?: number }) {
    return this.indexQuery.semanticSlice(options);
  }

  async executeTerminalCommand(request: TerminalExecutionRequest): Promise<TerminalExecutionResult> {
    const result = await this.terminalService.execute(request);
    if (result.status !== 'success') {
      this.setError(result.reason ?? 'Terminal execution failed');
    }
    return result;
  }

  private setError(message: string) {
    this.lastError = message;
    this.notify();
  }

  private notify() {
    /* Version increments ensure snapshot ordering for consumers. */
    this.snapshotVersion += 1;
    const snapshot = this.getSnapshot();
    this.subscribers.forEach((listener) => listener(snapshot));
  }

  private applyIndex(next: WorkspaceIndex) {
    this.workspace.workspaceIndex = next;
    this.notify();
  }

  private authorizeOperation(operation: Parameters<PermissionGateway['authorizeOperation']>[0], target: Parameters<PermissionGateway['authorizeOperation']>[1]) {
    const decision = this.permissionGateway.authorizeOperation(operation, target);
    if (!decision.granted) {
      this.setError(decision.reason ?? 'Permission denied');
      return false;
    }
    return true;
  }

  private normalizeAndValidatePath(filePath: string): string | null {
    /* Prevent out-of-workspace path access regardless of UI inputs. */
    const activeRoot = this.activeRootNormalized;
    if (!activeRoot) {
      this.setError('No workspace root available.');
      return null;
    }
    const normalizedPath = normalizePath(filePath);
    if (!isPathWithinRoot(normalizedPath, activeRoot)) {
      this.setError('File access denied outside workspace root.');
      return null;
    }
    return normalizedPath;
  }
}

class WorkspaceIndexEngine {
  private runId = 0;
  private scheduled = false;
  private pendingFull = false;
  private pendingUpdates = new Map<string, { content?: string; touchedAt: number }>();
  private indexVersion = 0;
  private queue: Array<{ type: 'full' | 'incremental'; priority: number; queuedAt: number }> = [];
  private lastRunAt = 0;
  private evictionStats: IndexEvictionStats = { lastPrunedAt: null, lastEvictedCount: 0, totalEvicted: 0 };

  constructor(
    private getWorkspace: () => Workspace,
    private applyIndex: (next: WorkspaceIndex) => void,
  ) {}

  scheduleFullIndex() {
    this.pendingFull = true;
    this.queue = this.queue.filter((job) => job.type !== 'incremental');
    this.enqueue('full', 2);
    this.schedule();
  }

  scheduleFileUpdate(filePath: string, content?: string) {
    if (!filePath) return;
    this.pendingUpdates.set(filePath, { content, touchedAt: Date.now() });
    if (!this.pendingFull) {
      this.enqueue('incremental', 1);
    }
    this.schedule();
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    const delay = this.computeDelay();
    setTimeout(() => this.run(), delay);
  }

  private run() {
    this.scheduled = false;
    const runId = ++this.runId;
    const workspace = this.getWorkspace();
    if (!workspace.activeProject) {
      this.applyIndex(createEmptyIndex());
      return;
    }
    const snapshotId = computeWorkspaceSnapshotId(workspace.activeProject);
    const current = workspace.workspaceIndex;
    const drift = detectDrift(current, workspace.activeProject, workspace.openEditorSessions);
    const needsFull =
      this.pendingFull ||
      current.workspaceSnapshotId !== snapshotId ||
      current.indexedFiles.length === 0 ||
      drift.status !== 'clean';
    this.pendingFull = false;
    if (needsFull) {
      this.pendingUpdates.clear();
      const nextIndex: WorkspaceIndex = {
        ...current,
        indexingStatus: 'indexing',
        driftStatus: drift.status,
        driftReasons: drift.reasons,
        lastDriftDetectedAt: drift.detectedAt,
        pendingReindex: true,
      };
      this.applyIndex(nextIndex);
      Promise.resolve().then(() => {
        const next = buildFullIndex(workspace, snapshotId, ++this.indexVersion, this.evictionStats);
        this.commit(runId, next);
      });
      return;
    }
    if (this.pendingUpdates.size === 0) return;
    const updates = new Map(this.pendingUpdates);
    this.pendingUpdates.clear();
    this.applyIndex({ ...current, indexingStatus: 'indexing' });
    Promise.resolve().then(() => {
      const next = applyIncrementalUpdates(current, workspace, updates, snapshotId, ++this.indexVersion, this.evictionStats);
      this.commit(runId, next);
    });
  }

  private commit(runId: number, next: WorkspaceIndex) {
    if (runId !== this.runId) return;
    const validated = validateIndex(next);
    if (validated.status === 'invalid') {
      const unsafeIndex: WorkspaceIndex = {
        ...next,
        indexingStatus: 'error',
        validation: validated,
        driftStatus: 'drifted',
        pendingReindex: true,
      };
      this.applyIndex(unsafeIndex);
      this.scheduleFullIndex();
      return;
    }
    this.applyIndex(next);
    this.lastRunAt = Date.now();
  }

  private enqueue(type: 'full' | 'incremental', priority: number) {
    this.queue = this.queue.filter((job) => job.type !== type);
    this.queue.push({ type, priority, queuedAt: Date.now() });
  }

  private computeDelay() {
    const now = Date.now();
    const sinceRun = now - this.lastRunAt;
    if (sinceRun < 50) return 50;
    if (this.queue.some((job) => job.type === 'full')) return 10;
    return 30;
  }
}

class WorkspaceIndexQueryService {
  constructor(
    private getIndex: () => WorkspaceIndex,
    private getSessions: () => EditorSession[],
  ) {}

  searchByPattern(pattern: string, limit: number) {
    const index = this.getIndex();
    if (!isIndexUsable(index)) return [];
    if (!pattern) return index.indexedFiles.slice(0, limit);
    const regex = patternToRegex(pattern);
    return index.indexedFiles.filter((filePath) => regex.test(filePath)).slice(0, limit);
  }

  searchByLanguage(language: string, limit: number) {
    const index = this.getIndex();
    if (!isIndexUsable(index)) return [];
    const target = language.toLowerCase();
    return index.indexedFiles.filter((filePath) => index.fileMetadata[filePath]?.language.toLowerCase() === target).slice(0, limit);
  }

  lookupSymbols(query: string, limit: number) {
    const index = this.getIndex();
    if (!isIndexUsable(index)) return [];
    const target = query.toLowerCase();
    return index.symbols.filter((symbol) => symbol.name.toLowerCase().includes(target)).slice(0, limit);
  }

  extractContext(filePath: string, maxLines: number, maxChars: number) {
    const normalized = normalizePath(filePath);
    const session = this.getSessions().find((entry) => entry.filePath === normalized);
    const meta = this.getIndex().fileMetadata[normalized];
    if (!session) {
      return {
        filePath: normalized,
        language: meta?.language ?? 'unknown',
        snippet: '',
        available: false,
        size: meta?.size ?? null,
      };
    }
    const lines = session.content.split(/\r?\n/);
    const snippet = lines.slice(0, maxLines).join('\n');
    const finalSnippet = snippet.length > maxChars ? snippet.slice(0, maxChars) : snippet;
    return {
      filePath: normalized,
      language: session.language,
      snippet: finalSnippet,
      available: true,
      size: session.content.length,
      truncated: snippet.length > maxChars,
    };
  }

  semanticSlice(options?: { pattern?: string; language?: string; limit?: number }) {
    const index = this.getIndex();
    if (!isIndexUsable(index)) {
      return {
        files: [],
        symbols: [],
        languageStats: {},
        indexStatus: index.indexingStatus,
        indexVersion: index.indexVersion,
      };
    }
    const limit = options?.limit ?? 200;
    let files = index.indexedFiles;
    if (options?.pattern) {
      const regex = patternToRegex(options.pattern);
      files = files.filter((filePath) => regex.test(filePath));
    }
    if (options?.language) {
      const target = options.language.toLowerCase();
      files = files.filter((filePath) => index.fileMetadata[filePath]?.language.toLowerCase() === target);
    }
    const selected = files.slice(0, limit);
    const symbolSet = new Set(selected);
    const symbols = index.symbols.filter((symbol) => symbolSet.has(symbol.filePath)).slice(0, limit);
    return {
      files: selected,
      symbols,
      languageStats: index.languageStats,
      indexStatus: index.indexingStatus,
      indexVersion: index.indexVersion,
    };
  }
}

function createEmptyIndex(): WorkspaceIndex {
  const budget = createDefaultSymbolBudget();
  return {
    indexedFiles: [],
    fileMetadata: {},
    symbols: [],
    references: [],
    symbolStore: {},
    symbolBudget: budget,
    languageStats: {},
    indexVersion: 0,
    workspaceSnapshotId: null,
    indexingStatus: 'idle',
    driftStatus: 'clean',
    driftReasons: [],
    lastDriftDetectedAt: null,
    pendingReindex: false,
    validation: createValidationState('stable', []),
    memoryMetrics: createMemoryMetrics(0, 0, 0, 0),
    evictionStats: { lastPrunedAt: null, lastEvictedCount: 0, totalEvicted: 0 },
    lastIndexedTimestamp: null,
    lastFullIndexTimestamp: null,
    lastIncrementalTimestamp: null,
  };
}

function computeWorkspaceSnapshotId(project: Project): string {
  const summary = summarizeFileTree(project.fileTree);
  const loadedAt = project.projectMetadata.loadedAt ?? '';
  const truncated = project.projectMetadata.truncated ? '1' : '0';
  return `${project.rootPath}|${summary.count}|${summary.latestModified}|${loadedAt}|${truncated}`;
}

function summarizeFileTree(nodes: FileNode[]) {
  let count = 0;
  let latestModified = 0;
  const walk = (items: FileNode[]) => {
    items.forEach((node) => {
      if (node.type === 'file') {
        count += 1;
        latestModified = Math.max(latestModified, node.lastModified ?? 0);
      }
      if (node.children?.length) walk(node.children);
    });
  };
  walk(nodes);
  return { count, latestModified };
}

function buildFilePathSet(nodes: FileNode[]) {
  const set = new Set<string>();
  const walk = (items: FileNode[]) => {
    items.forEach((node) => {
      if (node.type === 'file') {
        set.add(normalizePath(node.path));
      }
      if (node.children?.length) walk(node.children);
    });
  };
  walk(nodes);
  return set;
}

function buildFullIndex(workspace: Workspace, snapshotId: string, indexVersion: number, evictionStats: IndexEvictionStats): WorkspaceIndex {
  const fileMetadata = buildFileMetadata(workspace.activeProject?.fileTree ?? []);
  const indexedFiles = Object.keys(fileMetadata);
  const symbolBudget = createDefaultSymbolBudget();
  const symbolStore = buildSymbolStore(workspace.openEditorSessions, symbolBudget);
  const sessionSymbols = flattenSymbolStore(symbolStore, symbolBudget);
  const enrichedMetadata = applySessionMetadataOverrides(fileMetadata, workspace.openEditorSessions);
  const languageStats = computeLanguageStats(enrichedMetadata);
  const memoryMetrics = estimateIndexMemory(indexedFiles.length, Object.keys(enrichedMetadata).length, sessionSymbols.length, 0);
  const validation = validateIndex({
    indexedFiles,
    fileMetadata: enrichedMetadata,
    symbols: sessionSymbols,
    references: [],
    symbolStore,
    symbolBudget,
    languageStats,
    indexVersion,
    workspaceSnapshotId: snapshotId,
    indexingStatus: 'ready',
    driftStatus: 'clean',
    driftReasons: [],
    lastDriftDetectedAt: null,
    pendingReindex: false,
    validation: createValidationState('stable', []),
    memoryMetrics,
    evictionStats,
    lastIndexedTimestamp: null,
    lastFullIndexTimestamp: null,
    lastIncrementalTimestamp: null,
  });
  const now = Date.now();
  return {
    indexedFiles,
    fileMetadata: enrichedMetadata,
    symbols: sessionSymbols,
    references: [],
    symbolStore,
    symbolBudget,
    languageStats,
    indexVersion,
    workspaceSnapshotId: snapshotId,
    indexingStatus: 'ready',
    driftStatus: 'clean',
    driftReasons: [],
    lastDriftDetectedAt: null,
    pendingReindex: false,
    validation,
    memoryMetrics: { ...memoryMetrics, lastMeasuredAt: now },
    evictionStats,
    lastIndexedTimestamp: now,
    lastFullIndexTimestamp: now,
    lastIncrementalTimestamp: now,
  };
}

function applyIncrementalUpdates(
  current: WorkspaceIndex,
  workspace: Workspace,
  updates: Map<string, { content?: string; touchedAt: number }>,
  snapshotId: string,
  indexVersion: number,
  evictionStats: IndexEvictionStats,
): WorkspaceIndex {
  const nextMetadata: Record<string, FileMetadata> = { ...current.fileMetadata };
  const nextSymbolStore: Record<string, SymbolStoreEntry> = { ...current.symbolStore };
  updates.forEach((update, filePath) => {
    const normalized = normalizePath(filePath);
    const session = workspace.openEditorSessions.find((entry) => entry.filePath === normalized);
    const content = update.content ?? session?.content;
    const base = nextMetadata[normalized];
    const language = session?.language ?? base?.language ?? languageFromPath(normalized);
    const extension = base?.extension ?? getExtension(normalized);
    const size = content ? content.length : base?.size ?? null;
    const lastModified = update.touchedAt;
    nextMetadata[normalized] = {
      path: normalized,
      extension,
      language,
      size,
      lastModified,
      indexedAt: update.touchedAt,
    };
    if (content) {
      const symbols = extractSymbolsFromContent(normalized, content);
      nextSymbolStore[normalized] = {
        symbols: symbols.slice(0, current.symbolBudget.maxSymbolsPerFile),
        loaded: true,
        lastTouched: update.touchedAt,
      };
    }
  });
  const indexedSet = new Set(current.indexedFiles);
  updates.forEach((_update, filePath) => {
    indexedSet.add(normalizePath(filePath));
  });
  const indexedFiles = Array.from(indexedSet);
  const languageStats = computeLanguageStats(nextMetadata);
  const pruned = pruneSymbolStore(nextSymbolStore, current.symbolBudget, evictionStats);
  const flattenedSymbols = flattenSymbolStore(pruned.store, current.symbolBudget);
  const memoryMetrics = estimateIndexMemory(indexedFiles.length, Object.keys(nextMetadata).length, flattenedSymbols.length, current.references.length);
  const validation = validateIndex({
    ...current,
    indexedFiles,
    fileMetadata: nextMetadata,
    symbols: flattenedSymbols,
    symbolStore: pruned.store,
    languageStats,
    indexVersion,
    workspaceSnapshotId: snapshotId,
    indexingStatus: 'ready',
    driftStatus: current.driftStatus,
    driftReasons: current.driftReasons,
    lastDriftDetectedAt: current.lastDriftDetectedAt,
    pendingReindex: current.pendingReindex,
    validation: current.validation,
    memoryMetrics,
    evictionStats: pruned.evictionStats,
  });
  const now = Date.now();
  return {
    indexedFiles,
    fileMetadata: nextMetadata,
    symbols: flattenedSymbols,
    references: current.references,
    symbolStore: pruned.store,
    symbolBudget: current.symbolBudget,
    languageStats,
    indexVersion,
    workspaceSnapshotId: snapshotId,
    indexingStatus: 'ready',
    driftStatus: current.driftStatus,
    driftReasons: current.driftReasons,
    lastDriftDetectedAt: current.lastDriftDetectedAt,
    pendingReindex: current.pendingReindex,
    validation,
    memoryMetrics: { ...memoryMetrics, lastMeasuredAt: now },
    evictionStats: pruned.evictionStats,
    lastIndexedTimestamp: now,
    lastFullIndexTimestamp: current.lastFullIndexTimestamp,
    lastIncrementalTimestamp: now,
  };
}

function buildFileMetadata(nodes: FileNode[]): Record<string, FileMetadata> {
  const metadata: Record<string, FileMetadata> = {};
  const now = Date.now();
  const walk = (items: FileNode[]) => {
    items.forEach((node) => {
      if (node.type === 'file') {
        const normalized = normalizePath(node.path);
        metadata[normalized] = {
          path: normalized,
          extension: getExtension(normalized),
          language: languageFromPath(normalized),
          size: node.size ?? null,
          lastModified: node.lastModified ?? null,
          indexedAt: now,
        };
      }
      if (node.children?.length) walk(node.children);
    });
  };
  walk(nodes);
  return metadata;
}

function applySessionMetadataOverrides(metadata: Record<string, FileMetadata>, sessions: EditorSession[]) {
  const next = { ...metadata };
  sessions.forEach((session) => {
    const normalized = normalizePath(session.filePath);
    const base = next[normalized];
    next[normalized] = {
      path: normalized,
      extension: base?.extension ?? getExtension(normalized),
      language: session.language,
      size: session.content.length,
      lastModified: session.lastSavedTimestamp ?? Date.now(),
      indexedAt: Date.now(),
    };
  });
  return next;
}

function buildSymbolStore(sessions: EditorSession[], budget: { maxSymbols: number; maxSymbolsPerFile: number }) {
  const store: Record<string, SymbolStoreEntry> = {};
  sessions.forEach((session) => {
    const symbols = extractSymbolsFromContent(session.filePath, session.content);
    store[normalizePath(session.filePath)] = {
      symbols: symbols.slice(0, budget.maxSymbolsPerFile),
      loaded: true,
      lastTouched: session.lastSavedTimestamp ?? Date.now(),
    };
  });
  const pruned = pruneSymbolStore(store, budget, { lastPrunedAt: null, lastEvictedCount: 0, totalEvicted: 0 });
  return pruned.store;
}

function extractSymbolsFromContent(filePath: string, content: string): SymbolPlaceholder[] {
  const symbols: SymbolPlaceholder[] = [];
  const patterns: Array<{ regex: RegExp; kind: SymbolPlaceholder['kind'] }> = [
    { regex: /\bclass\s+([A-Za-z0-9_]+)/, kind: 'class' },
    { regex: /\binterface\s+([A-Za-z0-9_]+)/, kind: 'interface' },
    { regex: /\btype\s+([A-Za-z0-9_]+)/, kind: 'type' },
    { regex: /\bfunction\s+([A-Za-z0-9_]+)/, kind: 'function' },
    { regex: /\bconst\s+([A-Za-z0-9_]+)\s*=\s*\(/, kind: 'variable' },
  ];
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    patterns.forEach((pattern) => {
      const match = line.match(pattern.regex);
      if (match?.[1]) {
        symbols.push({
          name: match[1],
          kind: pattern.kind,
          filePath: normalizePath(filePath),
          line: index + 1,
        });
      }
    });
  });
  return symbols;
}

function flattenSymbolStore(store: Record<string, SymbolStoreEntry>, budget: { maxSymbols: number }) {
  const entries = Object.values(store);
  const merged: SymbolPlaceholder[] = [];
  entries.forEach((entry) => {
    merged.push(...entry.symbols);
  });
  return merged.slice(0, budget.maxSymbols);
}

function pruneSymbolStore(
  store: Record<string, SymbolStoreEntry>,
  budget: { maxSymbols: number; maxSymbolsPerFile: number },
  eviction: IndexEvictionStats,
) {
  let total = Object.values(store).reduce((acc, entry) => acc + entry.symbols.length, 0);
  const ordered = Object.entries(store).sort((a, b) => a[1].lastTouched - b[1].lastTouched);
  let evicted = 0;
  const nextStore = { ...store };
  ordered.forEach(([key, entry]) => {
    if (entry.symbols.length > budget.maxSymbolsPerFile) {
      const trimmed = entry.symbols.slice(0, budget.maxSymbolsPerFile);
      nextStore[key] = { ...entry, symbols: trimmed };
      total -= entry.symbols.length - trimmed.length;
      evicted += entry.symbols.length - trimmed.length;
    }
  });
  if (total > budget.maxSymbols) {
    for (const [key, entry] of ordered) {
      if (total <= budget.maxSymbols) break;
      delete nextStore[key];
      total -= entry.symbols.length;
      evicted += entry.symbols.length;
    }
  }
  const nextEviction = {
    lastPrunedAt: evicted > 0 ? Date.now() : eviction.lastPrunedAt,
    lastEvictedCount: evicted,
    totalEvicted: eviction.totalEvicted + evicted,
  };
  return { store: nextStore, evictionStats: nextEviction };
}

function computeLanguageStats(metadata: Record<string, FileMetadata>) {
  const stats: Record<string, number> = {};
  Object.values(metadata).forEach((entry) => {
    const key = entry.language || 'unknown';
    stats[key] = (stats[key] ?? 0) + 1;
  });
  return stats;
}

function summarizeLanguageStats(stats: Record<string, number>) {
  const entries = Object.entries(stats).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return 'None';
  return entries.slice(0, 6).map(([lang, count]) => `${lang}(${count})`).join(', ');
}

function detectDrift(index: WorkspaceIndex, project: Project, sessions: EditorSession[]) {
  const snapshotId = computeWorkspaceSnapshotId(project);
  const reasons: string[] = [];
  if (index.workspaceSnapshotId && index.workspaceSnapshotId !== snapshotId) {
    reasons.push('snapshot_mismatch');
  }
  const fileSummary = summarizeFileTree(project.fileTree);
  const countDelta = Math.abs(index.indexedFiles.length - fileSummary.count);
  const countThreshold = Math.max(50, Math.round(fileSummary.count * 0.05));
  if (countDelta > countThreshold) {
    reasons.push('bulk_workspace_change');
  }
  if (!project.projectMetadata.truncated) {
    const fileSet = buildFilePathSet(project.fileTree);
    let missingInTree = 0;
    Object.keys(index.fileMetadata).forEach((filePath) => {
      if (!fileSet.has(filePath)) missingInTree += 1;
    });
    let missingInIndex = 0;
    fileSet.forEach((filePath) => {
      if (!index.fileMetadata[filePath]) missingInIndex += 1;
    });
    if (missingInTree > 0) {
      reasons.push('index_missing_file_tree');
    }
    if (missingInIndex > 0) {
      reasons.push('file_tree_missing_index');
    }
  }
  sessions.forEach((session) => {
    if (!index.fileMetadata[session.filePath]) {
      reasons.push('missing_session_file');
    }
  });
  const status: IndexDriftStatus = reasons.length === 0 ? 'clean' : reasons.length > 1 ? 'drifted' : 'suspect';
  return {
    status,
    reasons,
    detectedAt: reasons.length ? Date.now() : null,
  };
}

function validateIndex(index: WorkspaceIndex): IndexValidationState {
  const issues: string[] = [];
  if (!index.workspaceSnapshotId) {
    issues.push('missing_snapshot_id');
  }
  const metadataKeys = Object.keys(index.fileMetadata);
  const indexedSet = new Set(index.indexedFiles);
  metadataKeys.forEach((key) => {
    if (!indexedSet.has(key)) issues.push('metadata_missing_in_index');
  });
  index.indexedFiles.forEach((filePath) => {
    if (!index.fileMetadata[filePath]) issues.push('index_missing_metadata');
  });
  index.symbols.forEach((symbol) => {
    if (!indexedSet.has(symbol.filePath)) issues.push('symbol_outside_index');
  });
  Object.keys(index.symbolStore).forEach((filePath) => {
    if (!indexedSet.has(filePath)) issues.push('symbol_store_outside_index');
  });
  if (index.references.length > 0) {
    const symbolNames = new Set(index.symbols.map((symbol) => symbol.name));
    index.references.forEach((reference) => {
      if (!symbolNames.has(reference.symbolName)) issues.push('reference_symbol_missing');
      if (!indexedSet.has(reference.filePath)) issues.push('reference_outside_index');
    });
  }
  return createValidationState(issues.length ? 'invalid' : 'stable', issues);
}

function createValidationState(status: IndexValidationState['status'], issues: string[]): IndexValidationState {
  return {
    status,
    lastValidatedAt: Date.now(),
    issues,
  };
}

function createMemoryMetrics(fileCount: number, metadataCount: number, symbolCount: number, referenceCount: number): IndexMemoryMetrics {
  const metadataBytes = metadataCount * 140;
  const symbolBytes = symbolCount * 96;
  const referenceBytes = referenceCount * 72;
  return {
    estimatedBytes: metadataBytes + symbolBytes + referenceBytes,
    metadataBytes,
    symbolBytes,
    referenceBytes,
    fileCount,
    symbolCount,
    referenceCount,
    lastMeasuredAt: Date.now(),
  };
}

function estimateIndexMemory(fileCount: number, metadataCount: number, symbolCount: number, referenceCount: number) {
  return createMemoryMetrics(fileCount, metadataCount, symbolCount, referenceCount);
}

function createDefaultSymbolBudget() {
  return {
    maxSymbols: 6000,
    maxSymbolsPerFile: 200,
  };
}

function isIndexUsable(index: WorkspaceIndex) {
  return (
    index.indexingStatus === 'ready' &&
    index.validation.status === 'stable' &&
    index.driftStatus === 'clean' &&
    !index.pendingReindex
  );
}

function getExtension(filePath: string) {
  const normalized = filePath.replace(/\\/g, '/');
  const base = normalized.split('/').pop() ?? normalized;
  const idx = base.lastIndexOf('.');
  return idx >= 0 ? base.slice(idx + 1).toLowerCase() : '';
}

function patternToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexBody = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${regexBody}$`, 'i');
}

function basename(p: string) {
  const normalized = p.replace(/\\/g, '/');
  return normalized.split('/').pop() || p;
}

function languageFromPath(filePath: string) {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
  if (lower.endsWith('.js') || lower.endsWith('.jsx')) return 'javascript';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.css')) return 'css';
  if (lower.endsWith('.html')) return 'html';
  if (lower.endsWith('.md')) return 'markdown';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  return 'plaintext';
}

function mapFileTree(nodes: IDEFileNode[]): FileNode[] {
  const timestamp = Date.now();
  return nodes.map((node) => {
    if (node.type === 'directory') {
      return {
        path: normalizePath(node.path),
        type: 'directory',
        lastModified: timestamp,
        children: mapFileTree(node.children),
      };
    }
    return {
      path: normalizePath(node.path),
      type: 'file',
      lastModified: timestamp,
    };
  });
}

function cloneWorkspace(workspace: Workspace): Workspace {
  return {
    activeProject: workspace.activeProject
      ? {
          rootPath: workspace.activeProject.rootPath,
          projectName: workspace.activeProject.projectName,
          fileTree: cloneFileTree(workspace.activeProject.fileTree),
          projectMetadata: { ...workspace.activeProject.projectMetadata },
        }
      : null,
    openEditorSessions: workspace.openEditorSessions.map((session) => ({ ...session, cursorPosition: { ...session.cursorPosition } })),
    workspaceSettings: { ...workspace.workspaceSettings },
    workspaceIndex: cloneIndex(workspace.workspaceIndex),
  };
}

function cloneIndex(index: WorkspaceIndex): WorkspaceIndex {
  return {
    indexedFiles: [...index.indexedFiles],
    fileMetadata: { ...index.fileMetadata },
    symbols: index.symbols.map((symbol) => ({ ...symbol })),
    references: index.references.map((reference) => ({ ...reference })),
    symbolStore: Object.fromEntries(
      Object.entries(index.symbolStore).map(([key, entry]) => [
        key,
        { symbols: entry.symbols.map((symbol) => ({ ...symbol })), loaded: entry.loaded, lastTouched: entry.lastTouched },
      ]),
    ),
    symbolBudget: { ...index.symbolBudget },
    languageStats: { ...index.languageStats },
    indexVersion: index.indexVersion,
    workspaceSnapshotId: index.workspaceSnapshotId,
    indexingStatus: index.indexingStatus,
    driftStatus: index.driftStatus,
    driftReasons: [...index.driftReasons],
    lastDriftDetectedAt: index.lastDriftDetectedAt,
    pendingReindex: index.pendingReindex,
    validation: { ...index.validation, issues: [...index.validation.issues] },
    memoryMetrics: { ...index.memoryMetrics },
    evictionStats: { ...index.evictionStats },
    lastIndexedTimestamp: index.lastIndexedTimestamp,
    lastFullIndexTimestamp: index.lastFullIndexTimestamp,
    lastIncrementalTimestamp: index.lastIncrementalTimestamp,
  };
}

function cloneFileTree(nodes: FileNode[]): FileNode[] {
  return nodes.map((node) => ({
    ...node,
    children: node.children ? cloneFileTree(node.children) : undefined,
  }));
}

function normalizePath(inputPath: string): string {
  /* Collapses relative segments and standardizes separators. */
  const raw = inputPath.replace(/\\/g, '/');
  const isWindowsDrive = /^[a-zA-Z]:/.test(raw);
  const [drive, rest] = isWindowsDrive ? [raw.slice(0, 2), raw.slice(2)] : ['', raw];
  const parts = rest.split('/').filter(Boolean);
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '.') continue;
    if (part === '..') {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  const prefix = drive ? `${drive}/` : raw.startsWith('/') ? '/' : '';
  return `${prefix}${stack.join('/')}`;
}

function isPathWithinRoot(filePath: string, rootPath: string): boolean {
  const normalizedFile = normalizePath(filePath);
  const normalizedRoot = normalizePath(rootPath);
  const isWindows = /^[a-zA-Z]:/.test(normalizedRoot);
  const file = isWindows ? normalizedFile.toLowerCase() : normalizedFile;
  const root = isWindows ? normalizedRoot.toLowerCase() : normalizedRoot;
  const rootWithSlash = root.endsWith('/') ? root : `${root}/`;
  return file === root || file.startsWith(rootWithSlash);
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;
  Object.freeze(value);
  Object.getOwnPropertyNames(value).forEach((prop) => {
    const current = (value as Record<string, unknown>)[prop];
    deepFreeze(current);
  });
  return value;
}

export const workspaceService = new WorkspaceService(new DefaultAssistantContextProvider(), permissionSystem.gateway);
