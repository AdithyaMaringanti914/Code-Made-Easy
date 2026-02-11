import type { Workspace } from '@/workspace/domain';
import type { AssistantContextSnapshot, ContextOptions, ExecutionRequest } from './types';

export interface AssistantContextBuilder {
  build: (request: ExecutionRequest) => AssistantContextSnapshot;
}

export class WorkspaceContextBuilder implements AssistantContextBuilder {
  private workspaceProvider: () => Workspace;

  constructor(workspaceProvider: () => Workspace) {
    this.workspaceProvider = workspaceProvider;
  }

  build(request: ExecutionRequest): AssistantContextSnapshot {
    const workspace = this.workspaceProvider();
    const project = workspace.activeProject;
    const options = request.contextOptions ?? {};
    const includeOpenFiles = options.includeOpenFiles ?? true;
    const includeDirtyFiles = options.includeDirtyFiles ?? true;
    const includeIndex = options.includeIndex ?? true;
    const includeIndexSummary = options.includeIndexSummary ?? true;
    const includeFileTree = options.includeFileTree ?? false;
    const requestedFiles = options.includeFilePaths ?? [];
    const maxFiles = options.maxFiles ?? 20;
    const maxIndexFiles = options.maxIndexFiles ?? maxFiles;
    const indexLanguageFilter = options.indexLanguageFilter ?? [];
    const indexPattern = options.indexPattern ?? '';
    const includeSymbols = options.includeSymbols ?? false;
    const openFiles = workspace.openEditorSessions.map((session) => session.filePath);
    const dirtyFiles = workspace.openEditorSessions.filter((session) => session.isDirty).map((session) => session.filePath);
    const index = workspace.workspaceIndex;
    const indexReady = includeIndex && index.indexingStatus === 'ready' && index.validation.status === 'stable' && index.driftStatus === 'clean';
    const indexedFiles = indexReady
      ? filterIndexFiles(index.indexedFiles, indexLanguageFilter, indexPattern, index.fileMetadata).slice(0, maxIndexFiles)
      : [];
    const languageStats = indexReady ? index.languageStats : undefined;
    const symbolHints = includeSymbols && indexReady ? index.symbols.slice(0, maxIndexFiles).map((symbol) => ({
      name: symbol.name,
      kind: symbol.kind,
      filePath: symbol.filePath,
      line: symbol.line,
    })) : undefined;
    const contextFiles = requestedFiles.length > 0 ? requestedFiles.slice(0, maxFiles) : indexedFiles.slice(0, maxFiles);
    const summaryParts = [
      `Project: ${project?.projectName ?? 'No Project'}`,
      `Root: ${project?.rootPath ?? 'N/A'}`,
      `Open Files: ${includeOpenFiles ? openFiles.slice(0, maxFiles).join(', ') || 'None' : 'Omitted'}`,
      `Dirty Files: ${includeDirtyFiles ? dirtyFiles.slice(0, maxFiles).join(', ') || 'None' : 'Omitted'}`,
      `Index Status: ${includeIndex ? index.indexingStatus : 'Omitted'}`,
      `Indexed Files: ${includeIndex ? indexedFiles.length : 0}`,
      includeIndexSummary ? `Index Version: ${includeIndex ? index.indexVersion : 0}` : 'Index Version: Omitted',
      includeIndexSummary && languageStats
        ? `Languages: ${summarizeLanguages(languageStats)}`
        : 'Languages: Omitted',
    ];

    const partial = requestedFiles.length > 0 || Boolean(options.maxFiles) || Boolean(options.maxIndexFiles);

    return {
      summary: summaryParts.join('\n'),
      projectName: project?.projectName,
      rootPath: project?.rootPath,
      openFiles: includeOpenFiles ? openFiles.slice(0, maxFiles) : undefined,
      dirtyFiles: includeDirtyFiles ? dirtyFiles.slice(0, maxFiles) : undefined,
      indexedFiles: includeIndex ? indexedFiles.slice(0, maxIndexFiles) : undefined,
      fileTree: includeFileTree ? project?.fileTree : undefined,
      indexStatus: includeIndex ? index.indexingStatus : undefined,
      indexVersion: includeIndex ? index.indexVersion : undefined,
      indexSummary: includeIndexSummary && indexReady ? buildIndexSummary(indexedFiles, languageStats) : undefined,
      languageStats,
      symbolHints,
      contextFiles: includeIndex ? contextFiles : requestedFiles.slice(0, maxFiles),
      partial,
    };
  }
}

function filterIndexFiles(
  files: string[],
  languageFilter: string[],
  pattern: string,
  metadata: Record<string, { language: string }>
): string[] {
  let results = files;
  if (languageFilter.length > 0) {
    const set = new Set(languageFilter.map((lang) => lang.toLowerCase()));
    results = results.filter((filePath) => {
      const entry = metadata[filePath];
      return entry ? set.has(entry.language.toLowerCase()) : false;
    });
  }
  if (pattern) {
    const regex = patternToRegex(pattern);
    results = results.filter((filePath) => regex.test(filePath));
  }
  return results;
}

function patternToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  const regexBody = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${regexBody}$`, 'i');
}

function summarizeLanguages(stats: Record<string, number>) {
  const entries = Object.entries(stats).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return 'None';
  return entries.slice(0, 6).map(([lang, count]) => `${lang}(${count})`).join(', ');
}

function buildIndexSummary(files: string[], stats?: Record<string, number>) {
  const total = files.length;
  const languages = stats ? summarizeLanguages(stats) : 'None';
  return `Files: ${total}\nLanguages: ${languages}`;
}
