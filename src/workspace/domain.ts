/** File-system node classification used across workspace state. */
export type FileNodeType = 'file' | 'directory';

/** Indexing lifecycle for workspace search and assistant context generation. */
export type WorkspaceIndexingStatus = 'idle' | 'indexing' | 'ready' | 'error';

/** Canonical file tree node used by workspace and indexing layers. */
export interface FileNode {
  path: string;
  type: FileNodeType;
  children?: FileNode[];
  lastModified: number;
  size?: number;
}

/** Project-scoped metadata that does not belong to UI state. */
export interface ProjectMetadata {
  [key: string]: string | number | boolean | null;
}

/** Active project definition bound to a workspace session. */
export interface Project {
  rootPath: string;
  projectName: string;
  fileTree: FileNode[];
  projectMetadata: ProjectMetadata;
}

/** Cursor position tracked per editor session for future restoration. */
export interface CursorPosition {
  line: number;
  column: number;
}

/** Editor session state for a single open file. */
export interface EditorSession {
  filePath: string;
  content: string;
  isDirty: boolean;
  language: string;
  cursorPosition: CursorPosition;
  lastSavedTimestamp: number | null;
}

export interface FileMetadata {
  path: string;
  extension: string;
  language: string;
  size: number | null;
  lastModified: number | null;
  indexedAt: number;
}

export type SymbolKind = 'function' | 'class' | 'interface' | 'type' | 'variable' | 'unknown';

export interface SymbolPlaceholder {
  name: string;
  kind: SymbolKind;
  filePath: string;
  signature?: string;
  line?: number;
}

export type ReferenceKind = 'import' | 'reference' | 'call' | 'definition' | 'unknown';

export interface ReferencePlaceholder {
  symbolName: string;
  kind: ReferenceKind;
  filePath: string;
  line?: number;
}

export type IndexDriftStatus = 'clean' | 'suspect' | 'drifted';

export type IndexStabilityStatus = 'stable' | 'degraded' | 'invalid';

export interface IndexMemoryMetrics {
  estimatedBytes: number;
  metadataBytes: number;
  symbolBytes: number;
  referenceBytes: number;
  fileCount: number;
  symbolCount: number;
  referenceCount: number;
  lastMeasuredAt: number | null;
}

export interface SymbolStoreEntry {
  symbols: SymbolPlaceholder[];
  loaded: boolean;
  lastTouched: number;
}

export interface IndexEvictionStats {
  lastPrunedAt: number | null;
  lastEvictedCount: number;
  totalEvicted: number;
}

export interface IndexValidationState {
  status: IndexStabilityStatus;
  lastValidatedAt: number | null;
  issues: string[];
}

export interface WorkspaceIndex {
  indexedFiles: string[];
  fileMetadata: Record<string, FileMetadata>;
  symbols: SymbolPlaceholder[];
  references: ReferencePlaceholder[];
  symbolStore: Record<string, SymbolStoreEntry>;
  symbolBudget: {
    maxSymbols: number;
    maxSymbolsPerFile: number;
  };
  languageStats: Record<string, number>;
  indexVersion: number;
  workspaceSnapshotId: string | null;
  indexingStatus: WorkspaceIndexingStatus;
  driftStatus: IndexDriftStatus;
  driftReasons: string[];
  lastDriftDetectedAt: number | null;
  pendingReindex: boolean;
  validation: IndexValidationState;
  memoryMetrics: IndexMemoryMetrics;
  evictionStats: IndexEvictionStats;
  lastIndexedTimestamp: number | null;
  lastFullIndexTimestamp: number | null;
  lastIncrementalTimestamp: number | null;
}

/** Settings controlling workspace-level behaviors. */
export interface WorkspaceSettings {
  autosaveEnabled: boolean;
  maxOpenEditors: number;
}

/** Aggregate workspace model that remains the single source of truth. */
export interface Workspace {
  activeProject: Project | null;
  openEditorSessions: EditorSession[];
  workspaceSettings: WorkspaceSettings;
  workspaceIndex: WorkspaceIndex;
}

/** Adapter contract for assistant context generation using domain models only. */
export interface AssistantContextProvider {
  buildContext(workspace: Workspace): string;
}
