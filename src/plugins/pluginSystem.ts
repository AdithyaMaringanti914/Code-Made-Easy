import { CAPABILITIES, type CapabilityId } from '@/permissions/domain';
import type { ToolDefinition } from '@/assistant/tooling';
import type { AssistantContextBuilder } from '@/assistant/context';
import type { AssistantContextSnapshot, ExecutionRequest } from '@/assistant/types';
import type { ToolExecutionManager } from '@/assistant/execution';

export type PluginStatus = 'registered' | 'loaded' | 'failed' | 'unloaded';

export interface PluginCompatibility {
  apiVersion: number;
  minAppVersion?: string;
  maxAppVersion?: string;
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  vendor?: string;
  description?: string;
  declaredCapabilities?: CapabilityId[];
  compatibility: PluginCompatibility;
}

export interface PluginRunnerContribution {
  id: string;
  description?: string;
  metadata?: Record<string, string>;
}

export interface PluginContextProvider {
  id: string;
  build: (request: ExecutionRequest, base: AssistantContextSnapshot) => Promise<Partial<AssistantContextSnapshot>> | Partial<AssistantContextSnapshot>;
}

export interface PluginHost {
  registerTool: (tool: ToolDefinition) => { ok: boolean; reason?: string; toolId?: string };
  registerContextProvider: (provider: PluginContextProvider) => { ok: boolean; reason?: string };
  declareRunnerContribution: (contribution: PluginRunnerContribution) => { ok: boolean; reason?: string };
}

export interface PluginDefinition {
  manifest: PluginManifest;
  activate: (host: PluginHost) => Promise<void> | void;
  deactivate?: () => Promise<void> | void;
}

export interface PluginRecord {
  manifest: PluginManifest;
  status: PluginStatus;
  tools: string[];
  contextProviders: PluginContextProvider[];
  runnerDeclarations: PluginRunnerContribution[];
  error?: string;
  loadedAt?: string;
  unloadedAt?: string;
}

export type PluginAuditEventType =
  | 'plugin_registered'
  | 'plugin_loaded'
  | 'plugin_unloaded'
  | 'plugin_failed'
  | 'plugin_rejected'
  | 'plugin_reload_required'
  | 'tool_registered'
  | 'context_registered'
  | 'runner_declared';

export interface PluginAuditEvent {
  type: PluginAuditEventType;
  pluginId: string;
  timestamp: string;
  reason?: string;
  metadata?: Record<string, string>;
}

export interface PluginAuditLogger {
  record: (event: PluginAuditEvent) => void;
  list: () => PluginAuditEvent[];
  subscribe: (listener: (event: PluginAuditEvent) => void) => () => void;
}

export interface PluginRegistryOptions {
  appVersion: string;
  apiVersion: number;
  maxToolsPerPlugin?: number;
  activationTimeoutMs?: number;
}

export interface PluginReloadState {
  required: boolean;
  pluginId?: string;
  reason?: string;
  timestamp?: string;
}

class InMemoryPluginAuditLogger implements PluginAuditLogger {
  private events: PluginAuditEvent[] = [];
  private listeners = new Set<(event: PluginAuditEvent) => void>();

  record(event: PluginAuditEvent) {
    this.events.push(event);
    this.listeners.forEach((listener) => listener(event));
  }

  list() {
    return [...this.events];
  }

  subscribe(listener: (event: PluginAuditEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export class CompositeAssistantContextBuilder implements AssistantContextBuilder {
  private base: AssistantContextBuilder;
  private providers: () => readonly PluginContextProvider[];
  private maxProviders: number;

  constructor(base: AssistantContextBuilder, providers: () => readonly PluginContextProvider[], maxProviders = 10) {
    this.base = base;
    this.providers = providers;
    this.maxProviders = maxProviders;
  }

  build(request: ExecutionRequest): AssistantContextSnapshot {
    const baseContext = this.base.build(request);
    const providers = this.providers().slice(0, this.maxProviders);
    let merged = { ...baseContext };
    providers.forEach((provider) => {
      const contribution = provider.build(request, baseContext);
      if (!contribution) return;
      if (contribution instanceof Promise) {
        throw new Error('Async context providers require useAsyncBuild');
      }
      merged = mergeContext(merged, contribution);
    });
    return merged;
  }

  async buildAsync(request: ExecutionRequest): Promise<AssistantContextSnapshot> {
    const baseContext = this.base.build(request);
    const providers = this.providers().slice(0, this.maxProviders);
    let merged = { ...baseContext };
    for (const provider of providers) {
      const contribution = await provider.build(request, baseContext);
      if (!contribution) continue;
      merged = mergeContext(merged, contribution);
    }
    return merged;
  }
}

export class PluginRegistry {
  private records = new Map<string, PluginRecord>();
  private toolOwners = new Map<string, string>();
  private contextProviders = new Map<string, PluginContextProvider[]>();
  private auditLogger: PluginAuditLogger;
  private toolManager: ToolExecutionManager;
  private options: Required<PluginRegistryOptions>;
  private sealed = false;
  private reloadState: PluginReloadState = { required: false };

  constructor(toolManager: ToolExecutionManager, options: PluginRegistryOptions, auditLogger?: PluginAuditLogger) {
    this.toolManager = toolManager;
    this.auditLogger = auditLogger ?? new InMemoryPluginAuditLogger();
    this.options = {
      appVersion: options.appVersion,
      apiVersion: options.apiVersion,
      maxToolsPerPlugin: options.maxToolsPerPlugin ?? 20,
      activationTimeoutMs: options.activationTimeoutMs ?? 5000,
    };
  }

  registerPlugin(definition: PluginDefinition) {
    if (this.sealed) {
      return this.requestReload(definition.manifest.id, 'runtime_reload_required');
    }
    const manifest = definition.manifest;
    const validation = validateManifest(manifest, this.options);
    if (!validation.ok) {
      this.auditLogger.record({
        type: 'plugin_rejected',
        pluginId: manifest.id,
        timestamp: new Date().toISOString(),
        reason: validation.reason,
      });
      return { ok: false, reason: validation.reason };
    }
    if (this.records.has(manifest.id)) {
      return { ok: false, reason: 'plugin_already_registered' };
    }
    this.records.set(manifest.id, {
      manifest,
      status: 'registered',
      tools: [],
      contextProviders: [],
      runnerDeclarations: [],
    });
    this.contextProviders.set(manifest.id, []);
    this.auditLogger.record({ type: 'plugin_registered', pluginId: manifest.id, timestamp: new Date().toISOString() });
    return { ok: true, reason: '' };
  }

  async loadPlugin(definition: PluginDefinition) {
    if (this.sealed) {
      return this.requestReload(definition.manifest.id, 'runtime_reload_required');
    }
    const record = this.records.get(definition.manifest.id);
    if (!record) {
      return { ok: false, reason: 'plugin_not_registered' };
    }
    if (record.status === 'loaded') {
      return { ok: true, reason: '' };
    }
    const activation = this.runWithTimeout(() => definition.activate(this.createHost(record)), this.options.activationTimeoutMs);
    try {
      await activation;
      record.status = 'loaded';
      record.loadedAt = new Date().toISOString();
      this.auditLogger.record({ type: 'plugin_loaded', pluginId: record.manifest.id, timestamp: record.loadedAt });
      return { ok: true, reason: '' };
    } catch (error) {
      record.status = 'failed';
      record.error = error instanceof Error ? error.message : 'plugin_activation_failed';
      this.auditLogger.record({
        type: 'plugin_failed',
        pluginId: record.manifest.id,
        timestamp: new Date().toISOString(),
        reason: record.error,
      });
      return { ok: false, reason: record.error };
    }
  }

  async unloadPlugin(pluginId: string, definition?: PluginDefinition) {
    if (this.sealed) {
      return this.requestReload(pluginId, 'runtime_reload_required');
    }
    const record = this.records.get(pluginId);
    if (!record) return { ok: false, reason: 'plugin_not_registered' };
    if (record.status === 'unloaded') return { ok: true, reason: '' };
    if (definition?.deactivate) {
      try {
        await definition.deactivate();
      } catch (error) {
        record.error = error instanceof Error ? error.message : 'plugin_deactivate_failed';
      }
    }
    record.tools.forEach((toolId) => {
      this.toolManager.removeTool(toolId);
      this.toolOwners.delete(toolId);
    });
    record.tools = [];
    record.contextProviders = [];
    record.runnerDeclarations = [];
    this.contextProviders.set(pluginId, []);
    record.status = 'unloaded';
    record.unloadedAt = new Date().toISOString();
    this.auditLogger.record({ type: 'plugin_unloaded', pluginId, timestamp: record.unloadedAt });
    return { ok: true, reason: '' };
  }

  getPlugin(pluginId: string) {
    return this.records.get(pluginId) ?? null;
  }

  listPlugins() {
    return Array.from(this.records.values());
  }

  listToolIds() {
    return Array.from(this.records.values()).flatMap((record) => record.tools);
  }

  listContextProviders() {
    return Array.from(this.contextProviders.values()).flat();
  }

  listAuditEvents() {
    return this.auditLogger.list();
  }

  subscribeAudit(listener: (event: PluginAuditEvent) => void) {
    return this.auditLogger.subscribe(listener);
  }

  seal() {
    this.sealed = true;
  }

  getReloadState() {
    return { ...this.reloadState };
  }

  private createHost(record: PluginRecord): PluginHost {
    return {
      registerTool: (tool) => this.registerTool(record, tool),
      registerContextProvider: (provider) => this.registerContextProvider(record, provider),
      declareRunnerContribution: (contribution) => this.declareRunnerContribution(record, contribution),
    };
  }

  private requestReload(pluginId: string, reason: string) {
    if (!this.reloadState.required) {
      this.reloadState = { required: true, pluginId, reason, timestamp: new Date().toISOString() };
      this.auditLogger.record({
        type: 'plugin_reload_required',
        pluginId,
        timestamp: this.reloadState.timestamp,
        reason,
      });
    }
    return { ok: false, reason };
  }

  private registerTool(record: PluginRecord, tool: ToolDefinition) {
    if (record.tools.length >= this.options.maxToolsPerPlugin) {
      return { ok: false, reason: 'tool_limit_exceeded' };
    }
    const normalizedId = normalizeToolId(record.manifest.id, tool.id);
    if (!normalizedId.ok) {
      return { ok: false, reason: normalizedId.reason };
    }
    if (this.toolOwners.has(normalizedId.value)) {
      return { ok: false, reason: 'tool_id_in_use' };
    }
    if (!capabilitySubset(tool.requiredCapabilities, record.manifest.declaredCapabilities)) {
      return { ok: false, reason: 'capability_not_declared' };
    }
    const wrapped = wrapTool(record.manifest.id, normalizedId.value, tool, this.auditLogger);
    this.toolManager.registerTool(wrapped);
    this.toolOwners.set(normalizedId.value, record.manifest.id);
    record.tools.push(normalizedId.value);
    this.auditLogger.record({
      type: 'tool_registered',
      pluginId: record.manifest.id,
      timestamp: new Date().toISOString(),
      metadata: { toolId: normalizedId.value },
    });
    return { ok: true, reason: '', toolId: normalizedId.value };
  }

  private registerContextProvider(record: PluginRecord, provider: PluginContextProvider) {
    if (!provider?.id) return { ok: false, reason: 'missing_context_provider_id' };
    const providers = this.contextProviders.get(record.manifest.id) ?? [];
    if (providers.some((entry) => entry.id === provider.id)) {
      return { ok: false, reason: 'context_provider_exists' };
    }
    providers.push(provider);
    this.contextProviders.set(record.manifest.id, providers);
    record.contextProviders.push(provider);
    this.auditLogger.record({
      type: 'context_registered',
      pluginId: record.manifest.id,
      timestamp: new Date().toISOString(),
      metadata: { contextProviderId: provider.id },
    });
    return { ok: true, reason: '' };
  }

  private declareRunnerContribution(record: PluginRecord, contribution: PluginRunnerContribution) {
    record.runnerDeclarations.push(contribution);
    this.auditLogger.record({
      type: 'runner_declared',
      pluginId: record.manifest.id,
      timestamp: new Date().toISOString(),
      metadata: { runnerId: contribution.id },
    });
    return { ok: false, reason: 'runner_contributions_disabled' };
  }

  private runWithTimeout<T>(operation: () => Promise<T> | T, timeoutMs: number) {
    const timeout = new Promise<T>((_, reject) => {
      const id = setTimeout(() => {
        clearTimeout(id);
        reject(new Error('plugin_activation_timeout'));
      }, timeoutMs);
    });
    return Promise.race([Promise.resolve().then(operation), timeout]);
  }
}

const normalizeToolId = (pluginId: string, toolId: string) => {
  if (!toolId?.trim()) return { ok: false, reason: 'tool_id_missing', value: '' };
  if (toolId.startsWith(`${pluginId}.`)) return { ok: true, reason: '', value: toolId };
  return { ok: true, reason: '', value: `${pluginId}.${toolId}` };
};

const wrapTool = (pluginId: string, toolId: string, tool: ToolDefinition, auditLogger: PluginAuditLogger): ToolDefinition => ({
  ...tool,
  id: toolId,
  execute: async (input, context) => {
    try {
      return await tool.execute(input, context);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'plugin_tool_failed';
      auditLogger.record({
        type: 'plugin_failed',
        pluginId,
        timestamp: new Date().toISOString(),
        reason,
        metadata: { toolId },
      });
      throw error;
    }
  },
});

const validateManifest = (manifest: PluginManifest, options: Required<PluginRegistryOptions>) => {
  if (!manifest.id || !/^[a-z0-9][a-z0-9.-]+$/.test(manifest.id)) {
    return { ok: false, reason: 'invalid_plugin_id' };
  }
  if (!manifest.name?.trim()) return { ok: false, reason: 'missing_plugin_name' };
  if (!isSemver(manifest.version)) return { ok: false, reason: 'invalid_plugin_version' };
  if (manifest.compatibility.apiVersion !== options.apiVersion) {
    return { ok: false, reason: 'api_version_mismatch' };
  }
  if (manifest.compatibility.minAppVersion && compareSemver(options.appVersion, manifest.compatibility.minAppVersion) < 0) {
    return { ok: false, reason: 'app_version_too_low' };
  }
  if (manifest.compatibility.maxAppVersion && compareSemver(options.appVersion, manifest.compatibility.maxAppVersion) > 0) {
    return { ok: false, reason: 'app_version_too_high' };
  }
  if (manifest.declaredCapabilities && manifest.declaredCapabilities.some((capability) => !KNOWN_CAPABILITIES.has(capability))) {
    return { ok: false, reason: 'invalid_declared_capability' };
  }
  return { ok: true, reason: '' };
};

const capabilitySubset = (required: CapabilityId[], declared?: CapabilityId[]) => {
  if (!declared || declared.length === 0) return required.length === 0;
  return required.every((capability) => declared.includes(capability));
};

const mergeContext = (base: AssistantContextSnapshot, contribution: Partial<AssistantContextSnapshot>) => {
  return {
    ...base,
    ...contribution,
    summary: contribution.summary ? `${base.summary}\n${contribution.summary}` : base.summary,
    openFiles: contribution.openFiles ?? base.openFiles,
    dirtyFiles: contribution.dirtyFiles ?? base.dirtyFiles,
    indexedFiles: contribution.indexedFiles ?? base.indexedFiles,
    fileTree: contribution.fileTree ?? base.fileTree,
    indexStatus: contribution.indexStatus ?? base.indexStatus,
    indexVersion: contribution.indexVersion ?? base.indexVersion,
    indexSummary: contribution.indexSummary ?? base.indexSummary,
    languageStats: contribution.languageStats ?? base.languageStats,
    symbolHints: contribution.symbolHints ?? base.symbolHints,
    contextFiles: contribution.contextFiles ?? base.contextFiles,
    partial: contribution.partial ?? base.partial,
  };
};

const isSemver = (value: string) => /^\d+\.\d+\.\d+$/.test(value);

const compareSemver = (left: string, right: string) => {
  const leftParts = left.split('.').map((part) => Number(part));
  const rightParts = right.split('.').map((part) => Number(part));
  for (let i = 0; i < 3; i += 1) {
    const diff = (leftParts[i] ?? 0) - (rightParts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

const KNOWN_CAPABILITIES = new Set(CAPABILITIES.map((capability) => capability.id));
